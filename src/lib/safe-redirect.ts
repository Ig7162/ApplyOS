/** Only allow same-origin relative paths as post-login destinations (no open redirects). */
export function safeNextPath(input: unknown, fallback = "/dashboard"): string {
  if (typeof input !== "string") return fallback;
  if (!input.startsWith("/") || input.startsWith("//") || input.includes("\\")) return fallback;
  if (/[\u0000-\u001f]/.test(input)) return fallback;
  return input;
}
