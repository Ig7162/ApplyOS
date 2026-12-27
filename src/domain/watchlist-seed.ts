import type { WatchAts } from "./watch-url";

export interface SeedCompany {
  readonly ats: WatchAts;
  readonly token: string;
  readonly name: string;
}

const gh = (token: string, name: string): SeedCompany => ({ ats: "GREENHOUSE", token, name });
const lv = (token: string, name: string): SeedCompany => ({ ats: "LEVER", token, name });
const ab = (token: string, name: string): SeedCompany => ({ ats: "ASHBY", token, name });

/**
 * Companies known to hire new-grad software engineers. Board tokens were written from memory and are NOT verified
 * against the live boards: a wrong one shows as NOT_FOUND on the watchlist page and is retried once a day.
 */
export const WATCHLIST_SEED: readonly SeedCompany[] = [
  gh("stripe", "Stripe"), gh("coinbase", "Coinbase"), gh("robinhood", "Robinhood"), gh("affirm", "Affirm"), gh("reddit", "Reddit"),
  gh("roblox", "Roblox"), gh("airbnb", "Airbnb"), gh("discord", "Discord"), gh("cloudflare", "Cloudflare"), gh("datadog", "Datadog"),
  gh("figma", "Figma"), gh("dropbox", "Dropbox"), gh("pinterest", "Pinterest"), gh("twilio", "Twilio"), gh("instacart", "Instacart"),
  gh("lyft", "Lyft"), gh("gitlab", "GitLab"), gh("mongodb", "MongoDB"), gh("elastic", "Elastic"), gh("okta", "Okta"),
  gh("duolingo", "Duolingo"), gh("brex", "Brex"), gh("samsara", "Samsara"), gh("checkr", "Checkr"), gh("flexport", "Flexport"),
  gh("scaleai", "Scale AI"), gh("anthropic", "Anthropic"), gh("databricks", "Databricks"), gh("vercel", "Vercel"), gh("asana", "Asana"),
  gh("carta", "Carta"), gh("chime", "Chime"), gh("toast", "Toast"), gh("gusto", "Gusto"), gh("airtable", "Airtable"),
  gh("pendo", "Pendo"), gh("amplitude", "Amplitude"), gh("pagerduty", "PagerDuty"), gh("spreedly", "Spreedly"), gh("webflow", "Webflow"),
  gh("verkada", "Verkada"), gh("sofi", "SoFi"), gh("block", "Block"), gh("twitch", "Twitch"), gh("faire", "Faire"),
  lv("palantir", "Palantir"), lv("plaid", "Plaid"), lv("spotify", "Spotify"), lv("zoox", "Zoox"),
  ab("notion", "Notion"), ab("openai", "OpenAI"), ab("ramp", "Ramp"), ab("cursor", "Cursor"), ab("sierra", "Sierra"),
  ab("linear", "Linear"), ab("vanta", "Vanta"), ab("retool", "Retool"), ab("replit", "Replit"), ab("harvey", "Harvey"),
  ab("decagon", "Decagon"), ab("modal", "Modal"), ab("supabase", "Supabase"),
];
