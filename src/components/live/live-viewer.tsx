"use client";

import { ACCOUNT_SENTENCE, accountNeed, type WorkdayAccountStatus } from "@/domain/workday-account";
import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { failureWording } from "@/domain/failure-wording";
import Link from "next/link";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import type RFBType from "@novnc/novnc";
import {
  getLiveStatusAction,
  issueViewerTokenAction,
  sendRunSignalAction,
  type LiveStatus,
} from "@/app/applications/[id]/live/actions";
import { submitNowAction, submitProgressAction } from "@/app/applications/[id]/ready/actions";
import { FIELD_KEY } from "@/components/ask/field-key";
import { LiveScreen } from "@/components/live/live-screen";
import { PasteText } from "@/components/live/paste-text";
import { dockButton, PhoneDock, type DockAction } from "@/components/live/phone-dock";
import { TypingBar } from "@/components/live/typing-bar";
import { useFieldSteps } from "@/components/live/use-field-steps";
import { useTouchScreen } from "@/components/live/use-phone";
import type { StageGoal } from "@/components/live/use-stage";
import { RunTheater } from "@/components/live/run-theater";
import { RunTimelinePanel } from "@/components/live/run-timeline";
import { useRunSteps } from "@/components/live/run-steps";
import { Badge, badgeVariantFor, type BadgeStatus } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { menuItemClass } from "@/components/ui/menu-item";
import { RowMenu } from "@/components/ui/row-menu";
import { TabSection, Tabs } from "@/components/ui/tabs";
import { isGreyedButton, isNoticeGate } from "@/domain/block-page";
import { SendSheet } from "@/components/ready/send-sheet";
import type { SendFacts } from "@/domain/send-facts";
import { CONFIRM_CONTROL, CONTROL_LOCKED, controlNeedsConfirm, SUBMIT_LOCKED } from "@/domain/submit-lock";
import { canDisconnect, cancelButton, dropConnection, handoffLine, leadAction, NOT_SUBMITTED } from "@/lib/live-controls";
import { isLiveStatus, reconnectDelayMs, shouldAutoConnect, type LiveConn } from "@/lib/live-reconnect";
import { connectionPill, INITIAL_VIEW, viewReducer, zoomSettings } from "@/lib/live-view-state";

const TERMINAL = new Set(["SUBMITTED", "FAILED"]);
const btn = buttonClass("secondary");
const VIEWS = [
  { id: "browser", label: "Live browser" },
  { id: "theater", label: "Highlights" },
];
/** The first tab is the one that opens. */
const DEMO_VIEWS = [...VIEWS].reverse();
const STATUS_LABEL: Record<string, string> = { QUEUED: "Queued", RUNNING: "Filling now", AWAITING_HUMAN: "Needs you", SUBMITTED: "Submitted", FAILED: "Failed" };

const REASONS: Record<string, string> = {
  CAPTCHA: "A CAPTCHA needs you.",
  LOGIN_REQUIRED: "A login is needed.",
  WORKDAY_ACCOUNT: "This employer needs a Workday account.",
  UNKNOWN_FIELD: "The form asked something I could not answer.",
  FINAL_REVIEW: "Review the application and submit it yourself.",
};

const PAUSED: Record<string, string> = {
  CAPTCHA: "Paused: solve the CAPTCHA",
  LOGIN_REQUIRED: "Paused: the site wants you to sign in",
  WORKDAY_ACCOUNT: "Paused: a Workday account is needed",
  UNKNOWN_FIELD: "Paused: the form has a question for you",
  FINAL_REVIEW: "Filled, not checked yet",
};

/** The pill's words; some stops are not a question at all. */
const pausedLabel = (reason: string, detail: string | null | undefined, proven: boolean): string | undefined =>
  isNoticeGate(detail) ? "Paused: agree to the site's notice" : isGreyedButton(detail) ? "Paused: the site's button is greyed out" : reason === "FINAL_REVIEW" && proven ? "Ready for your review" : PAUSED[reason];

/** Fixed to the bottom of a phone screen; part of its card from `sm` up. */
const BAR =
  "flex flex-wrap items-center gap-2 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:flex-nowrap max-sm:border-t max-sm:border-line max-sm:bg-card max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]";

/** "12/15 fields", from the newest step that counted them. */
function FieldProgress() {
  const counts = useRunSteps().steps.findLast((s) => s.counts)?.counts;
  if (!counts || counts.total === 0) return null;
  return <span>{Math.min(counts.total, counts.filled + counts.ai + (counts.you ?? 0))}/{counts.total} fields</span>;
}

const CHECKING = "Checking for the confirmation\u2026";
const PRESS_THERE = "Press Submit on the page. ApplyOS checks for the confirmation by itself.";
/** How long a confirmation is looked for before saying there is none yet, and before giving up on a Submit tap. */
const CHECK_MS = 8000;
const SUBMIT_GIVE_UP_MS = 90_000;

const EXHAUSTED = "Could not reach the live view. Press Reconnect to try again.";
const UNEXPECTED_CLOSE = "Connection closed by the server (the run may have changed state).";

export function LiveViewer({ applicationId, initial, demo, header, task, inline = false, prepared, preparedTitle, preparedState, preparedSentence, preparedAction, preparedMenu, evidence, retry, submitted, support, notReady, sendFacts, savedAccount }: {
  /** An account saved for this employer: a sign-in wall says what is really needed. */
  savedAccount?: WorkdayAccountStatus | undefined;
  applicationId: string;
  initial: LiveStatus;
  /** Demo mode: the live browser shows real data, so Highlights is the view that opens. */
  demo?: boolean;
  header?: { company: string; role: string; ats: string | null };
  /** What needs the user (answer boxes, the Workday question), shown in the task card. */
  task?: ReactNode;
  /** The task card has answer boxes, so the browser is the fallback. */
  inline?: boolean;
  /** What a prepared application still needs. */
  prepared?: ReactNode;
  /** "Open & finish" for a prepared application. */
  preparedAction?: ReactNode;
  /** The prepared card's title and its one sentence (domain/prepared-card.ts). */
  preparedTitle?: string | undefined;
  /** The same state name as in the lists (domain/ending.ts). `stuck` = nothing more can be done here. */
  preparedState?: { label: string; stuck: boolean } | undefined;
  preparedSentence?: string | undefined;
  /** Overflow entries for a prepared application (Discard). */
  preparedMenu?: ReactNode;
  /** Proof of a press of Submit, if there was one. */
  evidence?: ReactNode;
  /** The Retry form of a failed run. */
  retry?: ReactNode;
  /** What follows a submitted application (the outcome tracker). */
  submitted?: ReactNode;
  /** "Copy details for support", kept in the overflow menu. */
  support?: ReactNode;
  /** The card of a queued job held as not ready. */
  notReady?: ReactNode;
  /** What the sheet before Submit names. */
  sendFacts?: SendFacts | undefined;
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
  /** The site's own Submit is within reach of anyone in control, so taking it asks first. */
  const controlConfirmed = useRef(false);
  const [cancelSent, setCancelSent] = useState(false);
  /** A Submit tap made here, until the worker answers. `since` is null while it is being sent. */
  const [submitting, setSubmitting] = useState<{ since: string | null } | null>(null);
  const [submitResult, setSubmitResult] = useState<string | null>(null);
  /** Submit was tapped: the sheet asks before anything is sent. */
  const [asking, setAsking] = useState(false);
  const [view, dispatch] = useReducer(viewReducer, INITIAL_VIEW);
  const [wasConnected, setWasConnected] = useState(false);
  const touch = useTouchScreen();
  const phoneFull = touch && view.screen !== "inline";
  // Full screen on a phone zooms by itself (use-stage.ts), so noVNC draws at the remote screen's own size.
  const settings = phoneFull ? { scaleViewport: false, clipViewport: false, dragViewport: false } : zoomSettings(touch ? "fit" : view.zoom);
  const settingsRef = useRef(settings);
  const [typing, setTyping] = useState(false);
  const typingInput = useRef<HTMLInputElement>(null);
  /** Opened by a tap while the run waits: go to the first field once the picture is there. */
  const wantFocus = useRef(false);
  /** The field asked for on the question screen (components/ask). */
  const askedField = useRef<string | null>(null);
  const [goal, setGoal] = useState<StageGoal | null>(null);
  const goalSeq = useRef(0);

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
        Object.assign(r, settingsRef.current);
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

  // When the run resumes, or Submit is locked, the gateway demotes CONTROL to view-only; mirror that in the UI.
  useEffect(() => {
    if (rfb.current && scope === "CONTROL" && (status.status !== "AWAITING_HUMAN" || status.submitLocked)) {
      rfb.current.viewOnly = true;
      setScope("VIEW");
    }
  }, [status.status, status.submitLocked, scope]);

  const { scaleViewport, clipViewport, dragViewport } = settings;
  useEffect(() => {
    const next = { scaleViewport, clipViewport, dragViewport };
    settingsRef.current = next;
    if (rfb.current) Object.assign(rfb.current, next);
  }, [scaleViewport, clipViewport, dragViewport]);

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
    const final = status.humanActionReason === "FINAL_REVIEW";
    setMessage(r.ok ? (final ? CHECKING : "Resume sent.") : (r.error ?? "Failed."));
    if (r.ok && final) {
      setTimeout(() => {
        if (mounted.current && statusRef.current === "AWAITING_HUMAN") {
          setMessage((m) => (m === CHECKING ? `${NOT_SUBMITTED} Press the site's own Submit button, or tap Submit here.` : m));
        }
      }, CHECK_MS);
    }
  }

  /** Lets go of the browser first, so the worker never presses while the user drives. */
  async function submitNow() {
    setAsking(false);
    setSubmitting({ since: null });
    setSubmitResult(null);
    dispatch({ type: "exit" });
    userConnect("VIEW");
    const r = await submitNowAction(applicationId, true).catch(() => ({ ok: false as const, error: "Couldn't reach ApplyOS. Try again." }));
    if (!mounted.current) return;
    if (r.ok) setSubmitting({ since: r.at });
    else {
      setSubmitting(null);
      setSubmitResult(r.error);
    }
  }

  const since = submitting?.since ?? null;
  useEffect(() => {
    if (!since) return;
    const started = Date.now();
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const p = await submitProgressAction(applicationId, since).catch(() => null);
      if (done) return;
      if (p?.result || (p && p.status !== "AWAITING_HUMAN") || Date.now() - started > SUBMIT_GIVE_UP_MS) {
        setSubmitting(null);
        if (p?.result) {
          const why = p.reasons?.join("; ") ?? "";
          setSubmitResult(why.includes(SECURITY_CODE_MESSAGE) ? SECURITY_CODE_MESSAGE : p.result === "BLOCKED" ? `Not submitted: ${why}` : "Submit was pressed but not confirmed. Check your email first.");
        } else if (!p || p.status === "AWAITING_HUMAN") {
          setSubmitResult("No answer yet. Look at the page to see what happened.");
        }
        router.refresh();
      } else {
        timer = setTimeout(() => void poll(), 2000);
      }
    };
    timer = setTimeout(() => void poll(), 2000);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [since, applicationId, router]);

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
  const needs = awaiting ? (status.needs ?? []) : [];
  const steps = useFieldSteps(applicationId, needs);
  const cancel = cancelButton({ status: status.status, cancelling: cancelSent || status.cancelRequested === true });
  // A prepared application has no browser: no run controls and no empty viewer, only its history and "Open & finish".
  const parked = status.status === "FAILED" && status.failureCode === "PREPARED";
  const failed = status.status === "FAILED" && !parked;
  const controlling = awaiting && conn === "connected" && scope === "CONTROL";
  const sendKey = (keysym: number, down?: boolean) => rfb.current?.sendKey(keysym, null, down);
  const sendPointer = (x: number, y: number, mask: number) => rfb.current?._sendMouse(x, y, mask);
  const reason = status.humanActionReason;
  const locked = awaiting && status.submitLocked === true;
  const lead = leadAction({ locked, reason, controlling, requiredLeft: status.requiredLeft ?? null, inline, submitBlocked: !!status.submitBlocked, canSubmit: status.canSubmit === true, detail: status.humanActionDetail });
  const leadClass = buttonClass(lead.primary ? "primary" : "secondary", "whitespace-nowrap max-sm:flex-1");
  const takeControlOff = busy || conn === "connecting";

  function aim(to: StageGoal["to"]) {
    goalSeq.current += 1;
    setGoal({ seq: goalSeq.current, to });
  }

  /** Full screen on a phone. Always from a tap of the user's. */
  function openFull() {
    document.getElementById("tab-browser")?.click();
    wantFocus.current = awaiting;
    setTyping(false);
    setGoal(null);
    dispatch({ type: "enter", native: false });
    if (conn !== "connected" && conn !== "connecting") userConnect("VIEW");
  }

  /** True to go on. Asked once per visit, and only where there may be a form to send. */
  function confirmedControl(): boolean {
    if (controlConfirmed.current || !controlNeedsConfirm(reason)) return true;
    controlConfirmed.current = window.confirm(CONFIRM_CONTROL);
    return controlConfirmed.current;
  }

  function control() {
    if (!confirmedControl()) return;
    // Demo mode never jumps to the real screen: the user opens it from under the warning.
    if (touch && !demo) {
      document.getElementById("tab-browser")?.click();
      wantFocus.current = true;
      setTyping(false);
      setGoal(null);
      dispatch({ type: "enter", native: false });
    }
    userConnect("CONTROL");
  }

  useEffect(() => {
    if (phoneFull && wantFocus.current && conn === "connected" && needs.length > 0) {
      wantFocus.current = false;
      const field = askedField.current;
      askedField.current = null;
      if (field) steps.to(field);
      else steps.first();
    }
    // `steps` is new on every render; the tap that asked for this is remembered in wantFocus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneFull, conn, needs.length]);

  // "Open live view" on the question screen: on a phone, go full screen at that field.
  useEffect(() => {
    if (!touch || !awaiting || demo) return;
    const t = setTimeout(() => {
      let field: string | null = null;
      try {
        field = window.sessionStorage.getItem(FIELD_KEY);
        window.sessionStorage.removeItem(FIELD_KEY);
      } catch {
        // Storage off: nothing to do.
      }
      if (!field) return;
      askedField.current = field;
      openFull();
    }, 0);
    return () => clearTimeout(t);
    // Once, when the screen turns out to be a touch one; `openFull` is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touch]);

  useEffect(() => {
    if (steps.found) aim(steps.found.rect);
  }, [steps.found]);

  // A finished run has no picture to keep full screen.
  useEffect(() => {
    if (!live) dispatch({ type: "exit" });
  }, [live]);

  const takeControl = (className: string) => (
    <button type="button" className={className} disabled={takeControlOff} onClick={control}>Take control</button>
  );
  const resumeButton = (className: string) => (
    <button type="button" className={className} disabled={busy} onClick={resume}>I&apos;m done, resume</button>
  );
  const submitButton = (className: string) => (
    <button type="button" className={className} disabled={busy || submitting !== null} onClick={() => setAsking(true)}>
      {submitting ? "Finishing up\u2026" : "Submit"}
    </button>
  );
  const submitLine = submitting ? "Finishing up\u2026" : submitResult;
  const others = [
    { id: "control", show: awaiting && !locked && !controlling && lead.action !== "control", node: takeControl },
    { id: "resume", show: awaiting && lead.action !== "resume", node: resumeButton },
  ].filter((o) => o.show);
  const cancelItem = live ? (
    <button type="button" className={`${menuItemClass} text-danger-ink disabled:opacity-60`} disabled={cancel.disabled} onClick={cancelRun}>{cancel.label}</button>
  ) : null;
  const menu = (items: ReactNode, bar = false) =>
    items || support ? (
      <RowMenu label="More actions" bar={bar}>
        {items}
        {support}
      </RowMenu>
    ) : null;

  const pill = parked ? (
    <Badge variant={preparedState?.stuck ? "prepared" : "needs-you"}>{preparedState?.label ?? "Waiting for you"}</Badge>
  ) : (
    <Badge variant={badgeVariantFor(status.status as BadgeStatus)}>{notReady && status.status === "QUEUED" ? "Not ready yet" : (STATUS_LABEL[status.status] ?? status.status)}</Badge>
  );
  const said = submitLine ?? message;
  const note = said ? <p role="status" className="text-sm text-muted">{said}</p> : null;

  const stepper = needs.length > 0 && conn === "connected";
  const stepLine = stepper ? (
    <p role="status" data-step className="min-w-0 text-sm">
      <span className="block truncate font-medium">{steps.line}</span>
      {steps.note ? <span className="block text-xs text-muted">{steps.note}</span> : null}
    </p>
  ) : null;

  function openTyping() {
    // iOS opens the keyboard only for a focus made inside the tap itself.
    flushSync(() => setTyping(true));
    typingInput.current?.focus({ preventScroll: true });
  }

  const moreActions: DockAction[] = [
    { label: "Fit width", run: () => aim("width") },
    { label: "Whole screen", run: () => aim("screen") },
    ...(steps.found && awaiting ? [{ label: "Go to the field again", run: steps.current }] : []),
    ...(controlling && reason === "FINAL_REVIEW" ? [{ label: "I'm done, resume", run: () => void resume() }] : []),
    ...(canDisconnect(conn, autoPending) ? [{ label: "Disconnect", run: userDisconnect }] : [{ label: "Reconnect", run: () => userConnect("VIEW") }]),
  ];
  const dock =
    controlling && typing ? (
      <>
        {stepLine}
        <TypingBar inputRef={typingInput} send={sendKey} secret={steps.found?.password === true || reason === "LOGIN_REQUIRED"} onClose={() => setTyping(false)} />
      </>
    ) : (
      <>
        {stepLine}
        {said ? <p role="status" className="text-xs text-muted">{said}</p> : controlling && lead.action === "press" ? <p className="text-xs text-muted">{PRESS_THERE}</p> : null}
        <PhoneDock more={moreActions} extra={controlling ? <div className="flex flex-wrap gap-2 p-1.5"><PasteText send={sendKey} /></div> : null}>
          {stepper ? (
            <>
              <button type="button" className={dockButton()} onClick={() => steps.step(-1)}>Previous</button>
              <button type="button" className={dockButton()} onClick={() => steps.step(1)}>Next</button>
            </>
          ) : null}
          {controlling ? (
            <>
              <button type="button" className={dockButton()} onClick={openTyping}>Keyboard</button>
              {lead.action === "submit-now" ? (
                submitButton(dockButton(true))
              ) : lead.action === "press" ? null : (
                <button type="button" className={dockButton(true)} disabled={busy} onClick={() => { dispatch({ type: "exit" }); void resume(); }}>I&apos;m done</button>
              )}
            </>
          ) : awaiting && !locked ? (
            <button type="button" className={dockButton(true)} disabled={takeControlOff} onClick={() => { if (confirmedControl()) userConnect("CONTROL"); }}>Take control</button>
          ) : (
            <span className="flex-1 self-center text-xs text-muted">Watching only</span>
          )}
        </PhoneDock>
      </>
    );

  return (
    <div className="flex flex-col gap-4">
      {/* Clear of the floating bell at the top right. */}
      <header className="flex items-start justify-between gap-3 md:pr-12">
        <div className="min-w-0">
          {header ? (
            <h1 className="break-words text-xl font-semibold">
              {header.company} <span className="font-normal text-muted">· {header.role}</span>
            </h1>
          ) : null}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-muted">
            {pill}
            {header?.ats ? <span>{header.ats}</span> : null}
            <FieldProgress />
          </p>
        </div>
        {/* One overflow menu per state: while waiting or prepared it sits with the card's buttons. */}
        {awaiting || parked ? null : menu(cancelItem)}
      </header>

      {awaiting ? (
        <section aria-labelledby="task-title" className={`${cardClass} flex flex-col gap-4 border-warn-solid/50`}>
          <div>
            <h2 id="task-title" className="text-base font-semibold text-warn-ink">{accountNeed(reason, savedAccount) ?? pausedLabel(reason ?? "", status.humanActionDetail, status.proven === true) ?? "Waiting for you"}</h2>
            <p className="mt-1 break-words text-sm text-muted">
              {(reason === "FINAL_REVIEW" ? (locked ? SUBMIT_LOCKED : status.submitBlocked) : null) ??
                handoffLine({ reason, detail: status.humanActionDetail, fallback: (accountNeed(reason, savedAccount) && savedAccount ? ACCOUNT_SENTENCE[savedAccount] : REASONS[reason ?? ""]) ?? "Waiting for you.", requiredLeft: status.requiredLeft ?? null })}
            </p>
            {locked && reason !== "FINAL_REVIEW" ? <p className="mt-1 text-sm text-warn-ink">{CONTROL_LOCKED}</p> : null}
          </div>
          {task}
          <div role="group" aria-label="Run actions" className={BAR}>
            {lead.action === "submit" ? (
              <Link href={`/applications/${applicationId}/ready`} className={leadClass}>Review &amp; submit</Link>
            ) : lead.action === "submit-now" ? (
              submitButton(leadClass)
            ) : lead.action === "press" ? (
              <p className="min-w-0 flex-1 text-sm">{PRESS_THERE}</p>
            ) : lead.action === "resume" ? (
              resumeButton(leadClass)
            ) : lead.action === "control" ? (
              takeControl(leadClass)
            ) : (
              <span className="flex-1 sm:hidden" />
            )}
            {others.map((o) => <span key={o.id} className="max-sm:hidden">{o.node(btn)}</span>)}
            <span className="sm:ml-auto">
              {menu(
                <>
                  {others.map((o) => <span key={o.id} className="sm:hidden">{o.node(`${menuItemClass} disabled:opacity-60`)}</span>)}
                  {cancelItem}
                </>,
                true,
              )}
            </span>
          </div>
          {note}
        </section>
      ) : null}

      {parked ? (
        <section aria-labelledby="prepared-title" className={`${cardClass} flex flex-col gap-4`}>
          <div>
            <h2 id="prepared-title" className="text-base font-semibold">{preparedTitle ?? "Waiting for you"}</h2>
            {preparedSentence ? <p className="mt-1 text-sm text-muted">{preparedSentence}</p> : null}
          </div>
          {prepared}
          {task}
          {preparedAction ? (
            <div role="group" aria-label="Prepared actions" className={BAR}>
              <div className="max-sm:flex-1">{preparedAction}</div>
              <span className="sm:ml-auto">{menu(preparedMenu, true)}</span>
            </div>
          ) : null}
        </section>
      ) : null}

      {failed ? (
        <section aria-labelledby="failed-title" className={`${cardClass} flex flex-col gap-3 border-danger-solid/40`}>
          <h2 id="failed-title" className="text-base font-semibold text-danger-ink">
            {status.failureCode === "CANCELLED" ? "This run was cancelled" : status.failureCode === "SUBMIT_UNKNOWN" ? "Check before you retry" : "This run didn't finish"}
          </h2>
          <p role="alert" className="text-sm">
            {status.failureCode === "SUBMIT_UNKNOWN" ? SUBMIT_UNKNOWN_MESSAGE : `${failureWording(status.failureCode ?? "unknown")}.`}
          </p>
          {retry}
        </section>
      ) : null}

      {status.status === "QUEUED" ? notReady ?? (
        <section className={cardClass}>
          <h2 className="text-base font-semibold">Waiting its turn</h2>
          <p className="mt-1 text-sm text-muted">It starts by itself. The browser and timeline appear here once it does.</p>
        </section>
      ) : null}

      {status.status === "SUBMITTED" ? submitted : null}
      {evidence}

      {!awaiting && note}

      {live ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          {/* Every view stays mounted, so switching never drops the live connection. */}
          <div className="min-w-0">
            <Tabs label="Run views" tabs={demo ? DEMO_VIEWS : VIEWS}>
              <TabSection tab="browser" className="flex flex-col gap-3 pt-3">
                {demo ? (
                  <p role="alert" className="rounded-xl bg-warn px-4 py-3 text-sm font-semibold text-warn-ink">
                    Demo mode: the live browser shows real data — use the Highlights view
                  </p>
                ) : null}
                <LiveScreen
                  screenRef={screen}
                  view={view}
                  dispatch={dispatch}
                  // Until it connects, the note over the picture says so.
                  pill={conn === "connected" ? connectionPill({ conn, retrying: autoPending, wasConnected, scope }) : null}
                  waiting={
                    conn === "connected"
                      ? null
                      : autoPending || conn === "connecting" || conn === "idle"
                        ? { text: wasConnected ? "Reconnecting to the browser…" : "Connecting to the browser…", busy: true }
                        : { text: "Not connected. Press Reconnect to try again.", busy: false }
                  }
                  phone={
                    touch
                      ? {
                          title: header ? `${header.company} · ${header.role}` : "Live view",
                          connected: conn === "connected",
                          goal,
                          send: sendPointer,
                          notice: demo ? (
                            <p role="alert" className="shrink-0 bg-warn px-3 py-2 text-xs font-semibold text-warn-ink">Demo mode: this screen shows real data</p>
                          ) : null,
                          dock,
                          typing: controlling && typing,
                          onOpen: openFull,
                        }
                      : null
                  }
                  tools={
                    <>
                      {controlling && !touch ? <PasteText send={sendKey} /> : null}
                      {stepper && !touch ? (
                        <>
                          <button type="button" className={btn} onClick={() => steps.step(-1)}>Previous field</button>
                          <button type="button" className={btn} onClick={() => steps.step(1)}>Next field</button>
                        </>
                      ) : null}
                      {conn === "connected" || conn === "connecting" || autoPending ? null : (
                        <button type="button" className={btn} disabled={busy} onClick={() => userConnect("VIEW")}>Reconnect</button>
                      )}
                      {/* On a phone it lives in the full-screen menu, which keeps this row to one line. */}
                      {!touch && canDisconnect(conn, autoPending) ? <button type="button" className={buttonClass("ghost")} onClick={userDisconnect}>Disconnect</button> : null}
                    </>
                  }
                >
                  {touch ? null : stepLine}
                </LiveScreen>
                <p className="text-xs text-faint">
                  {awaiting ? "Automation pauses while you act. CAPTCHAs are never solved for you." : "You can watch. Control is yours when the run needs you."}
                </p>
              </TabSection>
              <TabSection tab="theater" className="pt-3">
                <RunTheater />
              </TabSection>
            </Tabs>
          </div>
          <RunTimelinePanel />
        </div>
      ) : status.status === "QUEUED" ? null : (
        <RunTimelinePanel />
      )}
      <SendSheet open={asking && lead.action === "submit-now" && !locked} company={header?.company} facts={sendFacts} onSend={() => void submitNow()} onClose={() => setAsking(false)} />
    </div>
  );
}
