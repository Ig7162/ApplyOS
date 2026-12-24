"use client";

import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { failureWording } from "@/domain/failure-wording";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type RFBType from "@novnc/novnc";
import {
  getLiveStatusAction,
  issueViewerTokenAction,
  sendRunSignalAction,
  type LiveStatus,
} from "@/app/applications/[id]/live/actions";
import { LiveScreen } from "@/components/live/live-screen";
import { PasteText } from "@/components/live/paste-text";
import { RemoteKeyboard } from "@/components/live/remote-keyboard";
import { RunTheater } from "@/components/live/run-theater";
import { RunTimelinePanel } from "@/components/live/run-timeline";
import { Badge, badgeVariantFor, type BadgeStatus } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { TabSection, Tabs } from "@/components/ui/tabs";
import { canDisconnect, cancelButton, dropConnection, handoffLine } from "@/lib/live-controls";
import { isLiveStatus, reconnectDelayMs, shouldAutoConnect, type LiveConn } from "@/lib/live-reconnect";
import { connectionPill, INITIAL_VIEW, viewReducer, zoomSettings } from "@/lib/live-view-state";

const TERMINAL = new Set(["SUBMITTED", "FAILED"]);
const btn = buttonClass("secondary");
const primaryBtn = buttonClass("primary");
const VIEWS = [
  { id: "browser", label: "Live browser" },
  { id: "theater", label: "Theater" },
  { id: "timeline", label: "Timeline" },
];
/** The first tab is the one that opens. */
const DEMO_VIEWS = [...VIEWS].sort((a, b) => Number(b.id === "theater") - Number(a.id === "theater"));
const STATUS_LABEL: Record<string, string> = { QUEUED: "Queued", RUNNING: "Running", AWAITING_HUMAN: "Needs you", SUBMITTED: "Submitted", FAILED: "Failed" };

const REASONS: Record<string, string> = {
  CAPTCHA: "A CAPTCHA needs you.",
  LOGIN_REQUIRED: "A login is needed.",
  WORKDAY_ACCOUNT: "This employer needs a Workday account.",
  UNKNOWN_FIELD: "The form asked something I could not answer.",
  FINAL_REVIEW: "Review the application and submit it yourself.",
};

const EXHAUSTED = "Could not reach the live view. Click Reconnect to try again.";
const UNEXPECTED_CLOSE = "Connection closed by the server (the run may have changed state).";

export function LiveViewer({ applicationId, initial, preparedAction, demo, needs }: {
  applicationId: string;
  initial: LiveStatus;
  /** "Open & finish" for a prepared application, shown in the phone's action bar. */
  preparedAction?: ReactNode;
  /** Demo mode: the live browser shows real data, so Theater is the view that opens. */
  demo?: boolean;
  /** What needs the user, shown between the status and the views. */
  needs?: ReactNode;
}) {
  const router = useRouter();
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFBType | null>(null);
  const [status, setStatus] = useState<LiveStatus>(initial);
  const [conn, setConn] = useState<LiveConn>("idle");
  const [scope, setScope] = useState<"VIEW" | "CONTROL" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoPending, setAutoPending] = useState(false);
  const [cancelSent, setCancelSent] = useState(false);
  const [view, dispatch] = useReducer(viewReducer, INITIAL_VIEW);
  const [wasConnected, setWasConnected] = useState(false);
  const zoomRef = useRef(view.zoom);

  // Refs mirror state for timers and async callbacks, which must not read stale closures.
  const mounted = useRef(true);
  const statusRef = useRef(status.status);
  const connRef = useRef<LiveConn>("idle");
  const inFlight = useRef(false);
  const userDisconnected = useRef(false);
  const attempts = useRef(0); // automatic retries used in this live episode
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectRef = useRef<((want: "VIEW" | "CONTROL", auto: boolean) => Promise<void>) | null>(null);
  const epoch = useRef(0); // bumped whenever pending work must be abandoned

  const updateConn = useCallback((next: LiveConn) => {
    connRef.current = next;
    setConn(next);
  }, []);

  const clearRetry = useCallback(() => {
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  /** Close any open connection and abandon pending connects/retries. Leaves no handler able to touch state. */
  const disconnect = useCallback(() => {
    epoch.current += 1;
    dropConnection({ rfb, retryTimer });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      disconnect();
    };
  }, [disconnect]);

  // A status change starts a new episode: reset the budget and drop stale messages; terminal states close the viewer.
  const applyStatus = useCallback(
    (next: LiveStatus) => {
      const changed = next.status !== statusRef.current;
      statusRef.current = next.status;
      setStatus(next);
      if (!changed) return;
      router.refresh(); // re-reads the server-rendered review panel; this component keeps its state
      attempts.current = 0;
      clearRetry();
      setMessage(null);
      setAutoPending(false);
      if (TERMINAL.has(next.status)) {
        disconnect();
        inFlight.current = false;
        setBusy(false);
        setScope(null);
        setCancelSent(false);
        updateConn("closed");
      }
    },
    [clearRetry, disconnect, updateConn, router],
  );

  // The review panel is server-rendered: re-read it while the user fills fields (status changes refresh it too).
  useEffect(() => {
    if (status.status !== "AWAITING_HUMAN") return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [status.status, router]);

  // Poll status: it decides which buttons make sense and when to stop.
  useEffect(() => {
    if (TERMINAL.has(status.status)) return;
    let cancelled = false;
    let t: ReturnType<typeof setTimeout>;
    // Server Actions run one at a time, so the next poll waits for this one: a slow server must not build a queue that
    // the user's Cancel click then sits behind.
    const poll = async () => {
      try {
        const s = await getLiveStatusAction(applicationId);
        if (!cancelled && s) applyStatus(s);
      } catch (e) {
        // Transient network/server error: keep the last known status and try again on the next tick.
        console.warn("status poll failed", e);
      }
      if (!cancelled) t = setTimeout(poll, 3000);
    };
    t = setTimeout(poll, 3000);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [applicationId, status.status, applyStatus]);

  const connect = useCallback(
    async (want: "VIEW" | "CONTROL", auto: boolean) => {
      if (inFlight.current) return;
      disconnect();
      const myEpoch = epoch.current;
      inFlight.current = true;
      const stale = () => !mounted.current || epoch.current !== myEpoch;
      const finish = () => {
        inFlight.current = false;
        if (mounted.current) setBusy(false);
      };
      /**
       * This attempt was superseded (e.g. React dev StrictMode remount) while awaiting. Release the busy/connecting
       * state so the auto-connect effect can start a fresh attempt instead of waiting on one that will never finish.
       */
      const abandon = () => {
        inFlight.current = false;
        if (!mounted.current) return;
        setBusy(false);
        setAutoPending(false);
        if (connRef.current === "connecting") updateConn("idle");
      };
      /** Retry in VIEW scope with backoff while the run is live; otherwise report the problem. */
      const failed = (text: string, retry: boolean) => {
        finish();
        if (retry && isLiveStatus(statusRef.current) && !userDisconnected.current) {
          scheduleRetry();
        } else {
          setAutoPending(false);
          setMessage(text);
        }
      };

      function scheduleRetry() {
        if (retryTimer.current !== null) return;
        const delay = reconnectDelayMs(attempts.current);
        if (delay === null) {
          setAutoPending(false);
          setMessage(EXHAUSTED);
          return;
        }
        setAutoPending(true);
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          if (
            !mounted.current ||
            !shouldAutoConnect({
              status: statusRef.current,
              conn: connRef.current,
              busy: inFlight.current,
              userDisconnected: userDisconnected.current,
              attempts: attempts.current,
            })
          ) {
            setAutoPending(false);
            return;
          }
          attempts.current += 1;
          void connectRef.current?.("VIEW", true);
        }, delay);
      }

      setMessage(null);
      setBusy(true);
      if (auto) setAutoPending(true);
      updateConn("connecting");
      try {
        const res = await issueViewerTokenAction(applicationId, want); // a new single-use token per attempt
        if (stale()) {
          abandon();
          return;
        }
        if (!res.ok) {
          updateConn("closed");
          failed(res.error, auto);
          return;
        }
        setScope(res.scope);
        const { default: RFB } = await import("@novnc/novnc");
        if (stale() || !screen.current) {
          abandon();
          return;
        }
        // Token goes in the WebSocket subprotocol, never the URL.
        const r = new RFB(screen.current, res.url, { wsProtocols: ["binary", `applyos.token.${res.token}`] });
        Object.assign(r, zoomSettings(zoomRef.current));
        r.background = "#111";
        // The gateway enforces input rules; viewOnly is only a UI affordance.
        r.viewOnly = res.scope !== "CONTROL";
        r.addEventListener("connect", () => {
          if (rfb.current !== r || !mounted.current) return;
          inFlight.current = false;
          attempts.current = 0;
          updateConn("connected");
          setWasConnected(true);
          setBusy(false);
          setAutoPending(false);
          setMessage(null);
        });
        r.addEventListener("disconnect", () => {
          // Closes we caused (disconnect(), replaced or unmounted viewer) are no longer current: ignore them.
          if (rfb.current !== r || !mounted.current) return;
          rfb.current = null;
          updateConn("closed");
          setScope(null);
          failed(UNEXPECTED_CLOSE, true);
        });
        rfb.current = r;
      } catch {
        if (stale()) {
          abandon();
          return;
        }
        updateConn("closed");
        failed("Could not start the live view.", auto);
      }
    },
    [applicationId, disconnect, updateConn],
  );

  // When the run resumes, the gateway demotes CONTROL to view-only; mirror that in the UI.
  useEffect(() => {
    if (rfb.current && scope === "CONTROL" && status.status !== "AWAITING_HUMAN") {
      rfb.current.viewOnly = true;
      setScope("VIEW");
    }
  }, [status.status, scope]);

  useEffect(() => {
    zoomRef.current = view.zoom;
    if (rfb.current) Object.assign(rfb.current, zoomSettings(view.zoom));
  }, [view.zoom]);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // Auto-connect (VIEW only) whenever the run is live and nothing is connected or pending.
  useEffect(() => {
    if (retryTimer.current !== null) return;
    if (shouldAutoConnect({ status: status.status, conn, busy: busy || inFlight.current, userDisconnected: userDisconnected.current, attempts: attempts.current })) {
      void connect("VIEW", true);
    }
  }, [status.status, conn, busy, connect]);

  function userConnect(want: "VIEW" | "CONTROL") {
    userDisconnected.current = false;
    attempts.current = 0;
    clearRetry();
    setAutoPending(false);
    void connect(want, false);
  }

  function userDisconnect() {
    userDisconnected.current = true;
    disconnect();
    inFlight.current = false;
    setBusy(false);
    setAutoPending(false);
    setScope(null);
    updateConn("closed");
    setMessage("Disconnected.");
  }

  async function resume() {
    setBusy(true);
    const r = await sendRunSignalAction(applicationId, "RESUME");
    if (!mounted.current) return;
    setBusy(false);
    setMessage(r.ok ? "Resume sent." : (r.error ?? "Failed."));
  }

  // Deliberately independent of `busy`: cancelling must not wait for, or be blocked by, a connect in progress.
  async function cancelRun() {
    setCancelSent(true);
    setMessage(null);
    let error: string | null;
    try {
      const r = await sendRunSignalAction(applicationId, "CANCEL");
      error = r.ok ? null : (r.error ?? "Failed.");
    } catch {
      error = "Could not send the cancel. Try again.";
    }
    if (!mounted.current || error === null) return;
    setCancelSent(false);
    setMessage(error);
  }

  const live = status.status === "RUNNING" || status.status === "AWAITING_HUMAN";
  const awaiting = status.status === "AWAITING_HUMAN";
  const cancel = cancelButton({ status: status.status, cancelling: cancelSent || status.cancelRequested === true });
  // A prepared application has no browser: no run controls and no empty viewer, only its history and "Open & finish".
  const parked = status.status === "FAILED" && status.failureCode === "PREPARED";
  const controlling = awaiting && conn === "connected" && scope === "CONTROL";
  const sendKey = (keysym: number) => rfb.current?.sendKey(keysym, null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {status.failureCode === "PREPARED" ? (
          <Badge variant="prepared">Prepared — ready for you</Badge>
        ) : (
          <Badge variant={badgeVariantFor(status.status as BadgeStatus)}>{STATUS_LABEL[status.status] ?? status.status}</Badge>
        )}
        {awaiting ? (
          <span>
            {handoffLine({
              reason: status.humanActionReason,
              detail: status.humanActionDetail,
              fallback: REASONS[status.humanActionReason ?? ""] ?? "Waiting for you.",
              requiredLeft: status.requiredLeft ?? null,
            })}
          </span>
        ) : null}
        {status.status === "FAILED" && status.failureCode !== "PREPARED" ? <span>Failed: {status.failureCode === "SUBMIT_UNKNOWN" ? SUBMIT_UNKNOWN_MESSAGE : failureWording(status.failureCode ?? "unknown")}</span> : null}
      </div>

      {parked ? needs : null}

      {/* On a phone this is a bar fixed to the bottom of the screen; the page leaves room for it. */}
      {parked ? (
        <>
          {preparedAction ? (
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:hidden">{preparedAction}</div>
          ) : null}
          <RunTimelinePanel />
        </>
      ) : null}
      {parked ? null : (
      <>
      {/* Run controls exist only while there is a run to control. */}
      {live || preparedAction ? (
        <div
          role="group"
          aria-label="Run actions"
          className="flex flex-wrap gap-2 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:border-t max-sm:border-line max-sm:bg-card max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:*:flex-1"
        >
          {preparedAction ? <div className="sm:hidden">{preparedAction}</div> : null}
          {live ? (
            <>
              <button type="button" className={primaryBtn} disabled={!awaiting || busy || conn === "connecting"} onClick={() => userConnect("CONTROL")}>
                Take control
              </button>
              <button type="button" className={btn} disabled={!awaiting || busy} onClick={resume}>
                I&apos;m done, resume
              </button>
              <button type="button" className={btn} disabled={cancel.disabled} onClick={cancelRun}>
                {cancel.label}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {message ? <p role="status" className="text-sm text-muted">{message}</p> : null}

      {needs}

      {/* Every view stays mounted, so switching never drops the live connection. */}
      <Tabs label="Run views" tabs={demo ? DEMO_VIEWS : VIEWS}>
        <TabSection tab="browser" className="flex flex-col gap-3 pt-4">
          <div className="flex flex-wrap gap-2">
            {live ? (
            <button type="button" className={btn} disabled={busy || conn === "connecting"} onClick={() => userConnect("VIEW")}>
              {conn === "connected" ? "Reconnect (view)" : "Watch"}
            </button>
            ) : null}
            {canDisconnect(conn, autoPending) ? (
              <button type="button" className={btn} onClick={userDisconnect}>Disconnect</button>
            ) : null}
          </div>
          {demo ? (
            <p role="alert" className="rounded-xl bg-warn px-4 py-3 text-sm font-semibold text-warn-ink">
              Demo mode: the live browser shows real data — use Theater view
            </p>
          ) : null}
          <LiveScreen
            screenRef={screen}
            view={view}
            dispatch={dispatch}
            pill={live ? connectionPill({ conn, retrying: autoPending, wasConnected, scope }) : null}
            tools={controlling ? <PasteText send={sendKey} /> : null}
          >
            {controlling ? <RemoteKeyboard send={sendKey} /> : null}
          </LiveScreen>
          {live ? (
            <p className="text-xs text-muted">
              Automation pauses while you act, and CAPTCHAs are never solved for you. Click “I&apos;m done, resume” when finished.
            </p>
          ) : null}
        </TabSection>
        <TabSection tab="theater" className="pt-4">
          <RunTheater />
        </TabSection>
        <TabSection tab="timeline" className="pt-4">
          <RunTimelinePanel />
        </TabSection>
      </Tabs>
      </>
      )}
    </div>
  );
}
