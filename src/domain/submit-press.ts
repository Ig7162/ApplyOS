/** Which device sent an application, or was at the controls when it went out. Pure, client safe. */

export interface PressDevice {
  sessionId: string | null;
  signedInAt: Date | null;
  /** From `pressDeviceName`: the user agent itself is not kept. */
  device: string;
}

export interface SubmitPress {
  /** SUBMIT = ApplyOS's own button was confirmed. CONTROL = mouse or keyboard was used in the live view. */
  kind: "SUBMIT" | "CONTROL";
  device: string;
  signedInAt: Date | null;
  createdAt: Date;
  lastAt: Date;
}

export const UNKNOWN_DEVICE = "an unknown device";

/** "Chrome on a Mac". Coarse on purpose. An automated browser says so when its user agent does. */
export function pressDeviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const on = /iPhone/.test(ua)
    ? "an iPhone"
    : /iPad/.test(ua)
      ? "an iPad"
      : /Android/.test(ua)
        ? "an Android device"
        : /Windows/.test(ua)
          ? "a Windows PC"
          : /Macintosh/.test(ua)
            ? "a Mac"
            : /CrOS/.test(ua)
              ? "a Chromebook"
              : /Linux/.test(ua)
                ? "a Linux computer"
                : null;
  const browser = /Headless/i.test(ua)
    ? "An automated browser"
    : /Edg(e|A|iOS)?\//.test(ua)
      ? "Edge"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\/|Chromium\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua) || /iPhone|iPad/.test(ua)
              ? "Safari"
              : null;
  if (browser && on) return `${browser} on ${on}`;
  return browser ?? (on ? `A browser on ${on}` : UNKNOWN_DEVICE);
}

const time = (at: Date) => `${at.toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} UTC`;

/** One line of the record, for the submission panel. */
export function pressLine(p: SubmitPress): string {
  const what =
    p.kind === "SUBMIT"
      ? `Submit was pressed in ApplyOS from ${p.device}, ${time(p.createdAt)}.`
      : `The live view was controlled from ${p.device}, ${time(p.createdAt)}${p.lastAt.getTime() - p.createdAt.getTime() >= 60_000 ? ` to ${time(p.lastAt)}` : ""}.`;
  return p.signedInAt ? `${what} That device signed in on ${time(p.signedInAt)}.` : what;
}
