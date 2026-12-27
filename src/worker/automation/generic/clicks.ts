import type { PageControl } from "./scan";

/**
 * The click allowlist of the agent loop. Pure, and the ONLY thing that decides what may be clicked: a model can name a
 * control, never widen this. Anything not recognised is refused.
 */

export type ClickKind = "dismiss" | "upload_method" | "apply" | "apply_menu" | "apply_manually" | "resume_application" | "tab" | "next" | "add" | "cookie_reject" | "back";

/** Never clicked, whatever else the text says: sending the application, accounts, payments, consenting. */
export const FORBIDDEN_TEXT =
  /submit|\bsend\b|\bfinish\b|\bcomplete\b.*\bapplication\b|\bconfirm\b|^place\b|\bplace\b.*\border\b|\bpay(ment)?\b|\bsign[ -]?(in|up)\b|\blog[ -]?in\b|\bregister\b|\bcreate\b.{0,20}\baccount\b|\bforgot\b|\bpassword\b|\b(with|using|via) (google|linkedin|facebook|apple|github|indeed|seek|microsoft)\b|\baccept\b|\bagree\b|\ballow\b/i;

const TAIL = "[\\s\\u2192\\u00bb\\u203a>!]*$";
const APPLY_TEXT = new RegExp(`^(apply|easy apply( on .{0,40})?|(apply (now|for|to|on)|start (your |the )?application|i'm interested)\\b.{0,60}?)${TAIL}`, "i");
const NEXT_TEXT = new RegExp(
  `^(next( step)?|next: .{1,40}?|continue( to [a-z ]{1,30}?)?|save (and|&) (continue|next)|proceed( to [a-z ]{1,30}?)?|review( (my |your )?application)?)${TAIL}`,
  "i",
);
/** The item of an opened "Apply" menu that applies here: never another site's, never its help. */
const MENU_APPLY_TEXT = /^apply( now| manually)?$/i;
/** A link about applying, not the way to apply. */
const ABOUT_APPLY = /\b(help|faqs?|information|tips|how to)\b|\?/i;
const TAB_TEXT = /^(application|apply( now)?)$/i;
const ADD_TEXT = /^(\+\s*)?add( another| more)?( (education|school|degree|experience|work experience|employment|position|job|work history|education history|employment history))?$/i;
const REJECT_TEXT = /^(reject( all)?( cookies| non.?essential( cookies)?)?|decline( all)?( cookies)?|deny( all)?( cookies)?|(use )?(only )?(strictly )?(necessary|essential)( cookies)?( only)?|continue without accepting|close|dismiss|\u00d7|\u2715|x)$/i;

/** Workday's way back into an application already started. Never a bare "Resume": that is the upload. */
const RESUME_APPLICATION_TEXT = /^(continue|resume)( (my|your))? application$/i;

/** The site's way to an earlier page of the application. Never "Back to jobs" and the like. */
const BACK_TEXT = /^([\u2190\u00ab\u2039<]\s*)?((go )?back|previous( step| page)?)$/i;

/** A resume-first page's own way to a file. Never Dropbox, Google Drive, LinkedIn or Indeed. */
const UPLOAD_METHOD_TEXT = /^(from (your )?device|upload from (your )?device|from my computer|upload( a)? resume|use my (resume|cv))$/i;

/** The way past a resume-first choice by typing: a start click, only on such a page. */
export const TYPE_MYSELF_TEXT = /^type it in myself$/i;

const EDUCATION_RE = /\b(education|school|degree)\b/i;
const EXPERIENCE_RE = /\b(experience|employment|work history|position|job)\b/i;

export interface ClickContext {
  /** The page shows an application form: an "Apply" there is its submit. */
  hasForm: boolean;
  /** Entries the profile holds, to know whether another "Add" is warranted. */
  entries: { education: number; experience: number };
  /** The page is a Workday tenant's and there is a vault: its "Apply Manually" step leads to the sign-in wall. */
  workday?: boolean;
  /** That tenant also has an account in the vault: an application in progress may be continued. */
  workdayAccount?: boolean;
  /** Entry panels the page shows now (Workday, which starts a section with none). Without it one is assumed to be there. */
  existing?: { education: number; experience: number };
  /** Set only while the agent walks back to what it left empty: Back, or a step link named like that page's heading. */
  returning?: { stepNames: readonly string[] };
  /** Nothing is filled, a resume file input waits, and setting it brought no way on. */
  resumeMethod?: boolean;
  /** "Add" clicks already made per section kind. */
  added: { education: number; experience: number };
}

const clean = (text: string): string => text.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();

// ---------- pop-ups over the page ----------

const CLOSE_TEXT = /^(\u00d7|\u2715|\u2716|x|close|dismiss|not now|no,? thanks)$/i;
const CLOSE_NAME = /^(close|dismiss)\b/i;
/** Anything that reads as a decision, an account, a check or a loss of work: that pop-up is the user's. */
const OVERLAY_DECISION =
  /consent|privacy|\bterms\b|cookie|agree|legal|\bpolicy\b|\bpolicies\b|gdpr|disclaimer|arbitrat|sign[ -]?(in|up)\b|log[ -]?in\b|\bregist|\bcreate (an |your )?account\b|password|captcha|\brobot\b|\bverif|submit|session|\bexpir|\bleave\b|unsaved|discard|\bdelete\b|withdraw|\bsms\b|text message|personal (data|information)|data (processing|protection)|acknowledg|certif|signature/i;
const HARMLESS_CHOICE = /^(learn|read) more$/i;

const isCloseControl = (text: string, name: string): boolean => CLOSE_TEXT.test(text) || CLOSE_NAME.test(name);

/** The close control of a pop-up that covers the page and asks for nothing. */
export function isDismissControl(c: PageControl): boolean {
  const o = c.overlay;
  if (!o || o.blocked || c.disabled || c.href !== null || (c.type === "submit" && c.inForm)) return false;
  const text = clean(c.text);
  if (!isCloseControl(text, clean(o.name)) || FORBIDDEN_TEXT.test(text) || OVERLAY_DECISION.test(`${o.text} ${text} ${o.name}`)) return false;
  return o.choices.every((choice) => isCloseControl(clean(choice), clean(choice)) || HARMLESS_CHOICE.test(clean(choice)));
}

const CONSENT_BUTTON = /^(consent (&|and) continue|i consent|accept (&|and) continue|agree (&|and) continue)$/i;
const PRIVACY_NOTICE = /\bprivacy (policy|notice|statement)\b/i;
/** A second subject in the same dialog: the whole thing is the user's. */
const OTHER_SUBJECT =
  /market|promot|newsletter|\bsms\b|text(ing| messages?)|\bcalls?\b|background|credit|drug|consumer report|arbitrat|\bterms\b|employment agreement|talent (community|network|pool)|job alerts|signature|e-?sign|cookie|tracking|\bsell|\bsale\b|third[- ]part|biometric|record(ed|ing)|non-?compete/i;
const HARMLESS_BESIDE = /^(decline( (&|and) close)?|i decline|do not consent|cancel|close|back|\u00d7|x|(read (our |the )?)?privacy (policy|notice|statement)|(learn|read) more)$/i;
/** Longer than this is a whole policy nobody here can weigh. */
const MAX_NOTICE_CHARS = 1500;

export interface PrivacyGate {
  control: PageControl;
  /** Only a privacy notice: may be agreed to when the user switched that on. */
  plain: boolean;
}

/** A pop-up over the page that wants agreement to a privacy notice. Not reached through classifyClick. */
export function privacyGate(controls: readonly PageControl[]): PrivacyGate | null {
  for (const control of controls) {
    const o = control.overlay;
    if (!o || o.blocked || control.disabled || !CONSENT_BUTTON.test(clean(control.text)) || !PRIVACY_NOTICE.test(o.text)) continue;
    const plain =
      control.href === null && !(control.type === "submit" && control.inForm) && o.text.length <= MAX_NOTICE_CHARS && !OTHER_SUBJECT.test(o.text) &&
      o.choices.every((choice) => HARMLESS_BESIDE.test(clean(choice)) || CONSENT_BUTTON.test(clean(choice)));
    return { control, plain };
  }
  return null;
}

/** Which section an "Add" control extends; null when it is not an education or experience one. */
export function addSection(c: Pick<PageControl, "text" | "section">): "education" | "experience" | null {
  for (const text of [c.text, c.section]) {
    if (EDUCATION_RE.test(text)) return "education";
    if (EXPERIENCE_RE.test(text)) return "experience";
  }
  return null;
}

export function classifyClick(c: PageControl, ctx: ClickContext): ClickKind | null {
  if (c.disabled) return null;
  const text = clean(c.text);
  if (c.region === "cookie") {
    // Only refusing or closing. If the banner offers nothing but Accept, it is left alone.
    return REJECT_TEXT.test(text) ? "cookie_reject" : null;
  }
  if (isDismissControl(c)) return "dismiss";
  if (FORBIDDEN_TEXT.test(text)) return null;
  if (NEXT_TEXT.test(text)) return c.region === "main" && !/\b(reading|shopping|later)\b/i.test(text) ? "next" : null;
  // Past here nothing may submit a form that has fields on screen.
  if (c.type === "submit" && c.inForm) return null;
  if (ctx.returning && c.region === "main") {
    const name = text.replace(/^(step )?\d+[.):]?\s*/i, "").toLowerCase();
    if (BACK_TEXT.test(text) || ctx.returning.stepNames.some((n) => clean(n).toLowerCase() === name && name !== "")) return "back";
  }
  if (ctx.resumeMethod && c.region === "main" && (UPLOAD_METHOD_TEXT.test(text) || TYPE_MYSELF_TEXT.test(text))) return "upload_method";
  if (c.role === "tab") return TAB_TEXT.test(text) ? "tab" : null;
  if (!ctx.hasForm && ctx.workday && /^apply manually$/i.test(text)) return "apply_manually";
  if (!ctx.hasForm && ctx.workday && ctx.workdayAccount && c.region === "main" && RESUME_APPLICATION_TEXT.test(text)) return "resume_application";
  if (!ctx.hasForm && c.menu && c.region === "main" && MENU_APPLY_TEXT.test(text)) return "apply_menu";
  if (!ctx.hasForm && APPLY_TEXT.test(text) && !ABOUT_APPLY.test(text) && !/\b(with|using|via|filters?)\b/i.test(text)) return "apply";
  // A component's "+ Add" opens a sub-form with its own Save button: left to the user.
  if (ADD_TEXT.test(text) && c.region === "main" && c.href === null && !c.inShadow) {
    const section = addSection(c);
    if (!section) return null;
    const have = ctx.existing ? ctx.existing[section] : ctx.added[section] + 1;
    // The click count is capped too: an "Add" that adds nothing is not pressed forever.
    return have < ctx.entries[section] && ctx.added[section] < ctx.entries[section] ? "add" : null;
  }
  return null;
}

/** A control that would send the application: its presence means the human's turn has come. */
export function isSubmitControl(c: PageControl): boolean {
  if (c.region !== "main") return false;
  const text = clean(c.text);
  return /submit|send (my )?application|\bfinish\b|complete (my )?application/i.test(text) && !/\bsearch\b/i.test(text);
}
