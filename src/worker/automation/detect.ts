import type { PageLike } from "./types";

const CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  'iframe[src*="challenges.cloudflare"]',
  "[data-applyos-captcha]",
];

/**
 * Detects a human-verification challenge. We never solve or bypass these: a human always does.
 */
export async function detectCaptcha(page: PageLike): Promise<boolean> {
  for (const sel of CAPTCHA_SELECTORS) {
    if ((await page.locator(sel).count()) > 0) return true;
  }
  const html = (await page.content()).toLowerCase();
  return html.includes("verify you are human");
}
