"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type RFBType from "@novnc/novnc";
import {
  getLiveStatusAction,
  issueViewerTokenAction,
  sendRunSignalAction,
  type LiveStatus,
} from "@/app/applications/[id]/live/actions";

type Conn = "idle" | "connecting" | "connected" | "closed";
const TERMINAL = new Set(["SUBMITTED", "FAILED"]);
const btn = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-700";

const REASONS: Record<string, string> = {
  CAPTCHA: "A CAPTCHA needs you.",
  LOGIN_REQUIRED: "A login is needed.",
  UNKNOWN_FIELD: "The form asked something I could not answer.",
  FINAL_REVIEW: "Review the application and submit it yourself.",
};

export function LiveViewer({ applicationId, initial }: { applicationId: string; initial: LiveStatus }) {
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFBType | null>(null);
  const [status, setStatus] = useState<LiveStatus>(initial);
  const [conn, setConn] = useState<Conn>("idle");
  const [scope, setScope] = useState<"VIEW" | "CONTROL" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const disconnect = useCallback(() => {
    rfb.current?.disconnect();
    rfb.current = null;
  }, []);

  // Poll status: it decides which buttons make sense and when to stop.
  useEffect(() => {
    if (TERMINAL.has(status.status)) return;
    const t = setInterval(async () => {
      const s = await getLiveStatusAction(applicationId);
      if (s) setStatus(s);
    }, 3000);
    return () => clearInterval(t);
  }, [applicationId, status.status]);

  useEffect(() => disconnect, [disconnect]);

  const connect = useCallback(
    async (want: "VIEW" | "CONTROL") => {
      setMessage(null);
      setBusy(true);
      disconnect();
      const res = await issueViewerTokenAction(applicationId, want);
      if (!res.ok) {
        setBusy(false);
        setMessage(res.error);
        return;
      }
      setConn("connecting");
      setScope(res.scope);
      const { default: RFB } = await import("@novnc/novnc");
      if (!screen.current) return;
      // Token goes in the WebSocket subprotocol, never the URL.
      const r = new RFB(screen.current, res.url, { wsProtocols: ["binary", `applyos.token.${res.token}`] });
      r.scaleViewport = true;
      r.background = "#111";
      // The gateway enforces input rules; viewOnly is only a UI affordance.
      r.viewOnly = res.scope !== "CONTROL";
      r.addEventListener("connect", () => {
        setConn("connected");
        setBusy(false);
      });
      r.addEventListener("disconnect", (e) => {
        const clean = (e as CustomEvent<{ clean: boolean }>).detail.clean;
        setConn("closed");
        setBusy(false);
        setScope(null);
        setMessage(clean ? "Disconnected." : "Connection closed by the server (the run may have changed state).");
        if (rfb.current === r) rfb.current = null;
      });
      rfb.current = r;
    },
    [applicationId, disconnect],
  );

  // When the run resumes, the gateway demotes CONTROL to view-only; mirror that in the UI.
  useEffect(() => {
    if (rfb.current && scope === "CONTROL" && status.status !== "AWAITING_HUMAN") {
      rfb.current.viewOnly = true;
      setScope("VIEW");
    }
  }, [status.status, scope]);

  async function signal(kind: "RESUME" | "CANCEL") {
    setBusy(true);
    const r = await sendRunSignalAction(applicationId, kind);
    setBusy(false);
    setMessage(r.ok ? (kind === "RESUME" ? "Resume sent." : "Cancel sent.") : (r.error ?? "Failed."));
  }

  const live = status.status === "RUNNING" || status.status === "AWAITING_HUMAN";
  const awaiting = status.status === "AWAITING_HUMAN";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium dark:bg-zinc-800">{status.status}</span>
        {awaiting ? <span>{REASONS[status.humanActionReason ?? ""] ?? "Waiting for you."}</span> : null}
        {status.status === "FAILED" ? <span>Failed: {status.failureCode ?? "unknown"}</span> : null}
        {conn === "connected" ? <span className="text-green-700">Live ({scope === "CONTROL" ? "you are in control" : "view only"})</span> : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={!live || busy || conn === "connecting"} onClick={() => connect("VIEW")}>
          {conn === "connected" ? "Reconnect (view)" : "Watch"}
        </button>
        <button className={btn} disabled={!awaiting || busy || conn === "connecting"} onClick={() => connect("CONTROL")}>
          Take control
        </button>
        <button className={btn} disabled={!awaiting || busy} onClick={() => signal("RESUME")}>
          I&apos;m done, resume
        </button>
        <button className={btn} disabled={!(live) || busy} onClick={() => signal("CANCEL")}>
          Cancel run
        </button>
        {conn === "connected" ? (
          <button className={btn} onClick={disconnect}>Disconnect</button>
        ) : null}
      </div>

      {message ? <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{message}</p> : null}

      <div
        ref={screen}
        className="aspect-video w-full overflow-hidden rounded-lg border border-zinc-300 bg-zinc-900 dark:border-zinc-700"
        aria-label="Live browser"
      />
      <p className="text-xs text-zinc-500">
        Automation pauses while you act, and CAPTCHAs are never solved for you. Click “I&apos;m done, resume” when finished.
      </p>
    </div>
  );
}
