/**
 * Clear warning signs of a scam or a fee-charging staffing agency in a posting's text. Pure rules, no AI. They only
 * warn: nothing is hidden or blocked, and they can be wrong.
 */

export const CAUTION_CODES = ["PAY_UPFRONT", "ID_UPFRONT", "CHAT_ONLY", "MONEY_HANDLING", "STAFFING_FARM"] as const;
export type CautionCode = (typeof CAUTION_CODES)[number];

const WORDS: Readonly<Record<CautionCode, string>> = {
  PAY_UPFRONT: "may ask you to pay up front",
  ID_UPFRONT: "asks for Social Security or bank details to apply",
  CHAT_ONLY: "hires through a chat app",
  MONEY_HANDLING: "asks you to handle checks or gift cards",
  STAFFING_FARM: "looks like a training or placement agency",
};

/** What is said about a job: why it may be a ghost job, and the caution line. */
export interface PostingFlags {
  ghost: string | null;
  caution: string | null;
}

/** A sentence warning people off, or saying what is never asked. */
const WARNING = /\b(?:never|will not|won't|would not|do not|does not|don't|doesn't|beware|scams?|scammers?|fraud\w*|phishing|impersonat\w*|no (?:\w+ )?fees?|not (?:ask|require|request|charge))\b/i;

const FEE = "(?:registration|application|training|processing|placement|onboarding|starter[- ]kit|equipment)";

const RULES: Readonly<Record<CautionCode, (sentence: string) => boolean>> = {
  PAY_UPFRONT: (s) =>
    new RegExp(
      `\\bpay (?:a |an |the |your )?(?:one[- ]time )?(?:\\$\\d[\\d,]* )?${FEE} (?:fee|deposit)\\b|\\b${FEE} (?:fee|deposit)(?: of \\$\\d[\\d,]*)? (?:is |will be )?(?:required|due|payable)\\b|\\byou (?:must|need to|will have to|are required to) pay (?:a |an |the )?(?:\\$\\d|(?:\\w+ )?(?:fee|deposit))|\\bupfront (?:fee|payment|deposit)\\b|\\bup-front (?:fee|payment|deposit)\\b`,
      "i",
    ).test(s),
  ID_UPFRONT: (s) =>
    /\b(?:ssn|social security (?:number|card)|bank (?:account )?(?:details|information|number)|routing number|credit card (?:number|details|information))\b/i.test(s) &&
    /\b(?:send|provide|include|submit|email|share|attach|enter)\b/i.test(s) &&
    !/\b(?:after (?:an |the |your |a )?offer|onboarding|background check|e-?verify|upon hire|after (?:you are |being )?hired?)\b/i.test(s),
  CHAT_ONLY: (s) =>
    /\b(?:interview\w*|to apply|contact (?:us|me|our|the)|reach (?:us|me|out)|message (?:us|me|our|the)|text (?:us|me)|add (?:us|me|our))\b[^.]{0,60}\b(?:whats ?app|telegram|wechat|google hangouts)\b/i.test(s) ||
    /\b(?:whats ?app|telegram|wechat)\b[^.]{0,40}(?:\binterview\w*|\+\d[\d ()-]{7,})/i.test(s),
  MONEY_HANDLING: (s) =>
    /\b(?:you will|you'll|you must|you need to|asked to)\b[^.]{0,30}\b(?:buy|purchase|send)\b[^.]{0,20}\bgift cards?\b|\bdeposit (?:a |the |our )?(?:check|cheque)\b|\b(?:check|cheque) (?:to|so you can) (?:buy|purchase)\b[^.]{0,20}\bequipment\b|\b(?:send|forward|wire)\b[^.]{0,30}\b(?:money|funds)\b[^.]{0,30}\b(?:western union|moneygram)\b/i.test(s),
  STAFFING_FARM: (s) =>
    /\bmarket(?:ing)? your (?:resume|profile)\b|\bbench sales\b|\bpay after placement\b|\b(?:guaranteed|assured) (?:job )?placement\b|\b\d{1,2}\s?% of your (?:first[- ]year )?salary\b/i.test(s),
};

export function cautionsIn(text: string): CautionCode[] {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s && !WARNING.test(s));
  return CAUTION_CODES.filter((code) => sentences.some((s) => RULES[code](s)));
}

export function cautionLine(codes: readonly string[]): string | null {
  const said = CAUTION_CODES.filter((c) => codes.includes(c)).map((c) => WORDS[c]);
  return said.length > 0 ? `Be careful: it ${said.join(", and it ")}.` : null;
}
