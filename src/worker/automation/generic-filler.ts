import { mapCheckboxGroup } from "@/domain/checkbox-groups";
import { isFollowUpLabel } from "@/domain/follow-up";
import { withFieldHelp } from "./field-help";
import { shapeError } from "./shape-error";
import { disabilityBox, disabilitySignatureValue, isDisabilityQuestion, maySignDisability, type DisabilityBox } from "@/domain/disability-signature";
import { AI_LIMIT_WORDS } from "./ai-step";
import { followUpState, gatedResult, replayed, type ChildState } from "./follow-up-step";
import { asksToAgree, blocksThePage, coversTheForm, dialogMessage, offersToSendCode, isResumeGate, RESUME_GATE_STUCK, SEND_CODE_MESSAGE } from "@/domain/ready-check";
import { findDisabilityBoxes } from "./disability-form";
import { isOneTimeCodeLabel } from "@/domain/label-safety";
import { addSigns, isApplication, NO_SIGNS } from "@/domain/application-like";
import { isIdentifierSignIn, isSignInHost, signInMessage } from "@/domain/sign-in-page";
import { accountSystem, excludedAccountWords, SITE_ACCOUNT_MESSAGES } from "@/domain/site-account";
import { HandoffCapError } from "./form-not-found";
import { isSiteBlocked, siteBlockedStep } from "./site-blocked";
import { intentLabels } from "../ai/intent";
import { isSetupFactQuestion } from "@/domain/setup-questions";
import { runEquivalenceStep, type EquivalenceItem } from "./equivalence-step";
import { isBesideSignature, isDemographicConsentLabel } from "@/domain/acknowledgments";
import { aiBlockReason, isHindsightQuestion, isTextKind, MAX_AI_OPTIONS, withPosting, type AiQuestion, type AiQuestionKind, type DraftProblem, withCorrection } from "@/domain/ai-answer";
import { isWorkdayFinishDetail, isWorkdayHomePath, isWorkdayJobPath, MAX_RETURN_ATTEMPTS, MAX_SIGN_IN_ATTEMPTS, workdayReturnUrl, workdayTenantHost, WORKDAY_MESSAGES, type WorkdayChoice } from "@/domain/workday-account";
import { UNKNOWN_ABOUT_YOU, reportEntry, ruleSource, unfilledOutcome, type FillOutcome, type FillSource } from "@/domain/fill-report";
import { chooseComboboxOption, isEeoLabel, mapAcknowledgment, mapField, mootFollowUp, isDeadlineQuestion, isShortFactLabel, normalizeLabel, ruleChoice, type FieldDescriptor, type FieldKind, type MappingResult } from "@/domain/form-field-mapping";
import { exactOptionIndex, findLearned } from "@/domain/learned-answers";
import { pickSavedAnswer } from "@/domain/saved-answers";
import { chooseEeoOption } from "@/domain/eeo-mapping";
import { isPrivateScreeningLabel } from "@/domain/saved-screening";
import { homeAddressPart, isHomeAddressLabel, chooseZipSuggestion, isPostalCodeLabel, streetRefused } from "@/domain/home-address";
import { isOpenDegreeChoice } from "@/domain/degree-choice";
import { chooseSelectOption } from "@/domain/select-choice";
import { chooseSavedOption, searchTextFor, SHOWS_PICKED } from "@/domain/saved-choice";
import type { ProviderName } from "../ai/providers";
import { actorWrite, fixField, withFieldFix } from "./field-fix";
import { focusField } from "./field-focus";
import { pageReport, readPageAnswers, receiptFrom } from "./page-value";
import { isCoverLetterField } from "@/domain/cover-letter";
import { reformatValue, sameValue } from "@/domain/field-format";
import { withCoverLetter, type CoverOutcome, type CoverSlot } from "./cover-letter";
import { blockFileChooser, installDom, readShadowText } from "./generic/dom";
import { refineScan } from "./generic/refine";
import { findRegion } from "@/domain/regions";
import { CODE_SENT_RE, codePageRefusal, emailedCodePage, CODE_MESSAGE, MAIL_WORDS, type MailSecret } from "@/domain/verification-mail";
import { codeBoxes, codeEntry, enterCode, isCodeField, openVerificationLink, visibleText, type CodeOutcome } from "./mail-code";
import { CAPTCHA_NEXT_MESSAGE, greyedButtonMessage, noticeGateMessage, PRIVACY_GATE_MESSAGE } from "@/domain/block-page";
import { classifyClick, isSubmitControl, addSection, privacyGate, type ClickKind, TYPE_MYSELF_TEXT } from "./generic/clicks";
import { acceptValue, AGENT_MAX_TOKENS, buildAgentMessages, buildSnapshot, draftRefusal, draftRest, needsCheck, parseAgentReply, type AgentAction, type AskableField, type PageState } from "./generic/model";
import { captureWindowOpen, MAX_CONTROLS, MAX_FIELDS, pageScanSchema, readWindowOpen, scanPage, type GenericField, type PageControl, type PageScan } from "./generic/scan";
import { accountSite, isAtsUrl, isForbidden, sameOrigin } from "./generic/urls";
import { tabDecision, type TabPage } from "./tabs";
import { ActionError, offeredOptions, type OptionsInfo } from "./greenhouse/actions";
import { boundedWait } from "./greenhouse/settle";
import { installNameShim } from "./greenhouse-filler";
import { readJobDescription } from "./job-description";
import { gotoWithRetry } from "./navigation";
import { withValues } from "./recheck";
import { checkForm, proofLabel, proveBeforeReady, valuedRead, type Answer, type ProofRead, type ProofSource } from "./proof";
import { fieldKeys, type PageProof } from "@/domain/proof";
import { withResumeSwap, type ResumeSlot } from "./resume-swap";
import { expectedOf, selfCheck, type Shown, type Written } from "./self-check";
import type { AutomationLog, FileUpload, FillerContext, FormFiller, PageLike, StepResult } from "./types";
import { WorkdayActor } from "./workday/actor";
import { assignEntries, entryNameFields, mapWorkdayField } from "./workday/rules";
import { isCreateAccountFormShowing, createWorkdayAccountOnPage, isSignedInToWorkday, resendWorkdayVerification, signInToWorkday, type WorkdayPage } from "./workday-auth";
import {
  createSiteAccountOnPage, identifyOnSite, lookAtSiteWall, signInToSite, siteCreateFormShowing, wallOffered,
  type SitePage, type SiteWallKind,
} from "./site/site-auth";
import { bindReadSignal, steadyRead } from "./steady-read";

/**
 * The page-agnostic agent ("AI filler v2"), for any job page no dedicated adapter claims. A bounded loop: snapshot the
 * page, apply the deterministic rules, ask the model about what is left, click only what clicks.ts allows, repeat until
 * the page to review. HARD RULES (see CLAUDE.md "AI filler v2"): it never submits, never signs in or creates an account
 * (the exceptions are an account wall with the user's approved account: a Workday tenant's through workday-auth.ts,
 * another supported site's through site/site-auth.ts),
 * never touches a CAPTCHA, never accepts terms or cookies, and always ends at a FINAL_REVIEW handoff.
 */

export interface GenericOptions {
  /** Dedicated adapters: a URL (page, redirect, link or iframe) one of them claims is handed to it. */
  adapters?: readonly FormFiller[];
  formWaitMs?: number;
  /** Extra wait for a known job-system iframe injected late, before saying no form was found. */
  lateFrameWaitMs?: number;
  pollMs?: number;
  fieldTimeoutMs?: number;
  /** Grace for a timed-out field action to finish before the actor stops acting. */
  stuckGraceMs?: number;
  optionWaitMs?: number;
  settleLoadMs?: number;
  settleIdleMs?: number;
  settlePauseMs?: number;
  /** Wait after a resume upload, for the site to parse it. */
  parsePauseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxHandoffs?: number;
  /** Loop iterations per run. */
  maxSteps?: number;
  maxModelCallsPerPage?: number;
}

export const DESCRIPTION_SELECTORS: readonly string[] = ['[class*="job-description"]', '[class*="jobDescription"]', '[id*="job-description"]', '[class*="description"]', "article", "main"];

const MSG = {
  noForm: "Couldn't find an application form. Open it yourself, then press I'm done, resume.",
  external: "The Apply button leads to another site. Open the application form yourself, then press I'm done, resume.",
  login: "Sign in or create the account yourself, then press I'm done, resume.",
  code: CODE_MESSAGE,
  notReady: "ApplyOS couldn't get to a form ready to send. Finish it yourself, then press I'm done, resume.",
  captcha: " The page has a CAPTCHA: solve it yourself when you submit.",
  stepCap: "This application has too many steps to continue automatically. Finish and submit it yourself.",
  done: "Everything is filled. Review the application and press Submit yourself.",
  robot: "Everything is filled. Tick I'm not a robot, then submit.",
  partly: "Some fields may still be empty. Review the application and press Submit yourself.",
  setPassword: "Choose a password for this site, then submit. The earlier pages are filled in.",
  rejected: "The site did not accept this page. Fix the highlighted fields, then press I'm done, resume.",
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const labelForLog = (label: string): string => label.replace(/\s+/g, " ").trim().slice(0, 90);

/** Resumes with the create-account form still showing before the sign-in is simply the user's. */
const MAX_FINISH_REASKS = 3;
/** How often a pop-up over one page is closed before it is left there. */
const MAX_DISMISSALS = 2;

const CONFIRM_TEXT = /thank you for (applying|your application)|thanks for applying|application (has been )?(successfully )?(submitted|received)/i;
/** Questions about somebody else: the candidate's own contact details must never go there. */
const THIRD_PARTY = /\b(references?|referrer|referred by|emergency|supervisor|manager|recruiter)\b/;
const OPEN_QUESTION = /^(why|describe|tell|explain|share|please (describe|tell|explain|share))\b/;
const FILLED_OUTCOMES: ReadonlySet<string> = new Set(["FILLED", "AI_ANSWERED", "ALREADY_FILLED", "RESUME_UPLOADED", "COVER_FILLED"]);

export async function scan(page: PageLike, tag: boolean): Promise<PageScan> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    await page.evaluate(installDom, undefined);
    const workday = workdayTenantHost(page.url()) !== null;
    const parsed = pageScanSchema.safeParse(await page.evaluate(scanPage, { tag, max: MAX_FIELDS, maxControls: MAX_CONTROLS, ...(workday ? { workday } : {}) }));
    if (!parsed.success) throw shapeError("Page scan", parsed.error);
    const found = refineScan(parsed.data);
    return { ...found, fields: await withFieldHelp(page, found.fields) };
  });
}

/** The page's markup plus what only shadow roots show. */
async function pageText(page: PageLike): Promise<string> {
  return steadyRead(page, async () => {
    const html = await page.content();
    await page.evaluate(installDom, undefined);
    const shadow = await page.evaluate(readShadowText, undefined);
    return typeof shadow === "string" && shadow !== "" ? `${html}\n${shadow}` : html;
  });
}

/** Where something is, without the query or fragment (they can carry tokens or personal data). */
function bareUrl(url: string, part: "origin" | "host"): string {
  if (!URL.canParse(url)) return url === "srcdoc" ? url : "other";
  const u = new URL(url);
  return `${u[part]}${u.pathname}`;
}

/** A field's identity across re-scans: a reused DOM node with another question is a new field. */
const keyOf = (f: GenericField): string => `${f.aid}|${f.label}`;
/** A photo upload: never gets a document, and on its own is not an application form. */
const isImageUpload = (f: GenericField): boolean =>
  f.kind === "file" && (/\b(photo|image|picture|avatar|headshot)\b/.test(normalizeLabel(`${f.label} ${f.hint ?? ""}`)) || (!!f.accept && f.accept.split(",").every((a) => /^\s*(image\/|\.(png|jpe?g|gif|bmp|webp|heic)\s*$)/i.test(a))));
export const hasForm = (s: PageScan): boolean => {
  const fields = s.fields.filter((f) => !isImageUpload(f));
  return fields.length >= 2 || fields.some((f) => f.kind === "file");
};

/** Exact wordings (normalized) of a resume upload's own "autofill the form from it" tick. */
const AUTOFILL_BOX =
  /^((fill( out| in)?|auto ?fill|populate|pre ?fill|complete) (out )?((the|this|my|your) )?application( form)? (with|from|using) ((my|your|the) )?(resume|cv)|auto ?fill (from|with) ((my|your|the) )?(resume|cv)|use (my|your|the) resume to (fill( out| in)?|auto ?fill|complete) ((the|this) )?application( form)?)$/;

/** "This site needs an account", naming the site. */
function accountMessage(url: string): string {
  const excluded = excludedAccountWords(url);
  if (excluded) return excluded;
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  return `This site needs an account${host ? ` (${host})` : ""}. ${MSG.login}`;
}

/** A control that could send what is on screen. Wider than isSubmitControl: it only decides whether to say "ready". */
export function canSend(c: PageControl, s: PageScan): boolean {
  if (c.region === "cookie") return false;
  const text = c.text.trim();
  if (isSubmitControl(c) || /submit|^(send|done)$/i.test(text)) return true;
  // "Apply" sends only as a button that closes a form: a link, or one beside nothing filled, is the way in.
  if (/^apply( now)?$/i.test(text)) return c.href === null && c.role !== "link" && (c.inForm || s.fields.some((f) => f.filled));
  return c.type === "submit" && c.inForm && !/next|continue|search|sign|log ?in/i.test(text);
}

/** A posting that offers its own way in, with nothing but uploads on it: those are tools beside it, not the form. */
function landingUploads(s: PageScan): boolean {
  const none = { education: 0, experience: 0 };
  return (
    s.fields.length > 0 && s.fields.every((f) => f.kind === "file") &&
    s.controls.some((c) => c.href !== null && classifyClick(c, { hasForm: false, entries: none, added: none, workday: false }) === "apply")
  );
}

/** An emailed or texted code (never a CAPTCHA): the user's to type. */
const asksForCode = (s: PageScan): boolean =>
  s.fields.length > 0 && s.fields.length <= 8 &&
  s.fields.some((f) => !f.filled && f.kind !== "file" && (isOneTimeCodeLabel(f.label) || /^enter (the |your )?code\b/i.test(f.label)) && !/captcha|robot|human/i.test(f.label));

const isGreenhouseHost = (url: string): boolean => /(^|\.)greenhouse\.io$/.test(new URL(url).hostname);

/**
 * A page that asks only for a code and says it was emailed, however the box is named: single-character boxes, or one
 * box that says no more than "Code".
 */
async function emailedCodeAsked(page: PageLike, s: PageScan): Promise<boolean> {
  const boxes = codeBoxes(s) !== null;
  if (!boxes && codeEntry(s) === null) return false;
  const text = await visibleText(page);
  return emailedCodePage(text) && (boxes || CODE_SENT_RE.test(text));
}

/** The account name alone, the password on the next screen: the user's, like any sign-in. */
export const identifierSignIn = (s: PageScan, url: string): boolean => !s.password && isIdentifierSignIn({ url, title: s.title, headings: s.headings, fields: s.fields, controls: s.controls });

/** Read-only: a confirmation replaced the form. Wording alone is not enough, job pages often say it ahead of time. */
async function confirmationShown(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    if ((await scan(page, false)).fields.length > 0) return false;
    const path = URL.canParse(page.url()) ? new URL(page.url()).pathname : "";
    return /\/(confirmation|thank[-_]?you|thanks|submitted)\b/i.test(path) || CONFIRM_TEXT.test(await pageText(page));
  });
}

const COVER_RE = /cover ?letter/;
const RESUME_RE = /(resume|résumé|curriculum|\bcv\b)/;
/** A label that names nothing: an uploader's own wording, or none at all. */
const NO_NAME_RE = /^(unlabelled field \d+ on this page|((upload|attach|choose|browse|add|drop)( (a|your))?( (file|document|attachment))?( here)?|file|document|attachment)?)$/;
const fileName = (f: GenericField): string => normalizeLabel(`${f.label} ${f.hint ?? ""}`);
const namesResume = (f: GenericField): boolean =>
  f.zone !== "cover" && !COVER_RE.test(fileName(f)) && (f.zone === "resume" || RESUME_RE.test(fileName(f)) || RESUME_RE.test(normalizeLabel(f.section ?? "")));
/** "Easy Apply": an upload that only pre-fills the form. Used when it is the only one. */
const PARSER_WORDS = /\b(easy apply|autofill(s|ed)?|auto fill(s|ed)?|autocomplete|automatically (fill(s|ed)?( (out|in))?|complete)|pars(e|es|ed|ing)|pre ?fill(s|ed)?|save (you )?(some )?time)\b/;
const PLAIN_RESUME = /^(upload |attach )?(your )?(resume|cv)( cv| resume)?( required)?$/;
/** A section's words only speak for an upload whose own label does not plainly say "Resume". */
const isParserUpload = (f: GenericField): boolean => {
  const label = normalizeLabel(f.label);
  return PARSER_WORDS.test(label) || (!PLAIN_RESUME.test(label) && PARSER_WORDS.test(normalizeLabel(f.section ?? "")));
};
/** Takes documents, or does not say. */
const takesDocuments = (f: GenericField): boolean => !f.accept || /pdf|doc/i.test(f.accept);

export function isResumeField(f: GenericField, all: readonly GenericField[]): boolean {
  if (f.zone === "cover" || COVER_RE.test(fileName(f)) || isImageUpload(f)) return false;
  const others = all.filter((x) => x !== f && x.kind === "file" && x.zone !== "cover" && !COVER_RE.test(fileName(x)) && !isImageUpload(x) && takesDocuments(x));
  // Beside an upload that takes the resume itself, the parser one is left alone.
  if (isParserUpload(f)) return !others.some((x) => !isParserUpload(x) && (namesResume(x) || NO_NAME_RE.test(normalizeLabel(x.label))));
  if (namesResume(f)) return true;
  // No upload names the resume and exactly one names nothing: that one.
  const files = all.filter((x) => x.kind === "file" && !isImageUpload(x) && !isParserUpload(x));
  const unnamed = files.filter((x) => x.zone !== "cover" && NO_NAME_RE.test(normalizeLabel(x.label)) && takesDocuments(x));
  return !files.some(namesResume) && unnamed.length === 1 && unnamed[0] === f;
}

function mapperKind(kind: GenericField["kind"]): FieldKind {
  if (kind === "yesno") return "radio";
  return kind === "checkboxes" ? "unknown" : kind;
}

/** The rules' answer. Files are decided by the caller. */
function mapGeneric(f: GenericField, ctx: FillerContext, besideSignature: boolean): MappingResult {
  const n = normalizeLabel(f.label);
  const unanswered: MappingResult = f.required ? { kind: "NEEDS_HUMAN", reason: "UNKNOWN_QUESTION" } : { kind: "SKIP" };
  const eeo = f.eeoSection === true || isEeoLabel(f.label);
  const consent = ctx.profile.answers.autoDemographicConsent === true && isDemographicConsentLabel(f.label);
  if (eeo && !ctx.eeo && !consent) return unanswered;
  if (f.kind === "checkboxes") {
    // Consent to a self-ID survey is an agreement; the survey's own questions are never an ordinary group.
    if (eeo) return mapAcknowledgment({ ...f, kind: "checkboxes" }, ctx.profile.answers) ?? unanswered;
    return mapCheckboxGroup(f, ctx.profile.answers);
  }
  // Essays belong to the AI step or the human, never to a keyword rule ("Why this university?" is not the school name).
  if (!eeo && !isDeadlineQuestion(f.label) && ((f.kind === "textarea" && !isShortFactLabel(f.label)) || (f.kind === "text" && OPEN_QUESTION.test(n)) || THIRD_PARTY.test(n))) return unanswered;
  const descriptor: FieldDescriptor = {
    key: f.selector,
    label: f.label,
    kind: mapperKind(f.kind),
    required: f.required,
    ...(f.options ? { options: f.options } : {}),
    ...(f.multi ? { multi: true } : {}),
    ...(f.help ? { help: f.help } : {}),
    ...(f.widget === "datepicker" || f.widget === "date" ? { dateBox: true } : {}),
    ...(f.eeoSection ? { eeoSection: true } : {}),
    // A history section's contact boxes are about that entry, also when no repeated panel was made out.
    ...(f.section ? { section: f.section } : {}),
    ...(besideSignature ? { besideSignature: true } : {}),
  };
  return mapField(descriptor, ctx.profile.answers, ctx.eeo ?? null);
}

/** May a failed dropdown's option texts be logged? Never for EEO or private questions, nor lists a typed search made. */
const mayShowOptions = (f: GenericField): boolean =>
  !isPostalCodeLabel(f.label) &&
  f.eeoSection !== true && !isEeoLabel(f.label) && !f.entry && f.widget !== "autocomplete" && f.widget !== "prompt" &&
  !isPrivateScreeningLabel(f.label) && !isHomeAddressLabel(f.label) && !/\b(clearance|city|location|address|county)\b/.test(normalizeLabel(f.label));

/**
 * What the NO_OPTION log line says the list offered. Address, city, ZIP and county lists can spell out where the user
 * lives, so only their shape goes in ("99999, Aaaaaa, AA"); EEO and other private questions say nothing.
 */
function offeredForLog(f: GenericField, seen: OptionsInfo | undefined) {
  if (!seen || mayShowOptions(f)) return seen;
  // A school or an employer that was searched for: only how many options each search listed.
  if (f.entry && f.eeoSection !== true && !isEeoLabel(f.label)) return { optionsSeen: seen.optionsSeen, ...(seen.trail ? { trail: seen.trail } : {}) };
  const label = normalizeLabel(f.label);
  if (f.eeoSection === true || isEeoLabel(f.label) || f.entry || !(isPostalCodeLabel(f.label) || isHomeAddressLabel(f.label) || /\b(city|location|address|county)\b/.test(label))) return {};
  return { optionsSeen: seen.optionsSeen, optionsSample: seen.optionsSample.map((t) => t.replace(/\p{Lu}/gu, "A").replace(/\p{Ll}/gu, "a").replace(/\p{N}/gu, "9")) };
}

/** A "(Day)" part that may be left blank: only the question's mark asks for it, and the list offers "N/A". */
const dayMayBeBlank = (f: GenericField): boolean =>
  f.starOnly === true && /\(\s*day\s*\)\s*\*?\s*$/i.test(f.label) && (f.options ?? []).some((o) => /^\s*(n\/?a|not applicable)?\s*$/i.test(o));

interface Done {
  field: GenericField;
  outcome: string;
  source: "rules" | "past" | "ai" | "eeo" | "resume" | "page" | "none";
  value?: string | readonly string[];
}

/** What the loop remembers about the page it is on. */
interface PageMemory {
  id: number;
  url: string;
  keys: Set<string>;
  /** Fields already uploaded to or put to the model. */
  attempted: Set<string>;
  modelCalls: number;
  /** The one more try for drafts the honesty checks refused was used. */
  corrected: boolean;
  askedHuman: boolean;
  /** Saved answers were read again for this page. */
  reloaded: boolean;
  fedErrors: boolean;
  rejected: boolean;
  /** Fields the site complained about that were already written once more. */
  retried: Set<string>;
  /** The disability form (CC-305): its name and date boxes, whether the question was answered here, and what was signed. */
  signatureBoxes: Map<string, DisabilityBox>;
  disabilityAnswered: boolean;
  signed: Set<string>;
  /** The resume went in here once: a second upload box does not get another copy. */
  resumed: boolean;
  /** Path and field names: the same form served again has the same one, whatever its ids are. */
  shape: string;
  /** Workday entry fields already written over whatever the resume parser put there. */
  written: Set<string>;
  /** Which page of the application this is, counted from 1 (the same page seen again keeps its number). */
  number: number;
  /** What was typed here, by label: what a format complaint is rewritten from. */
  wrote: Map<string, string>;
  reformatted: Set<string>;
  /** Saved job / school chosen for each panel of this page. */
  assigned: { experience: Map<number, number>; education: Map<number, number> };
  logged: boolean;
}

const newPage = (id: number): PageMemory => ({ id, url: "", shape: "", resumed: false, keys: new Set(), attempted: new Set(), modelCalls: 0, corrected: false, askedHuman: false, reloaded: false, fedErrors: false, rejected: false, retried: new Set(), signatureBoxes: new Map(), disabilityAnswered: false, signed: new Set(), written: new Set(), number: 0, wrote: new Map(), reformatted: new Set(), assigned: { experience: new Map(), education: new Map() }, logged: false });

/** Required fields gone past on one page, for the single handoff at the end. */
interface Deferred {
  labels: string[];
  /** Something else to check there (Workday's extra entries). */
  note: string;
  /** The page's heading, to find a step link back to it. */
  heading: string;
}

const pageList = (entries: ReadonlyArray<readonly [number, Deferred]>): string =>
  entries.flatMap(([page, d]) => (d.labels.length > 0 ? [`Page ${page}: ${d.labels.join("; ")}.`] : [])).join(" ");

const fieldNames = (fields: readonly GenericField[]): string[] => fields.map((f) => `${normalizeLabel(f.label)}|${f.kind}`).sort();

/** A page's signature: its address without the query, and its field names and kinds. Never DOM ids. */
function shapeOf(url: string, fields: readonly GenericField[]): string {
  let path = url;
  try {
    const u = new URL(url);
    path = `${u.origin}${u.pathname}${u.hash}`;
  } catch {
    /* not a URL: compared as it is */
  }
  return `${path}\n${fieldNames(fields).join("\n")}`;
}

/** A field the site is objecting to: its own message, or a required one marked invalid. */
const complainedAbout = (f: GenericField): boolean => Boolean(f.error) || (f.invalid === true && f.required);

/** Names them for the handoff (labels only, never the message, which can quote what was typed). */
const siteErrors = (fields: readonly GenericField[]): string => {
  const names = [...new Set(fields.filter(complainedAbout).map((f) => labelForLog(f.label)))];
  return names.length > 0 ? `The site shows an error on: ${names.join("; ")}.` : "";
};

const requiredEmpty = (fields: readonly GenericField[]): string[] => fields.filter((f) => f.required && !f.filled).map((f) => normalizeLabel(f.label));

/** Did pressing Next show another page? A rejected page keeps its fields and says what is wrong. */
function movedOn(before: { url: string; keys: ReadonlySet<string>; shape?: string; empty?: readonly string[] }, after: PageScan, url: string): boolean {
  // The same form served again (a server-side refusal), with what was missing still missing, is not another page.
  if (before.shape !== undefined && before.empty && before.empty.length > 0 && shapeOf(url, after.fields) === before.shape) {
    const still = new Set(requiredEmpty(after.fields));
    if (before.empty.every((l) => still.has(l))) return false;
  }
  if (url !== before.url) return true;
  const now = new Set(after.fields.map(keyOf));
  if (before.keys.size === 0) return now.size > 0;
  const kept = [...before.keys].filter((k) => now.has(k)).length;
  return kept === 0 || (kept < before.keys.size && after.errors.length === 0);
}

/** A pick-only select takes exactly the option the user named; nothing is typed. */
const menuWrite = (actor: WorkdayActor, selector: string) => async (values: string[]): Promise<void> => {
  const [value = ""] = values;
  if (values.length !== 1) throw new ActionError("REFUSED");
  await actor.pickFromMenu(selector, (texts) => exactOptionIndex(texts, value));
};

/** A yes/no pair or a drawn choice: the one button named by the answer, checked to be the chosen one. */
const buttonWrite = (actor: WorkdayActor, f: GenericField) => async (values: string[]): Promise<void> => {
  const [value = ""] = values;
  const selector = f.optionSelectors?.[exactOptionIndex(f.options ?? [], value) ?? -1];
  if (values.length !== 1 || !selector) throw new ActionError("NO_OPTION");
  await (f.widget === "choice" ? actor.clickChoice(selector) : actor.clickToggle(selector));
};

export function createGenericFiller(opts: GenericOptions = {}): FormFiller {
  const adapters = opts.adapters ?? [];
  const sleep = opts.sleep ?? realSleep;
  const pollMs = opts.pollMs ?? 500;
  const formWaitMs = opts.formWaitMs ?? 12_000;
  const lateFrameWaitMs = opts.lateFrameWaitMs ?? 8_000;
  const fieldTimeoutMs = opts.fieldTimeoutMs ?? 8_000;
  const optionWaitMs = opts.optionWaitMs ?? 4_000;
  const settleLoadMs = opts.settleLoadMs ?? 8_000;
  const settleIdleMs = opts.settleIdleMs ?? 6_000;
  const settlePauseMs = opts.settlePauseMs ?? 1_000;
  const parsePauseMs = opts.parsePauseMs ?? 3_000;
  const maxHandoffs = opts.maxHandoffs ?? 5;
  const maxSteps = opts.maxSteps ?? 40;
  const maxModelCalls = opts.maxModelCallsPerPage ?? 12;

  const adapterFor = (url: string): FormFiller | undefined =>
    // A job-board list is not an application form.
    /\/embed\/job_board\b/.test(url) ? undefined : adapters.find((a) => a.matches(url));

  return {
    matches: () => true,
    // The run may have handed over to an ATS adapter after navigating, so choose by where the page is now.
    recheck: async (page, jobUrl) => {
      const adapter = adapterFor(page.url());
      if (adapter?.recheck) return adapter.recheck(page, jobUrl);
      const { fields } = await scan(page, false);
      // A one-time code is never read back: selector "" reads nothing.
      return withValues(page, fields.map((f) => (isCodeField(f) || f.maxLength === 1 ? { ...f, selector: "" } : f)));
    },

    run: (ctx) => {
      const actor = new WorkdayActor(ctx.page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs });
      const targets = async () =>
        (await scan(ctx.page, false)).fields.map((f) => ({ label: f.label, kind: f.kind, eeo: f.eeoSection === true, multi: f.multi, selector: f.selector, optionSelectors: f.optionSelectors, write: f.widget === "menu" ? menuWrite(actor, f.selector) : f.widget === "choice" || f.kind === "yesno" ? buttonWrite(actor, f) : actorWrite(actor, f) }));
      return withFieldFix(withCoverLetter(ctx, sleep, (cover) => withResumeSwap(ctx, sleep, (slot) => steps(ctx, slot, cover))), (request) =>
        fixField(request, {
          sleep,
          read: async () => withValues(ctx.page, (await scan(ctx.page, false)).fields),
          targets,
        }),
        (label) => focusField(label, { page: ctx.page, targets }),
      );
    },
  };

  async function* steps(ctx: FillerContext, slot: ResumeSlot, cover: CoverSlot): AsyncGenerator<StepResult> {
      const { page, jobUrl, signal, profile, ai, report } = ctx;
      const log: AutomationLog = ctx.log ?? (() => undefined);
      bindReadSignal(page, signal);
      const newActor = () => new WorkdayActor(page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs, onStuck: () => log("generic.actor_stuck") });
      let actor = newActor();

      const settle = async () => {
        await page.waitForLoadState("domcontentloaded");
        await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
        await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
        signal.throwIfAborted();
        await sleep(settlePauseMs);
      };
      const open = async (url: string) => {
        await gotoWithRetry(page, url, { sleep, signal, log });
        await settle();
      };
      const logDispatch = (url: string) => log("generic.dispatch", { host: new URL(url).hostname });
      const human = (reason: "UNKNOWN_FIELD" | "LOGIN_REQUIRED" | "CAPTCHA", detail: string, isResolved: (p: PageLike) => Promise<boolean>): Extract<StepResult, { kind: "NEEDS_HUMAN" }> => {
        handedOver = true;
        return { kind: "NEEDS_HUMAN", reason, detail, isResolved };
      };
      /** Where a link may be followed to. Anything else is the human's. */
      const followable = (url: string, here: string) => sameOrigin(url, here) || adapterFor(url) !== undefined || accountSite(url) !== null || isAtsUrl(url);

      const resumeTarget = (f: GenericField) => ({
        label: f.label,
        inputSelector: f.selector,
        present: async () => (await scan(page, false)).fields.some((x) => x.kind === "file" && keyOf(x) === keyOf(f)),
        upload: (file: FileUpload) => actor.uploadFile(f.selector, file),
      });

      let posting: string | null = null;
      const capture = async () => {
        if (ai && posting === null) posting = await readJobDescription(page, { selectors: DESCRIPTION_SELECTORS, bodyFallback: true }, { ats: "generic", signal, log });
        if (posting) await ctx.onDescription?.(posting);
      };

      const visited = new Set<string>([jobUrl]);
      const used = new Set<string>();
      const added = { education: 0, experience: 0 };
      /** Fields whose rule was found by classifying the wording, and ones matched to a differently worded option. */
      const viaIntent = new Set<string>();
      /** For the answer receipt: the wording each classified field was read as, and the saved answer an option was matched to. */
      const readAs = new Map<string, string>();
      const closestTo = new Map<string, string>();
      /** Fields the user's correction speaks for: no other route may answer them. */
      const held = new Set<string>();
      /** What the rules would have written into a field that was already filled. */
      const ruledFilled = new Map<string, MappingResult>();
      /** Follow-up questions (domain/follow-up.ts). */
      const children = new Map<string, ChildState>();
      const matchedKeys = new Set<string>();
      /** Required written questions the model could not answer from the candidate's data. */
      const unknownToUs = new Set<string>();
      /** Fields filled from the user's past answer (field key -> answer id). */
      const fromPast = new Map<string, string>();
      /** The rule's own answer behind a replayed one, used if the replayed one will not go in. */
      const behind = new Map<string, MappingResult>();
      const retreat = (key: string): MappingResult | undefined => {
        const ruled = behind.get(key);
        if (ruled) {
          behind.delete(key);
          fromPast.delete(key);
        }
        return ruled;
      };
      let pastAnswers = ctx.learned?.answers ?? [];
      /** Every question seen on any page, so none is counted as still to come. */
      const seenLabels = new Set<string>();
      /** We took a site's "autofill from resume" tick out, so its entry panels are ours to add from the saved history. */
      let autofillOff = false;
      const entries = { education: ai?.context.candidate.education.length ?? 0, experience: ai?.context.candidate.experience.length ?? 0 };
      /** Fields an "Add" click revealed: the rules only know the latest entry, so these are the model's. */
      let addedFields: Set<string> | null = null;
      const modelOnly = new Set<string>();
      const reported = new Set<string>();
      const counts: Record<string, number> = {};
      const aiLabels: string[] = [];
      let memory = newPage(0);
      /** Next presses by page signature, and what was filled at them: never pressed again for nothing new. */
      const presses = new Map<string, { n: number; filled: Set<string> }>();
      /** Fields the agent went past without an answer, by page number. */
      const deferred = new Map<number, Deferred>();
      const knownPages: Array<{ url: string; labels: Set<string> }> = [];
      /** The number of a page seen before (same address, mostly the same questions); 0 for a new one. */
      const findPage = (url: string, labels: readonly string[]): number =>
        1 +
        knownPages.findIndex((p) => {
          const shared = labels.filter((l) => p.labels.has(normalizeLabel(l))).length;
          return p.url === url && shared > 0 && shared >= 0.6 * Math.min(labels.length, p.labels.size);
        });
      const pageNumber = (url: string, labels: readonly string[]): number =>
        findPage(url, labels) || knownPages.push({ url, labels: new Set(labels.map(normalizeLabel)) });
      /** Walking back to the first page with something left; `revisiting` stays on for the rest of the run. */
      let returning = false;
      let revisiting = false;
      let askedAtEnd = false;
      const reportedLabels = new Set<string>();
      // Proof before Ready (proof.ts): each form page as it was checked when Next took us past it.
      const committed = new Map<number, { proof: PageProof; shot: Buffer | null }>();
      const formPages = new Set<number>();
      const pageAnswers = new Map<number, Map<string, Answer>>();
      const asked = new Set<string>();
      const openLabels = new Set<string>();
      /** Cover letter fields already answered (page id + field key), so a page read twice is not written twice. */
      const coverDone = new Map<string, CoverOutcome>();
      let n = 0;
      let handoffs = 0;
      let loginHandedOff = false;
      /** The user was just asked to sign in: where they end up may not be the application. */
      let afterSignIn = false;
      let passwordAsks = 0;
      let filledAny = false;
      /** The candidate's name, email, phone or resume has been on a form of this run (domain/application-like.ts). */
      /** What shows that this is an application, over every page so far. */
      let signs = NO_SIGNS;
      /** A resume pop-up was given the file: the fields that already held something before it (the rest is the site's guess). */
      let resumeGate: { held: ReadonlySet<string>; page: number | null } | null = null;
      let resumeGateUsed = false;
      /** The user had the page and something is filled now that was not when it was handed to them. */
      let userFilled = false;
      let handedOver = false;
      /** A Next whose click never landed: nothing after it is "done". */
      let nextFailed = false;
      let sawCaptcha = false;
      let unfinished = false;
      let cappedOut = true;
      /** The loop ended on the page to review (not on a step cap, a link elsewhere or a rejected page). */
      let atReview = false;
      // Workday: accounts the user told this run to use (by tenant), and sign-in presses so far.
      const approved = new Set<string>();
      let signIns = 0;
      // Tenants where this run filled the create form, and those already asked a second time to verify.
      const createdHere = new Set<string>();
      /** Tenants this run must not create an account for without asking. */
      const noAutoCreate = new Set<string>();
      const verifyAgain = new Set<string>();
      /** The site's "resend verification" was pressed: once per tenant in a run. */
      const resent = new Set<string>();
      // Getting back to the job after a sign-in: tenants signed in to, and the first page seen on each.
      const signedIn = new Set<string>();
      const entered = new Map<string, string>();
      let returns = 0;
      let accountHere = false;
      // Accounts on other sites (site/site-auth.ts), by exact host: the user's tap, and what this run already did there.
      const siteApproved = new Set<string>();
      const siteCreated = new Set<string>();
      const siteSignedIn = new Set<string>();
      const siteIdentified = new Set<string>();
      const siteVerifyAgain = new Set<string>();
      /** Hosts where the account is the user's after all: never offered or tried again in this run. */
      const siteGaveUp = new Set<string>();
      let siteSignIns = 0;
      const returnUrl = (tenantHost: string) => workdayReturnUrl(tenantHost, [jobUrl, entered.get(tenantHost)]);
      /** Opens the job again (same tenant, https). False when there is nowhere to go or the trips are used up. */
      const returnToJob = async (tenantHost: string): Promise<boolean> => {
        const url = returnUrl(tenantHost);
        if (!url || returns >= MAX_RETURN_ATTEMPTS) return false;
        returns += 1;
        // The way to the form leads over the same Apply buttons again.
        used.clear();
        log("workday.return", { attempt: returns });
        await open(url);
        return true;
      };
      const tenantHere = () => (ctx.workday ? workdayTenantHost(page.url()) : null);

      const step = (pageState: PageState, actions: number, clicked: ClickKind | "none", outcome: string) =>
        log("agent.step", { n, page_state: pageState, actions, clicked, outcome });
      const reachHandoff = () => {
        handoffs += 1;
        // Workday and account flows are long: an account, an address, the self-identify signature and questions can each need the user.
        if (handoffs > maxHandoffs + (workdayTenantHost(page.url()) || siteApproved.size > 0 ? 4 : 0)) throw new HandoffCapError("Generic filler could not reach an application form after repeated human handoffs");
      };
      // Once something is filled an "Apply" button may well be what sends it, however small the form looks.
      /** The page is the application's form (hasForm), not a posting with an upload tool on it. */
      const formOn = (s: PageScan) => hasForm(s) && !(!filledAny && landingUploads(s));
      const classify = (s: PageScan, c: PageControl) => {
        const history = profile.answers.history;
        return classifyClick(c, {
          hasForm: formOn(s) || filledAny || s.fields.some((f) => f.filled),
          // Workday says how many entry panels it shows, and the profile how many there are, model or no model.
          ...(s.entries ? { existing: s.entries, entries: { experience: history?.work.length ?? 0, education: history?.education.length ?? 0 } } : { entries }),
          // A section with no panel found is taken to have the usual one.
          // With no panel found, one is assumed only when the page shows a field such a panel would hold.
          ...(!s.entries && (s.panels || autofillOff)
            ? {
                ...(autofillOff && history ? { entries: { experience: history.work.length, education: history.education.length } } : {}),
                existing: {
                  experience: s.panels?.experience || added.experience + (s.fields.some((f) => /\b(company|employer|job title|position)\b/i.test(f.label)) ? 1 : 0),
                  education: s.panels?.education || added.education + (s.fields.some((f) => /\b(school|degree|university|institution)\b/i.test(f.label)) ? 1 : 0),
                },
              }
            : {}),
          added,
          workday: tenantHere() !== null,
          workdayAccount: accountHere,
          ...(returning ? { returning: { stepNames: [...deferred.values()].map((d) => d.heading).filter(Boolean) } } : {}),
        });
      };
      /** One line per Workday page: which step and how much is left. Counts only. */
      const logWorkdayPage = (s: PageScan, onPage: PageMemory, needsYou: number) => {
        if (!s.step || onPage.logged) return;
        onPage.logged = true;
        log("workday.page", { step: s.step, filled: s.fields.filter((f) => f.filled).length, needsYou });
      };
      const find = (s: PageScan, kind: ClickKind): PageControl | undefined => s.controls.find((c) => classify(s, c) === kind);
      /** Pages whose privacy notice was already agreed to. */
      const consented = new Set<string>();
      /** Pop-ups closed per page address: a site that keeps putting one back is left as it is. */
      const dismissed = new Map<string, number>();
      /** Closes a pop-up over the page by its own button. True when it was pressed: the page is then read again. */
      const dismissPopup = async (s: PageScan): Promise<boolean> => {
        const close = find(s, "dismiss");
        const at = bareUrl(page.url(), "origin");
        const done = dismissed.get(at) ?? 0;
        if (!close || done >= MAX_DISMISSALS) return false;
        dismissed.set(at, done + 1);
        try {
          await actor.dismissPopup(close.selector);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          log("generic.click_failed", { code: e.code, ...(e.causeCode ? { cause: e.causeCode } : {}) });
          return false;
        }
        await settle();
        step("landing", 0, "dismiss", "clicked");
        return true;
      };

      /** A cookie banner over a form is refused or closed (never accepted), once per page. */
      const bannersClosed = new Set<string>();
      /** A posting and the form drawn at the same address are two pages. */
      const bannerKey = (s: PageScan) => `${page.url()}|${s.fields.length > 0 ? "form" : "landing"}`;
      const closeCookie = async (s: PageScan): Promise<boolean> => {
        const control = find(s, "cookie_reject");
        if (!control || bannersClosed.has(bannerKey(s))) return false;
        bannersClosed.add(bannerKey(s));
        const pressed = await press(control, 3_000);
        if (pressed) step("form", 0, "cookie_reject", "clicked");
        return pressed;
      };

      /** A tab an allowed click opened that is not ours to follow: the user is asked, after the click. */
      let foreignTab: { kind: "sign_in" | "foreign"; tab: TabPage } | null = null;

      /** Switches to a tab the last click opened, when the application continues there. */
      const followTab = async (here: string): Promise<void> => {
        let opened = ctx.tabs?.opened() ?? [];
        // A popup can be announced after the click's page has already settled.
        if (opened.length === 0 && page.url() === here) {
          await sleep(pollMs);
          opened = ctx.tabs?.opened() ?? [];
        }
        for (const tab of opened) {
          // A popup starts blank and is sent on by its opener a moment later.
          for (let i = 0; i < Math.ceil(formWaitMs / pollMs) && /^(about:blank)?$/.test(tab.url()); i++) {
            signal.throwIfAborted();
            await sleep(pollMs);
          }
          if (/^(about:blank)?$/.test(tab.url())) continue;
          const decision = tabDecision(tab.url(), here, (url) => adapterFor(url) !== undefined);
          if (decision !== "follow") {
            foreignTab = { kind: decision, tab };
            log("agent.tab", { followed: false, reason: decision });
            continue;
          }
          ctx.tabs?.switchTo(tab);
          await settle();
          log("agent.tab", { followed: true });
          ctx.note?.("Opened the application in a new tab");
          return;
        }
      };

      /** When the site was last asked for something: an emailed code or link is newer than that. */
      let lastPressAt: number | undefined;
      /** A code did not go in: any further one is the user's. */
      let codeFailed: CodeOutcome | null = null;

      /** Clicks an allowed control and follows what it tried to open in a new tab. False when the click failed. */
      const press = async (c: PageControl, limitMs?: number): Promise<boolean> => {
        const here = page.url();
        // With tabs the popup really opens (keeping what the site puts in it); without, its address is followed here.
        if (ctx.tabs) ctx.tabs.opened();
        else await steadyRead(page, () => page.evaluate(captureWindowOpen, undefined));
        lastPressAt = Date.now();
        try {
          await actor.clickControl(c.selector, limitMs);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          // Which control, so a failure on a live site can be traced. A click that timed out reached nothing.
          log("generic.click_failed", { code: e.code, ...(e.causeCode ? { cause: e.causeCode } : {}), text: labelForLog(c.text), role: c.role });
          return false;
        }
        await settle();
        if (ctx.tabs) await followTab(here);
        else {
          const opened = await steadyRead(page, () => page.evaluate(readWindowOpen, undefined));
          if (typeof opened === "string" && opened !== "" && followable(opened, here)) await open(opened);
        }
        return true;
      };

      /**
       * Waits for the way on after a resume-first upload. A site that only listens once its own "From Device" is pressed
       * gets that one click (the native chooser cancelled) and the file again.
       */
      const resumeFirst = async (before: PageScan, file: FileUpload): Promise<void> => {
        const wayOn = async () => {
          let now = await scan(page, true);
          for (let i = 0; i < Math.ceil(formWaitMs / pollMs); i++) {
            if (find(now, "next") || now.fields.some((f) => f.kind !== "file")) return { now, found: true };
            signal.throwIfAborted();
            await sleep(pollMs);
            now = await scan(page, true);
          }
          return { now, found: false };
        };
        const first = await wayOn();
        if (first.found) return;
        const methods = first.now.controls.filter(
          (c) => classifyClick(c, { hasForm: true, entries: { education: 0, experience: 0 }, added, resumeMethod: true }) === "upload_method",
        );
        /** Nothing came of the file: the page's own "Type it in myself" is the other way on. */
        const typeIt = async () => {
          const choice = (await scan(page, true)).controls.find((c) => c.region === "main" && !c.disabled && TYPE_MYSELF_TEXT.test(c.text.trim()));
          if (choice && (await press(choice))) await wayOn();
        };
        const method = methods.find((c) => !TYPE_MYSELF_TEXT.test(c.text.trim()));
        const input = before.fields.find((f) => isResumeField(f, before.fields));
        if (!method || !input) return void (await typeIt());
        await steadyRead(page, () => page.evaluate(blockFileChooser, undefined));
        log("agent.upload_method", {});
        if (!(await press(method))) return;
        const again = (await scan(page, true)).fields.find((f) => f.kind === "file" && isResumeField(f, [f]));
        if (!again) return void (await typeIt());
        try {
          await actor.uploadFile(again.selector, file);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          return;
        }
        if (!(await wayOn()).found) await typeIt();
      };

      /** One model call about this page. Null when there is no model, the page's calls are spent, or the reply is unusable. */
      const askModel = async (s: PageScan, fields: readonly AskableField[], errors: readonly string[], rejected: ReadonlyArray<{ id: string; code: DraftProblem }> = []) => {
        if (!ai || memory.modelCalls >= maxModelCalls) return null;
        memory.modelCalls += 1;
        const first = buildAgentMessages(withPosting(ai.context, posting), buildSnapshot(fields, rejected.length > 0 ? [] : s.controls, errors), true);
        const messages = rejected.length > 0 ? withCorrection(first, rejected) : first;
        const res = await ai.ask("WRITE", messages, AGENT_MAX_TOKENS, signal);
        const reply = res.ok ? parseAgentReply(res.text) : null;
        if (!reply) log("ai.call_failed", { code: res.ok ? "INVALID_REPLY" : res.code, provider: res.provider ?? "none" });
        return reply ? { ...reply, provider: res.provider } : null;
      };

      const walled = (s: PageScan): boolean => s.password || s.emailSignIn === true;
      const wallGone = async (p: PageLike) => !walled(await scan(p, false));
      /** The ordinary sign-in handoff: the user signs in themselves. */
      const ownSignIn = (detail: string, reason: "LOGIN_REQUIRED" | "CAPTCHA" = "LOGIN_REQUIRED"): StepResult => {
        reachHandoff();
        loginHandedOff = true;
        step("login_required", 0, "none", "handoff");
        return human(reason, detail, wallGone);
      };
      /** The account card. `choice.value` is what the user tapped; it stays null if they just resumed. */
      const askAccount = (tenantHost: string, detail: string, isResolved: (p: PageLike) => Promise<boolean>, mail?: Extract<StepResult, { kind: "NEEDS_HUMAN" }>["mail"]) => {
        reachHandoff();
        step("login_required", 0, "none", "handoff");
        const choice: { value: WorkdayChoice | null } = { value: null };
        const handoff: StepResult = {
          kind: "NEEDS_HUMAN", reason: "WORKDAY_ACCOUNT", detail, isResolved,
          workday: { tenantHost, choose: (c) => { choice.value = c; } },
          ...(mail ? { mail } : {}),
        };
        return { handoff, choice };
      };
      const typeCode = (code: string) =>
        enterCode({ page, code, actor, scan: () => scan(page, true), settle, sleep, signal, waitMs: Math.min(formWaitMs, 5000), pollMs });
      /** A link or code from the verification inbox. False when it did not go through. */
      const applySecret = async (secret: MailSecret): Promise<boolean> => {
        const used =
          secret.kind === "LINK"
            ? await openVerificationLink({ page, tabs: ctx.tabs, url: secret.value, signal, loadMs: settleIdleMs })
            : (await typeCode(secret.value)) === "ACCEPTED";
        const ok = used === true;
        log("mail.use", { outcome: ok ? "OK" : used === "EXPIRED" ? "EXPIRED" : "FAILED", kind: secret.kind });
        if (ok) ctx.note?.(MAIL_WORDS.confirmed);
        else if (secret.kind === "CODE") codeFailed = "REJECTED";
        return ok;
      };

      /** The account was made (or is the user's to finish): wait for them to verify it, then walk back to the wall. */
      async function* verification(tenantHost: string, detail: string): AsyncGenerator<StepResult> {
        // Never resolves by itself: only the user knows the email is verified (or the verification inbox finds it).
        const found: { secret?: MailSecret; nothing?: boolean } = {};
        const ask = (since?: number) => {
          const mail =
            ctx.mailbox && detail === WORKDAY_MESSAGES.verify && workdayTenantHost(page.url()) === tenantHost
              ? {
                  want: "LINK_OR_CODE" as const, pageUrl: page.url(), requestedAt: lastPressAt,
                  give: (secret: MailSecret) => { found.secret = secret; },
                  ...(since === undefined ? {} : { since, nothing: () => { found.nothing = true; } }),
                }
              : undefined;
          return askAccount(tenantHost, detail, async () => false, mail).handoff;
        };
        // An account from an earlier run: its email may be days old, so the inbox looks back to when it was made.
        const account = ctx.mailbox && detail === WORKDAY_MESSAGES.verify && !createdHere.has(tenantHost) ? await ctx.workday?.find(tenantHost) : null;
        const since = account?.status === "PENDING_VERIFICATION" ? account.createdAt?.getTime() : undefined;
        yield ask(since);
        if (since !== undefined) {
          let sendAgain = found.nothing === true;
          const wallAt = page.url();
          if (found.secret) {
            sendAgain = !(await applySecret(found.secret));
            delete found.secret;
            if (!sendAgain) handoffs -= 1;
          }
          if (sendAgain) {
            // Without tabs the link took the run's page with it: back to where the control is.
            if (page.url() !== wallAt) await open(wallAt);
            // Nothing there, or no longer good: the site's own resend, once, then the ordinary wait.
            if (!resent.has(tenantHost) && (await resendWorkdayVerification({ page, tenantHost, signal, sleep, settle }))) {
              resent.add(tenantHost);
              lastPressAt = Date.now();
              log("workday.resend", {});
            }
            handoffs -= 1;
            yield ask();
          }
        }
        if (found.secret) {
          // It did not go through: the user's after all, asked as it always was.
          if (!(await applySecret(found.secret))) yield askAccount(tenantHost, detail, async () => false).handoff;
          handoffs -= 1;
        }
        // Resumed with the create form still there: there is no account to sign in to yet.
        const finish = isWorkdayFinishDetail(detail) ? detail : WORKDAY_MESSAGES.finishTerms(ctx.workday?.company);
        for (let asks = 0; await isCreateAccountFormShowing(page); asks++) {
          if (asks >= MAX_FINISH_REASKS) {
            yield ownSignIn(WORKDAY_MESSAGES.unrecognised);
            return;
          }
          const again = askAccount(tenantHost, finish, async () => false);
          // Asking again is not progress through the form: it does not use up the handoff budget.
          handoffs -= 1;
          yield again.handoff;
        }
        approved.add(tenantHost);
        const url = returnUrl(tenantHost);
        if (url && !walled(await scan(page, false))) {
          used.clear();
          await open(url);
        }
      }

      /** A sign-in or create-account wall on a Workday tenant. Only workday-auth.ts types or clicks here. */
      async function* workdayWall(tenantHost: string): AsyncGenerator<StepResult> {
        const vault = ctx.workday;
        if (!vault) return;
        const wall: WorkdayPage = { page, tenantHost, signal, sleep, settle };
        const account = await vault.find(tenantHost);
        // Answered already, on the card of the prepared application (lib/workday-pending-choice.ts).
        const pending = (await vault.takeChoice?.(tenantHost)) ?? null;
        if (pending === "USE_SAVED_ACCOUNT" && account) approved.add(tenantHost);
        const mayUse = account !== null && (account.status === "ACTIVE" || approved.has(tenantHost));
        if (mayUse && signIns < MAX_SIGN_IN_ATTEMPTS) {
          const credentials = await vault.credentials(tenantHost);
          let result = credentials ? await signInToWorkday(wall, credentials) : "UNAVAILABLE";
          if (result === "FAILED") {
            // A slow sign-in can look like a failed one: believe what the page shows now.
            await settle();
            if (await isSignedInToWorkday(page)) result = "OK";
          }
          log("workday.sign_in", { outcome: result });
          if (result === "OK" || result === "FAILED" || result === "UNVERIFIED") signIns += 1;
          if (result === "OK") {
            await vault.setStatus(tenantHost, "ACTIVE");
            signedIn.add(tenantHost);
            // Workday may land anywhere (usually Candidate Home): always go back to the job.
            if (!(await returnToJob(tenantHost))) used.clear();
            return;
          }
          approved.delete(tenantHost);
          // Our own new account, not verified yet, looks like a wrong password: ask once more before giving up on it.
          // With the inbox on, the same goes for an account from an earlier run: its verification may still be there.
          if (result === "FAILED" && (createdHere.has(tenantHost) || ctx.mailbox === true) && account.status === "PENDING_VERIFICATION" && !verifyAgain.has(tenantHost)) {
            verifyAgain.add(tenantHost);
            yield* verification(tenantHost, WORKDAY_MESSAGES.verify);
            return;
          }
          if (result === "UNVERIFIED") {
            await vault.setStatus(tenantHost, "PENDING_VERIFICATION");
            yield* verification(tenantHost, WORKDAY_MESSAGES.verify);
            return;
          }
          if (result === "FAILED") await vault.setStatus(tenantHost, "NEEDS_USER");
          if (result === "CAPTCHA") yield ownSignIn(WORKDAY_MESSAGES.captcha, "CAPTCHA");
          else yield ownSignIn(result === "FAILED" ? WORKDAY_MESSAGES.signInFailed : WORKDAY_MESSAGES.unrecognised);
          return;
        }
        if (account?.status === "ACTIVE" || signIns >= MAX_SIGN_IN_ATTEMPTS) {
          yield ownSignIn(WORKDAY_MESSAGES.unrecognised);
          return;
        }
        if (pending === "OWN_SIGN_IN") noAutoCreate.add(tenantHost);
        // The user's own switch stands in for the tap: only where no account is saved, and once per tenant in a run.
        const auto = !account && !noAutoCreate.has(tenantHost) && ((await vault.autoCreate?.()) ?? false);
        if (!auto && (pending !== "CREATE_ACCOUNT" || account)) {
          const ask = askAccount(tenantHost, account ? WORKDAY_MESSAGES.saved : WORKDAY_MESSAGES.approve, wallGone);
          yield ask.handoff;
          if (ask.choice.value === "USE_SAVED_ACCOUNT") approved.add(tenantHost);
          if (ask.choice.value !== "CREATE_ACCOUNT" || account) return;
        }

        noAutoCreate.add(tenantHost);
        lastPressAt = Date.now();
        const result = await createWorkdayAccountOnPage(wall, () => vault.create(tenantHost), profile.answers);
        log("workday.create", { outcome: result });
        if (result === "UNAVAILABLE") {
          yield ownSignIn(WORKDAY_MESSAGES.unrecognised);
        } else if (result === "EXISTS" || result === "REJECTED") {
          await vault.setStatus(tenantHost, "NEEDS_USER");
          yield ownSignIn(result === "EXISTS" ? WORKDAY_MESSAGES.exists : WORKDAY_MESSAGES.rejected);
        } else {
          createdHere.add(tenantHost);
          const detail =
            result === "TERMS" ? WORKDAY_MESSAGES.finishTerms(vault.company)
            : result === "CAPTCHA" ? WORKDAY_MESSAGES.finishCaptcha(vault.company)
            : WORKDAY_MESSAGES.verify;
          yield* verification(tenantHost, detail);
        }
      }

      type SiteSystem = NonNullable<ReturnType<typeof accountSystem>>["system"];
      /** The email step and the password boxes are gone. */
      const siteWallGone = async (p: PageLike) => (await lookAtSiteWall(p))?.mode === "NONE";
      /** The account card of another site. `choice.value` is what the user tapped. */
      const askSite = (host: string, system: SiteSystem, detail: string, isResolved: (p: PageLike) => Promise<boolean>, mail?: Extract<StepResult, { kind: "NEEDS_HUMAN" }>["mail"]) => {
        reachHandoff();
        loginHandedOff = true;
        step("login_required", 0, "none", "handoff");
        const choice: { value: WorkdayChoice | null } = { value: null };
        const handoff: StepResult = {
          kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", detail, isResolved,
          account: { host, system, choose: (c) => { choice.value = c; } },
          ...(mail ? { mail } : {}),
        };
        return { handoff, choice };
      };
      /** The account is the user's from here: an ordinary handoff, with no card. */
      const siteYours = (host: string, detail: string, reason: "LOGIN_REQUIRED" | "CAPTCHA" = "LOGIN_REQUIRED"): StepResult => {
        siteGaveUp.add(host);
        reachHandoff();
        loginHandedOff = true;
        step("login_required", 0, "none", "handoff");
        return human(reason, detail, siteWallGone);
      };
      /** The job again, after an account step left the run elsewhere. Same cap as Workday's way back. */
      const siteBackToJob = async (): Promise<void> => {
        used.clear();
        if (returns >= MAX_RETURN_ATTEMPTS) return;
        returns += 1;
        log("account.return", { attempt: returns });
        await open(jobUrl);
      };

      /** The account was made (or is the user's to finish): wait for the email to be verified. */
      async function* siteVerification(host: string, system: SiteSystem, detail: string): AsyncGenerator<StepResult> {
        const found: { secret?: MailSecret } = {};
        const mail =
          ctx.mailbox && detail === SITE_ACCOUNT_MESSAGES.verify
            ? { want: "LINK_OR_CODE" as const, pageUrl: page.url(), requestedAt: lastPressAt, give: (secret: MailSecret) => { found.secret = secret; } }
            : undefined;
        yield askSite(host, system, detail, async () => false, mail).handoff;
        if (found.secret) {
          if (!(await applySecret(found.secret))) yield askSite(host, system, detail, async () => false).handoff;
          handoffs -= 1;
        }
        const finish = detail.startsWith("Almost done: ") ? detail : SITE_ACCOUNT_MESSAGES.finishTerms;
        for (let asks = 0; await siteCreateFormShowing(page); asks++) {
          if (asks >= MAX_FINISH_REASKS) {
            yield siteYours(host, SITE_ACCOUNT_MESSAGES.unrecognised);
            return;
          }
          const again = askSite(host, system, finish, async () => false);
          handoffs -= 1;
          yield again.handoff;
        }
        siteApproved.add(host);
        if ((await lookAtSiteWall(page))?.mode === "NONE") await siteBackToJob();
      }

      /** An account wall on a supported site. Only site/site-auth.ts types or clicks here. */
      async function* siteWall(plan: { system: SiteSystem; host: string }, kind: SiteWallKind): AsyncGenerator<StepResult> {
        const accounts = ctx.accounts;
        if (!accounts) return;
        const { host, system } = plan;
        const wall: SitePage = { page, host, signal, sleep, settle };
        const account = system === "oracle" ? null : await accounts.find(host);
        // Answered already, on the card of the prepared application.
        const pending = (await accounts.takeChoice?.(host)) ?? null;
        if (pending === "CREATE_ACCOUNT" || (pending === "USE_SAVED_ACCOUNT" && account)) siteApproved.add(host);
        const want: WorkdayChoice = account ? "USE_SAVED_ACCOUNT" : "CREATE_ACCOUNT";
        const allowed = () => siteApproved.has(host) || account?.status === "ACTIVE";

        if (!allowed()) {
          const words = account ? SITE_ACCOUNT_MESSAGES.saved : kind === "IDENTIFY" ? SITE_ACCOUNT_MESSAGES.identify : SITE_ACCOUNT_MESSAGES.approve;
          const ask = askSite(host, system, words, siteWallGone);
          yield ask.handoff;
          if (ask.choice.value !== want) {
            siteGaveUp.add(host);
            return;
          }
          siteApproved.add(host);
          // The page may not be the one the card was shown on.
          const now = await lookAtSiteWall(page);
          const next = now ? wallOffered(now, system, account !== null) : null;
          if (!next) return;
          kind = next;
        }

        if (kind === "IDENTIFY") {
          if (siteIdentified.has(host)) {
            yield siteYours(host, SITE_ACCOUNT_MESSAGES.unrecognised);
            return;
          }
          siteIdentified.add(host);
          const email = (account ? (await accounts.credentials(host))?.email : undefined) ?? accounts.email;
          lastPressAt = Date.now();
          const result = await identifyOnSite(wall, email, profile.answers);
          log("account.identify", { system, outcome: result });
          if (result === "OK") {
            used.clear();
            return;
          }
          // The user finishes this step; what follows on this host is still approved.
          reachHandoff();
          loginHandedOff = true;
          step("login_required", 0, "none", "handoff");
          yield human(
            result === "CAPTCHA" ? "CAPTCHA" : "LOGIN_REQUIRED",
            result === "TERMS" ? SITE_ACCOUNT_MESSAGES.identifyTerms : result === "CAPTCHA" ? SITE_ACCOUNT_MESSAGES.identifyCaptcha : SITE_ACCOUNT_MESSAGES.unrecognised,
            siteWallGone,
          );
          return;
        }

        if (account) {
          if (siteSignIns >= MAX_SIGN_IN_ATTEMPTS) {
            yield siteYours(host, SITE_ACCOUNT_MESSAGES.unrecognised);
            return;
          }
          const credentials = await accounts.credentials(host);
          const result = credentials ? await signInToSite(wall, credentials) : "UNAVAILABLE";
          log("account.sign_in", { system, outcome: result });
          if (result === "OK" || result === "FAILED" || result === "UNVERIFIED") siteSignIns += 1;
          if (result === "OK") {
            await accounts.setStatus(host, "ACTIVE");
            siteSignedIn.add(host);
            // Sites often land on a candidate home page: back to the job unless the form is already here.
            const now = await scan(page, true);
            if (hasForm(now) || now.controls.some((c) => c.region === "main" && classify(now, c) !== null)) used.clear();
            else await siteBackToJob();
            return;
          }
          if (result === "LEFT") {
            used.clear();
            return;
          }
          siteApproved.delete(host);
          // Our own new account, not verified yet, looks like a wrong password: ask once more before giving up on it.
          const unverified = result === "FAILED" && siteCreated.has(host) && !siteVerifyAgain.has(host);
          if (result === "UNVERIFIED" || unverified) {
            siteVerifyAgain.add(host);
            await accounts.setStatus(host, "PENDING_VERIFICATION");
            yield* siteVerification(host, system, SITE_ACCOUNT_MESSAGES.verify);
            return;
          }
          if (result === "FAILED") await accounts.setStatus(host, "NEEDS_USER");
          if (result === "CAPTCHA") yield siteYours(host, SITE_ACCOUNT_MESSAGES.captcha, "CAPTCHA");
          else yield siteYours(host, result === "FAILED" ? SITE_ACCOUNT_MESSAGES.signInFailed : SITE_ACCOUNT_MESSAGES.unrecognised);
          return;
        }

        lastPressAt = Date.now();
        const result = await createSiteAccountOnPage(wall, (maxLength) => accounts.create(host, system, maxLength), profile.answers);
        log("account.create", { system, outcome: result });
        if (result === "UNAVAILABLE") {
          yield siteYours(host, SITE_ACCOUNT_MESSAGES.unrecognised);
        } else if (result === "EXISTS" || result === "REJECTED") {
          await accounts.setStatus(host, "NEEDS_USER");
          yield siteYours(host, result === "EXISTS" ? SITE_ACCOUNT_MESSAGES.exists : SITE_ACCOUNT_MESSAGES.rejected);
        } else {
          siteCreated.add(host);
          if (result === "CREATED") {
            // Some sites carry straight on: an emailed code is the code branch's, a form is filled with no wait.
            const now = await scan(page, true);
            if (asksForCode(now)) return;
            if (hasForm(now) && (await lookAtSiteWall(page))?.verify === false) {
              await accounts.setStatus(host, "ACTIVE");
              siteSignedIn.add(host);
              used.clear();
              return;
            }
          }
          yield* siteVerification(
            host, system,
            result === "TERMS" ? SITE_ACCOUNT_MESSAGES.finishTerms : result === "CAPTCHA" ? SITE_ACCOUNT_MESSAGES.finishCaptcha : SITE_ACCOUNT_MESSAGES.verify,
          );
        }
      }

      signal.throwIfAborted();
      await open(jobUrl);
      await capture();

      const proofRead = async (p: PageLike): Promise<ProofRead[]> => {
        const sc = await scan(p, false);
        const moot = (f: GenericField) => mootFollowUp(f.label, profile.answers) || dayMayBeBlank(f) || (f.kind === "file" && isParserUpload(f) && !isResumeField(f, sc.fields));
        const read = await valuedRead(p, sc.fields);
        return read.map((v, i) => {
          const f = sc.fields[i];
          return f ? { ...v, required: v.required && !moot(f), invalid: f.invalid === true || Boolean(f.error) } : v;
        });
      };
      const source: ProofSource = {
        read: proofRead,
        answers: () => [...(pageAnswers.get(memory.number)?.values() ?? [])],
        earlier: () => ({
          pages: [...committed].filter(([number]) => number !== memory.number).map(([, c]) => c.proof),
          missing: [...formPages].some((number) => number !== memory.number && !committed.has(number)),
        }),
        page: () => memory.number || 1,
        identity: () => isApplication(signs),
      };
      const proofDeps = { signal, log, sleep, edits: ctx.userEdits };

      walk: for (;;) {
      while (n < maxSteps) {
        n += 1;
        signal.throwIfAborted();
        const here = page.url();
        const direct = adapterFor(here);
        if (direct) {
          logDispatch(here);
          yield* direct.run({ ...ctx, jobUrl: here });
          return;
        }
        const site = accountSite(here);
        // iCIMS with accounts on: the wall is handled further down, and anything else with fields still waits there.
        const icimsOurs = site === "iCIMS" && ctx.accounts !== undefined && accountSystem(here) !== null;
        // LinkedIn and Indeed forbid automation: nothing is ever filled or clicked there.
        // A Workday tenant with a vault is not handed over on arrival: the wall itself is, further down.
        if (site && !tenantHere() && !icimsOurs && (isForbidden(here) || !used.has(`account:${site}`))) {
          used.add(`account:${site}`);
          reachHandoff();
          loginHandedOff = true;
          log("generic.account_site", { site });
          step("login_required", 0, "none", "handoff");
          // Never resolves by itself: the human says when the page is ready.
          yield human("LOGIN_REQUIRED", `${site} needs your own account. ${MSG.login}`, async () => false);
          continue;
        }

        let s = await scan(page, true);
        // The posting's own data naming only other countries: "the country of the job" is not the United States.
        const noteCountries = (x: PageScan) => {
          if (x.jobCountries?.length && x.jobCountries.every((c) => !/^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(c.trim()))) profile.answers.jobOutsideUS = true;
        };
        noteCountries(s);
        signs = addSigns(signs, s.fields);
        const embeds = (x: PageScan) => x.iframes.some((src) => adapterFor(src) !== undefined || sameOrigin(src, here));
        const ready = (x: PageScan) => !x.busy && (hasForm(x) || embeds(x) || walled(x) || x.controls.some((c) => classify(x, c) !== null && c.region !== "cookie") || x.controls.some(isSubmitControl));
        for (let i = 0; i < Math.ceil(formWaitMs / pollMs) && !ready(s); i++) {
          signal.throwIfAborted();
          await sleep(pollMs);
          s = await scan(page, true);
        }
        if (await dismissPopup(s)) continue;
        const gate = privacyGate(s.controls);
        if (gate) {
          const at = bareUrl(page.url(), "origin");
          if (gate.plain && profile.answers.autoPrivacyGate === true && !consented.has(at)) {
            consented.add(at);
            let pressed = true;
            try {
              await actor.consentToPrivacy(gate.control.selector);
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
              pressed = false;
            }
            log("agent.privacy_gate", { code: "PRIVACY_NOTICE", outcome: pressed ? "PRESSED" : "FAILED" });
            if (pressed) {
              ctx.note?.("Agreed to the site's privacy notice, as you allowed");
              await settle();
              continue;
            }
          }
          reachHandoff();
          log("agent.privacy_gate", { code: "PRIVACY_NOTICE", outcome: "HANDOFF" });
          step("landing", 0, "none", "handoff");
          yield { ...human("UNKNOWN_FIELD", PRIVACY_GATE_MESSAGE, async (p) => privacyGate((await scan(p, true)).controls) === null), code: "PRIVACY_NOTICE" };
          continue;
        }
        // A pop-up that asks for the resume and nothing else: its own input takes the file, once.
        if (s.dialog && profile.resume && isResumeGate(s.dialog) && s.dialog.upload) {
          if (!resumeGateUsed) {
            resumeGateUsed = true;
            const held = new Set(s.fields.filter((f) => f.filled && f.kind !== "file").map((f) => normalizeLabel(f.label)));
            let closed = false;
            try {
              await actor.uploadFile(s.dialog.upload, profile.resume);
              for (let i = 0; i < Math.ceil(formWaitMs / pollMs) && !closed; i++) {
                signal.throwIfAborted();
                await sleep(pollMs);
                closed = !isResumeGate((await scan(page, false)).dialog);
              }
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
              log("generic.click_failed", { code: e.code, ...(e.causeCode ? { cause: e.causeCode } : {}) });
            }
            log("agent.resume_gate", { outcome: closed ? "CLOSED" : "OPEN" });
            if (closed) {
              filledAny = true;
              signs = { ...signs, named: true };
              resumeGate = { held, page: null };
              report?.(reportEntry({ label: "Resume", kind: "file", required: false, outcome: "FILLED", source: "profile", value: profile.resume.name }));
              // The site reads the file and writes its guesses into the form.
              await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
              await sleep(parsePauseMs);
              continue;
            }
          }
          reachHandoff();
          step("landing", 0, "none", "handoff");
          yield human("UNKNOWN_FIELD", RESUME_GATE_STUCK, async (p) => !isResumeGate((await scan(p, false)).dialog));
          continue;
        }
        // A dialog over the form: nothing under it is filled, and nothing in it is pressed.
        // Code boxes on a page that says a code was emailed: a code page, inbox or not.
        const boxed = await emailedCodeAsked(page, s);
        if (s.dialog && coversTheForm(s.dialog) && !asksForCode(s) && !boxed && !s.password && !offersToSendCode(s.dialog) && !s.controls.some((c) => c.overlay && classify(s, c) !== null)) {
          reachHandoff();
          const agree = asksToAgree(s.dialog);
          step("landing", 0, "none", "handoff");
          log("agent.covered", { agreement: agree });
          const asked = human("UNKNOWN_FIELD", agree ? noticeGateMessage(s.dialog.heading) : dialogMessage(s.dialog.heading), async (p) => !coversTheForm((await scan(p, false)).dialog));
          yield agree ? { ...asked, code: "PRIVACY_NOTICE" as const } : asked;
          nextFailed = false;
          continue;
        }
        sawCaptcha ||= s.captcha;
        if (handedOver && s.fields.some((f) => f.filled)) userFilled = true;
        // Pressing "Send" would message the user's phone or inbox: theirs. A code box that shows afterwards is read as usual.
        if (offersToSendCode(s.dialog) && !asksForCode(s) && !boxed) {
          reachHandoff();
          step("login_required", 0, "none", "handoff");
          yield human("LOGIN_REQUIRED", SEND_CODE_MESSAGE, async (p) => !offersToSendCode((await scan(p, false)).dialog));
          nextFailed = false;
          continue;
        }
        // A dialog that came up over the page after a Next, with nothing in it the loop may press: the user reads it.
        if (presses.size > 0 && s.dialog && blocksThePage(s.dialog) && !asksForCode(s) && !boxed && !s.password && !s.controls.some((c) => c.overlay && classify(s, c) !== null)) {
          reachHandoff();
          step("error", 0, "none", "handoff");
          yield human("UNKNOWN_FIELD", dialogMessage(s.dialog.heading), async (p) => !blocksThePage((await scan(p, false)).dialog));
          nextFailed = false;
          continue;
        }
        const workdayHost = workdayTenantHost(here);
        if (workdayHost && !entered.has(workdayHost) && !isWorkdayHomePath(here)) entered.set(workdayHost, here);
        // Many pages load an invisible CAPTCHA: it is a wall only when the page offers nothing else.
        if (s.captcha && s.fields.length === 0 && !embeds(s) && !s.controls.some((c) => c.region === "main" && classify(s, c) !== null)) {
          reachHandoff();
          step("captcha", 0, "none", "handoff");
          yield human("CAPTCHA", "Solve the CAPTCHA, then press I'm done, resume.", async (p) => {
            const now = await scan(p, false);
            return !now.captcha || now.fields.length > 0;
          });
          continue;
        }
        if (asksForCode(s) || boxed) {
          reachHandoff();
          loginHandedOff = true;
          step("login_required", 0, "none", "handoff");
          const found: { secret?: MailSecret } = {};
          // Never on Greenhouse, whose emailed code is its check that a person is applying.
          const refusal = isGreenhouseHost(here) ? "greenhouse" : codePageRefusal(await visibleText(page));
          const look = refusal === null && ctx.mailbox === true && codeFailed === null && codeEntry(s) !== null;
          // Why the inbox is not asked, so a code wall with no lookup can be told apart afterwards. No values.
          const why =
            refusal !== null ? (refusal === "greenhouse" ? refusal : `not_emailed_${refusal}`)
            : ctx.mailbox !== true ? "no_inbox"
            : codeFailed !== null ? "already_tried"
            : "page_asks_more";
          if (!look) log("mail.skip", { why });
          const words =
            codeFailed === "REJECTED" ? MAIL_WORDS.rejected
            : refusal === "phone" ? MAIL_WORDS.byPhone
            : refusal === "human_check" ? MAIL_WORDS.humanCheck
            : refusal !== null ? MSG.code
            : why === "no_inbox" ? MAIL_WORDS.noInbox
            : why === "page_asks_more" && !look ? MAIL_WORDS.asksMore
            : MSG.code;
          yield {
            ...human("LOGIN_REQUIRED", words, async (p) => {
              const now = await scan(p, false);
              return !asksForCode(now) && !(boxed && (codeBoxes(now) !== null || now.fields.some(isCodeField)));
            }),
            ...(look ? { mail: { want: "CODE" as const, pageUrl: here, requestedAt: lastPressAt, give: (secret: MailSecret) => { found.secret = secret; } } } : {}),
          };
          if (found.secret?.kind === "CODE") {
            handoffs -= 1;
            lastPressAt = Date.now();
            const outcome = await typeCode(found.secret.value);
            log("mail.use", { outcome, kind: "CODE" });
            if (outcome === "ACCEPTED") ctx.note?.(MAIL_WORDS.confirmed);
            else codeFailed = outcome;
            if (outcome === "PRESS_IT") {
              reachHandoff();
              yield human("LOGIN_REQUIRED", MAIL_WORDS.pressIt, async (p) => {
                const now = await scan(p, false);
                return codeBoxes(now) === null && !now.fields.some(isCodeField);
              });
            }
          }
          continue;
        }
        if (foreignTab) {
          const { kind, tab } = foreignTab as { kind: "sign_in" | "foreign"; tab: TabPage };
          foreignTab = null;
          reachHandoff();
          step(kind === "sign_in" ? "login_required" : "landing", 0, "none", kind === "sign_in" ? "handoff" : "external_link");
          yield human(kind === "sign_in" ? "LOGIN_REQUIRED" : "UNKNOWN_FIELD", kind === "sign_in" ? MSG.login : MSG.external, async (p) =>
            // The sign-in window closing, or the form showing here, ends the wait.
            (kind === "sign_in" && tab.isClosed()) || hasForm(await scan(p, false)),
          );
          continue;
        }
        // Back to the first page with something left, by the site's own Back or step links only.
        if (returning) {
          const first = deferred.size > 0 ? deferred.get(Math.min(...deferred.keys())) : undefined;
          const there = !first || s.fields.some((f) => first.labels.includes(labelForLog(f.label)));
          const back = there ? undefined : find(s, "back");
          if (back && (!back.href || sameOrigin(back.href, here))) {
            const before = { url: here, keys: new Set(s.fields.map(keyOf)) };
            const pressed = back.href ? (await open(back.href), true) : await press(back);
            step("form", 0, "back", pressed ? "clicked" : "click_failed");
            if (pressed && movedOn(before, await scan(page, false), page.url())) continue;
          }
          returning = false;
          used.clear();
          memory = newPage(memory.id);
          continue;
        }
        const tenant = tenantHere();
        accountHere = tenant !== null && (await ctx.workday?.find(tenant)) != null;
        // An account wall on a supported site: the card, or the saved account. Everything else is as before.
        const plan = ctx.accounts && !tenant ? accountSystem(page.url()) : null;
        if (plan && !siteGaveUp.has(plan.host)) {
          const emailStep = plan.system !== "generic" && !s.password && s.fields.filter((f) => f.kind !== "checkbox").length === 1;
          const passwordWall = s.password && !(loginHandedOff && hasForm(s) && !siteCreated.has(plan.host)) && !(s.newPassword === true && filledAny);
          const look = emailStep || passwordWall ? await lookAtSiteWall(page) : null;
          const saved = look && plan.system !== "oracle" ? (await ctx.accounts?.find(plan.host)) != null : false;
          const kind = look ? wallOffered(look, plan.system, saved) : null;
          if (kind) {
            const banner = find(s, "cookie_reject");
            if (banner && !used.has(`cookie:${here}`)) {
              used.add(`cookie:${here}`);
              await press(banner);
              continue;
            }
            yield* siteWall(plan, kind);
            continue;
          }
        }
        // An email step the card was declined on is never typed into: nothing is made without the tap.
        if (plan && siteGaveUp.has(plan.host) && plan.system !== "generic" && !s.password && s.fields.filter((f) => f.kind !== "checkbox").length === 1 && (await lookAtSiteWall(page))?.mode === "IDENTIFY") {
          reachHandoff();
          loginHandedOff = true;
          step("login_required", 0, "none", "handoff");
          yield human("LOGIN_REQUIRED", accountMessage(page.url()), siteWallGone);
          continue;
        }
        if (icimsOurs && s.fields.length > 0 && !used.has(`account:${site}`) && !(plan && (siteSignedIn.has(plan.host) || siteApproved.has(plan.host)))) {
          used.add(`account:${site}`);
          reachHandoff();
          loginHandedOff = true;
          log("generic.account_site", { site });
          step("login_required", 0, "none", "handoff");
          yield human("LOGIN_REQUIRED", `${site} needs your own account. ${MSG.login}`, async () => false);
          continue;
        }
        // Nothing is typed, ticked or pressed on a sign-in page: not the account name, not Continue.
        if (!tenant && (identifierSignIn(s, page.url()) || isSignInHost(page.url()))) {
          reachHandoff();
          loginHandedOff = true;
          afterSignIn = true;
          step("login_required", 0, "none", "handoff");
          yield human("LOGIN_REQUIRED", excludedAccountWords(page.url()) ?? signInMessage(page.url()), async (p) => {
            const now = await scan(p, false);
            // Past the account name to an emailed code: the inbox can be asked for it (the code page's own handoff).
            if (ctx.mailbox && codeFailed === null && !isGreenhouseHost(p.url()) && codeEntry(now) !== null && (await emailedCodeAsked(p, now))) return true;
            // A blank page between redirects, the password screen and a second factor are all still the sign-in.
            return (now.fields.length > 0 || now.controls.length > 0) && !now.password && !asksForCode(now) && !isSignInHost(p.url()) && !identifierSignIn(now, p.url());
          });
          continue;
        }
        if (afterSignIn) {
          afterSignIn = false;
          // Signed in, but left somewhere else: the job is opened again, within the same cap as Workday's way back.
          if (!filledAny && s.fields.length === 0 && !walled(s) && !s.reviewPage && !embeds(s) && page.url() !== jobUrl && returns < MAX_RETURN_ATTEMPTS) {
            returns += 1;
            used.clear();
            log("agent.return", { attempt: returns });
            await open(jobUrl);
            continue;
          }
        }
        if (walled(s) && tenant) {
          const banner = find(s, "cookie_reject");
          if (banner && !used.has(`cookie:${here}`)) {
            used.add(`cookie:${here}`);
            await press(banner);
            continue;
          }
          yield* workdayWall(tenant);
          continue;
        }
        // After one sign-in handoff, a form that merely asks for a new password is still filled (never the password).
        if (s.password && !(loginHandedOff && hasForm(s))) {
          reachHandoff();
          loginHandedOff = true;
          step("login_required", 0, "none", "handoff");
          // Choosing a password at the end of a filled application is not a failed sign-in.
          const choosing = s.newPassword === true && filledAny;
          yield human("LOGIN_REQUIRED", choosing ? MSG.setPassword : accountMessage(page.url()), async (p) => !(await scan(p, false)).password);
          if (choosing && (await confirmationShown(page))) {
            slot.done();
            yield { kind: "SUBMITTED" };
            return;
          }
          continue;
        }
        const atsFrame = s.iframes.find((src) => adapterFor(src) !== undefined);
        const frameAdapter = atsFrame ? adapterFor(atsFrame) : undefined;
        if (atsFrame && frameAdapter) {
          logDispatch(atsFrame);
          yield* frameAdapter.run({ ...ctx, jobUrl: atsFrame });
          return;
        }

        const reject = find(s, "cookie_reject");
        if (reject && !bannersClosed.has(bannerKey(s))) {
          bannersClosed.add(bannerKey(s));
          await press(reject);
          step("landing", 0, "cookie_reject", "clicked");
          continue;
        }

        // Signed in, but on Candidate Home or another page that is not the job: go back to it.
        if (workdayHost && !s.password) {
          const url = returnUrl(workdayHost);
          const astray =
            isWorkdayHomePath(here) ||
            (url !== null && isWorkdayJobPath(url) && !isWorkdayJobPath(here) && !hasForm(s) && (signedIn.has(workdayHost) || (await isSignedInToWorkday(page))));
          if (astray) {
            signedIn.add(workdayHost);
            if (await returnToJob(workdayHost)) continue;
            reachHandoff();
            step("landing", 0, "none", "handoff");
            yield human("UNKNOWN_FIELD", WORKDAY_MESSAGES.returnFailed, async (p) => {
              const now = await scan(p, false);
              return now.password || (hasForm(now) && !isWorkdayHomePath(p.url()));
            });
            continue;
          }
        }

        // Signed in without a wall after the user verified the email: the account works.
        if (tenant && approved.has(tenant) && hasForm(s)) {
          approved.delete(tenant);
          await ctx.workday?.setStatus(tenant, "ACTIVE");
        }

        if (!formOn(s)) {
          const frame = s.iframes.find((src) => sameOrigin(src, here) && !visited.has(src));
          if (frame) {
            visited.add(frame);
            await open(frame);
            step("landing", 0, "none", "iframe");
            continue;
          }
          const entry = find(s, "resume_application") ?? find(s, "apply_manually") ?? find(s, "apply_menu") ?? find(s, "apply") ?? find(s, "tab");
          const kind = entry ? classify(s, entry) : null;
          if (entry && kind && !used.has(`${kind}:${here}`)) {
            used.add(`${kind}:${here}`);
            await capture();
            const { href } = entry;
            if (href && href !== here) {
              if (!followable(href, here)) {
                reachHandoff();
                step("landing", 0, "none", "external_link");
                yield human("UNKNOWN_FIELD", MSG.external, async (p) => hasForm(await scan(p, false)));
                continue;
              }
              // Following the link ourselves also covers links that would open a new tab.
              visited.add(href);
              step("landing", 0, kind, "followed");
              const adapter = adapterFor(href);
              if (adapter) {
                logDispatch(href);
                yield* adapter.run({ ...ctx, jobUrl: href });
                return;
              }
              await open(href);
              continue;
            }
            const pressed = await press(entry);
            step("landing", 0, kind, pressed ? "clicked" : "click_failed");
            // A menu's own "Apply Now" is the way on: its page may come late (a script, a redirect chain).
            if (pressed && kind === "apply_menu") {
              const arrived = (x: PageScan) => page.url() !== here || x.password || hasForm(x);
              for (let i = 0; i < Math.ceil(formWaitMs / pollMs) && !arrived(await scan(page, false).catch(() => s)); i++) {
                signal.throwIfAborted();
                await sleep(pollMs);
              }
              await settle();
            }
            continue;
          }
          if (s.fields.length === 0) {
            if (!filledAny && (await isSiteBlocked(page, s.iframes).catch(() => false))) {
              log("agent.site_blocked", { code: "SITE_BLOCKED" });
              // Nothing is reloaded or retried: resumed or not, the answer is the same.
              for (;;) yield siteBlockedStep();
            }
            if (filledAny) {
              const next = s.reviewPage || s.controls.some(isSubmitControl) ? undefined : find(s, "next");
              if (next && !used.has(`next:${here}:${next.aid}`)) {
                used.add(`next:${here}:${next.aid}`);
                step("form", 0, "next", (await press(next)) ? "clicked" : "click_failed");
                continue;
              }
              logWorkdayPage(s, newPage(0), 0);
              // Workday only reaches its review once it has accepted every page, whoever finished them.
              if (s.step === "review") unfinished = deferred.size > 0;
              step("final_review", 0, "none", "done");
              cappedOut = false;
              atReview = true;
              break;
            }
            // Nothing the code recognises: the model may point at one of the allowed controls.
            const reply = s.controls.length > 0 ? await askModel(s, [], []) : null;
            const wanted = reply?.actions.find((a) => a.type === "click");
            const control = wanted ? s.controls.find((c) => c.aid === wanted.aid) : undefined;
            const allowed = control ? classify(s, control) : null;
            if (control && allowed && !control.href && !used.has(`${allowed}:${here}`)) {
              used.add(`${allowed}:${here}`);
              step(reply?.pageState ?? "landing", 1, allowed, (await press(control)) ? "clicked" : "click_failed");
              continue;
            }
            if (wanted && !allowed) log("agent.refused", { type: "click" });
            // Company pages often inject the job system's form late (Stripe's apply page adds its Greenhouse iframe
            // after its own scripts run): give a known-ATS iframe a few more seconds before asking the human.
            let lateFrame = false;
            for (let i = 0; i < Math.ceil(lateFrameWaitMs / pollMs) && !lateFrame; i++) {
              signal.throwIfAborted();
              await sleep(pollMs);
              lateFrame = (await scan(page, true)).iframes.some((src) => adapterFor(src) !== undefined);
            }
            if (lateFrame) {
              log("agent.late_frame", {});
              continue;
            }
            const seenWay = await ctx.eyes?.wayOn();
            if (seenWay && !isSubmitControl(seenWay) && ["apply", "next"].includes(classify(s, seenWay) ?? "") && !used.has(`eyes:${here}`)) {
              used.add(`eyes:${here}`);
              step("landing", 0, classify(s, seenWay)!, (await press(seenWay)) ? "clicked" : "click_failed");
              continue;
            }
            reachHandoff();
            step(reply?.pageState ?? "landing", 0, "none", "handoff");
            const seen = await scan(page, false);
            const frames = page.frames?.().length;
            log("agent.no_form", {
              code: "NO_FORM",
              shadowHosts: seen.shadowHosts ?? 0,
              url: bareUrl(page.url(), "origin"),
              fields: seen.fields.length,
              controls: seen.controls.length,
              iframes: seen.iframes.slice(0, 10).map((src) => bareUrl(src, "host")),
              ...(frames !== undefined ? { frames } : {}),
              cookieBanner: seen.cookieBanner,
            });
            const onTenant = tenant !== null;
            yield { ...human("UNKNOWN_FIELD", workdayHost && signedIn.has(workdayHost) ? WORKDAY_MESSAGES.returnFailed : MSG.noForm, async (p) => {
              const now = await scan(p, false);
              // On Workday the user may only get as far as the sign-in wall: the loop takes it from there.
              return hasForm(now) || (onTenant && walled(now)) || now.iframes.some((src) => adapterFor(src) !== undefined);
            }), code: "NO_FORM" };
            continue;
          }
        }
        await capture();

        // ---------- fill this page ----------
        const keys = s.fields.map(keyOf);
        const shape = shapeOf(here, s.fields);
        let fresh = false;
        const served = memory.number !== 0 && s.fields.length > 0 && shape === memory.shape;
        if (!served && (memory.url !== here || memory.number === 0 || (memory.keys.size > 0 && !keys.some((k) => memory.keys.has(k))))) {
          memory = newPage(memory.id + 1);
          memory.number = pageNumber(here, s.fields.map((f) => f.label));
          fresh = true;
        }
        memory.url = here;
        const onPage = memory;
        if (fresh) await ctx.formSeen?.(s.fields);
        if (resumeGate) resumeGate.page ??= onPage.number;
        const done = new Map<string, Done>();
        /** What a dropdown offered when nothing in it fitted: page text, for the log only. */
        const offered = new Map<string, OptionsInfo>();
        /** Why a field action failed, for the log only (codes). */
        const causes = new Map<string, string>();
        const needHuman = new Map<string, GenericField>();

        const record = (field: GenericField, outcome: string, source: Done["source"], value?: string | readonly string[]) => {
          done.set(keyOf(field), { field, outcome, source, ...(value !== undefined ? { value } : {}) });
          const ok = FILLED_OUTCOMES.has(outcome);
          if (ok) filledAny = true;
          if (ok || !field.required) needHuman.delete(keyOf(field));
          else needHuman.set(keyOf(field), field);
        };

        /** The field as the page holds it now, also when it was drawn anew (then the only one of its label and kind). */
        const sameField = async (f: GenericField): Promise<GenericField | undefined> => {
          const { fields } = await scan(page, true);
          const alike = fields.filter((x) => x.label === f.label && x.kind === f.kind);
          // The same element (its mark) before the same words: a box's own wording can change as it is typed into.
          return fields.find((x) => keyOf(x) === keyOf(f)) ?? fields.find((x) => x.aid === f.aid && x.kind === f.kind) ?? (alike.length === 1 ? alike[0] : undefined);
        };

        /** The one path every rule fill, model fill and refill takes: GenericActor only. */
        const apply = async (f: GenericField, result: MappingResult): Promise<void> => {
          // The page may have drawn the form anew: a fresh read marks the new elements again.
          if (f.selector.startsWith("[data-applyos-aid") && (await ctx.page.locator(f.selector).count()) === 0 && page.url() === here) await scan(page, true);
          if (result.kind === "EEO_PICKS") {
            /** A pick-only select has no box to type in: its list is opened and read with the decline wordings known. */
            const pickEeo = async (pick: typeof result.picks[number], keepSelected: boolean | undefined) => {
              if (f.widget !== "menu") return actor.pickComboboxOption(f.selector, pick.candidates[0] ?? "", [], { alt: pick.candidates.slice(1), match: "exact", keepSelected });
              await actor.pickFromMenu(f.selector, (texts) => {
                const option = chooseEeoOption(texts, pick);
                return option === null ? null : texts.indexOf(option);
              });
            };
            let chosen = 0;
            for (const p of result.picks) {
              try {
                await pickEeo(p, f.multi);
                chosen += 1;
                if (!f.multi) break;
              } catch (e) {
                signal.throwIfAborted();
                if (!(e instanceof ActionError) || e.code === "ACTOR_STUCK") throw e;
              }
            }
            if (chosen === 0 && result.declineIfNone) {
              await pickEeo(result.declineIfNone, undefined);
              chosen += 1;
            }
            if (chosen === 0) throw new ActionError("NO_OPTION");
            return;
          }
          if (result.kind !== "VALUE") throw new ActionError("REFUSED");
          const values = Array.isArray(result.value) ? result.value : [result.value];
          // A past answer picks exactly the option it names, never a near match.
          if (f.kind === "combobox" && fromPast.has(keyOf(f))) {
            for (const value of values) {
              if (typeof value !== "string") throw new ActionError("REFUSED");
              await actor.pickComboboxBy(f.selector, value, (texts) => exactOptionIndex(texts, value), f.multi);
            }
            return;
          }
          const optionAt = (value: unknown): string => {
            const selector = f.optionSelectors?.[(f.options ?? []).indexOf(String(value))];
            if (!selector) throw new ActionError("NO_OPTION");
            return selector;
          };
          if (f.kind === "checkboxes") {
            for (const value of values) await actor.checkBox(optionAt(value));
            return;
          }
          if (f.widget === "datepicker" || f.widget === "range" || f.widget === "rating") {
            const [value] = values;
            if (typeof value !== "string") throw new ActionError("REFUSED");
            if (f.widget === "datepicker") await actor.fillDate(f.selector, value);
            else if (f.widget === "range") await actor.fillRange(f.selector, value);
            else await actor.clickRating(optionAt(value));
            return;
          }
          if (f.widget === "choice") {
            await actor.clickChoice(optionAt(values[0]));
            return;
          }
          if (f.widget === "menu") {
            const [value] = values;
            if (typeof value !== "string") throw new ActionError("REFUSED");
            const { pick, choose } = result;
            const select = (selector: string) => actor.pickFromMenu(selector, (texts) => {
              if (pick) return pickSavedAnswer(pick, texts);
              if (choose) return chooseSavedOption(choose, texts, value);
              for (const target of [value, ...(result.alt ?? [])]) {
                const found = chooseComboboxOption(texts, target, result.hints ?? [], result.match ?? "exact");
                if (found !== null) return found;
              }
              return null;
            });
            try {
              await select(f.selector);
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError) || e.code === "NO_OPTION" || e.code === "ACTOR_STUCK") throw e;
              // The page may have redrawn it, or something left open lay over it: read it again and try once more.
              await sleep(pollMs);
              const again = await sameField(f);
              if (!again) throw e;
              await select(again.selector);
            }
            return;
          }
          const city = profile.answers.city;
          if (f.widget === "autocomplete" && city && !f.entry && /^(current )?(city|location)( city| of residence)?$/.test(normalizeLabel(f.label))) {
            const region = profile.answers.region;
            const found = region ? findRegion(region) : null;
            const names = [region, found?.name, found?.code].filter((v): v is string => !!v).map(normalizeLabel);
            await actor.pickSuggestion(f.selector, region ? [`${city}, ${region}`, city] : [city], (texts) => {
              const norm = texts.map(normalizeLabel);
              const hits = norm.flatMap((t, i) => (`${t} `.startsWith(`${normalizeLabel(city)} `) && (names.length === 0 || names.some((r) => ` ${t} `.includes(` ${r} `))) && norm.indexOf(t) === i ? [i] : []));
              const [only] = hits;
              return hits.length === 1 && only !== undefined ? only : null;
            });
            return;
          }
          if (f.kind === "checkbox" && result.value === true) {
            await actor.checkBox(f.selector);
            return;
          }
          for (const value of values) {
            if (typeof value !== "string") throw new ActionError("REFUSED");
            switch (f.kind) {
              case "text":
              case "textarea":
              case "email":
              case "tel":
              case "url":
                if (result.suggest && result.suggest.length > 0) await actor.fillTextWithSuggestion(f.selector, value, result.suggest);
                // A phone box that is plain "text" is still a phone box: masks need the retry with digits only.
                else await actor.fillText(f.selector, value, f.kind === "text" && value === profile.answers.phone ? "tel" : f.kind);
                break;
              case "select": {
                // The list is read again right before writing; with nothing safe in it, nothing is written.
                const texts = (await actor.selectOptions(f.selector)) ?? f.options ?? null;
                if (!texts) {
                  await actor.selectNative(f.selector, value);
                  break;
                }
                const at = chooseSelectOption(f.label, texts, value, result);
                const option = at === null ? undefined : texts[at];
                if (option === undefined) throw new ActionError("NO_OPTION", offeredOptions(texts));
                await actor.selectNative(f.selector, option);
                // The review and the read-back hold what was actually picked.
                if (option !== value) result.value = option;
                break;
              }
              case "radio":
                await actor.checkRadio(optionAt(value));
                break;
              case "yesno":
                await actor.clickToggle(optionAt(value));
                break;
              case "combobox": {
                const { choose, pick } = result;
                if (pick) {
                  const choosePick = (texts: string[]) => {
                    const i = pickSavedAnswer(pick, texts);
                    // The review shows what was actually picked.
                    if (i !== null) result.value = texts[i] ?? value;
                    return i;
                  };
                  await actor.pickComboboxBy(f.selector, value, choosePick, f.multi, false);
                } else if (choose) {
                  const byChoice = (texts: string[]) => {
                    const i = chooseSavedOption(choose, texts, value);
                    // The review shows what was actually picked, not the whole saved list.
                    if (i !== null && SHOWS_PICKED.has(choose)) result.value = texts[i] ?? value;
                    return i;
                  };
                  // "Not listed" may only be judged on the whole list, never on what a typed word left of it.
                  await actor.pickComboboxBy(f.selector, searchTextFor(choose, value), byChoice, f.multi, choose !== "graduation");
                } else if (profile.answers.postalCode && value === profile.answers.postalCode && isPostalCodeLabel(f.label)) {
                  const { postalCode, city, county } = profile.answers;
                  await actor.pickComboboxBy(f.selector, postalCode.replace(/^(\d{5})-?\d{4}$/, "$1"), (texts) => {
                    const i = chooseZipSuggestion(texts, { postalCode, city, county });
                    if (i !== null) result.value = texts[i] ?? value;
                    return i;
                  });
                }
                else {
                  const picked = (target: string, option: string) => {
                    if (!result.checkIf?.includes(target)) return;
                    result.flag = "check";
                    // The review shows what was actually picked.
                    result.value = option;
                  };
                  // The user's own street in a free-text box may stay when no suggestion is it, unless the site objects.
                  const street = !f.entry && homeAddressPart(f.label) === "addressLine1";
                  try {
                    await actor.pickComboboxOption(f.selector, value, result.hints ?? [], { alt: result.alt, match: result.match, keepSelected: f.multi, picked, once: street });
                  } catch (e) {
                    signal.throwIfAborted();
                    // No list, an empty one, one without this line, or one that never settled: the line itself may stay.
                    if (!(e instanceof ActionError) || (e.code !== "NO_OPTION" && e.code !== "TIMEOUT") || !street) throw e;
                    const box = (await sameField(f)) ?? f;
                    await actor.keepTypedText(box.selector, value, () => scan(page, true));
                    // A "required" mark from before the text went in takes a moment to clear.
                    await sleep(pollMs);
                    let now = await sameField(f);
                    if (now && streetRefused(f, now)) {
                      await sleep(pollMs * 2);
                      now = await sameField(f);
                    }
                    if (!now || !streetRefused(f, now)) return;
                    await actor.keepTypedText(now.selector, "", () => scan(page, true));
                    e.causeCode = "SITE_REFUSED";
                    throw e;
                  }
                }
                break;
              }
              default:
                throw new ActionError("REFUSED");
            }
          }
        };

        /** Only the approved letter, through GenericActor (cover-letter.ts). */
        const answerCover = async (f: GenericField) => {
          const seen = `${onPage.id}:${keyOf(f)}`;
          const now = async () => (await scan(page, false)).fields.find((x) => keyOf(x) === keyOf(f));
          let outcome = coverDone.get(seen);
          if (!outcome) {
            outcome = await cover.handle({
              label: f.label,
              kind: f.kind === "file" ? "file" : "textarea",
              required: f.required,
              present: async () => (await now()) !== undefined,
              write: (letter) => (f.kind === "file" ? actor.uploadFile(f.selector, letter.file) : actor.fillText(f.selector, letter.text, "textarea")),
              // Some uploaders replace the input with the file's name.
              filled: async () => (await now())?.filled === true || (f.kind === "file" && (await pageText(page)).includes("_Cover_Letter.pdf")),
              parked: f.kind === "textarea" ? [ctx.prepared?.(f)?.value].flat()[0]?.toString() : undefined,
            });
            coverDone.set(seen, outcome);
          }
          record(f, outcome, "none");
        };

        // ---- resume first: sites that parse it would otherwise overwrite what we typed ----
        let current = await scan(page, true);
        // A pop-up that came up after the page was first read.
        if (await dismissPopup(current)) continue;
        if (coversTheForm(current.dialog) && !current.controls.some((c) => c.overlay && classify(current, c) !== null)) continue;
        if (current.fields.length > 0 && (await closeCookie(current))) current = await scan(page, true);
        const emptyBefore = new Set(current.fields.filter((f) => !f.filled).map(keyOf));
        let uploaded = false;
        // "Fill out application with my resume": the site's parser would make up entries the user then has to repair.
        // It is not one of the user's answers, so it comes off, and only before any upload; the saved jobs go in instead.
        if (profile.resume && !onPage.resumed && current.fields.some((x) => x.kind === "file" && !x.filled && isResumeField(x, current.fields))) {
          for (const box of current.fields.filter((x) => x.kind === "checkbox" && x.filled && AUTOFILL_BOX.test(normalizeLabel(x.label)))) {
            try {
              await actor.untick(box.selector);
              autofillOff = true;
              record(box, "SKIPPED", "none");
              log("agent.autofill_off", {});
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
              log("generic.click_failed", { code: e.code, ...(e.causeCode ? { cause: e.causeCode } : {}) });
            }
          }
        }
        for (const f of current.fields.filter((x) => x.kind === "file")) {
          signal.throwIfAborted();
          if (f.filled) record(f, "ALREADY_FILLED", "page");
          else if (cover.on && isCoverLetterField(f)) await answerCover(f);
          // The parser's own box is nobody's to fill when the resume has its own upload.
          else if (!isResumeField(f, current.fields)) record(isParserUpload(f) && current.fields.some((x) => x.kind === "file" && x !== f && isResumeField(x, current.fields)) ? { ...f, required: false } : f, "SKIPPED", "none");
          else if (!profile.resume) {
            slot.use(resumeTarget(f));
            record(f, "RESUME_MISSING", "none");
          }
          else if (uploaded || onPage.resumed || onPage.attempted.has(keyOf(f))) record(f, "SKIPPED", "none");
          else {
            onPage.attempted.add(keyOf(f));
            slot.use(resumeTarget(f));
            try {
              await actor.uploadFile(f.selector, profile.resume);
              let stuck = false;
              const alone = current.fields.every((x) => x.kind === "file");
              for (let i = 0; i < 10 && !stuck; i++) {
                signal.throwIfAborted();
                const seen = await scan(page, false);
                const now = seen.fields.find((x) => x.aid === f.aid);
                // Some uploaders replace the input with the file's name; a resume-first page moves on to the form.
                stuck = now?.filled === true || (await pageText(page)).includes(profile.resume.name) || (alone && !now && seen.fields.some((x) => x.kind !== "file"));
                if (!stuck) await sleep(500);
              }
              if (!stuck) throw new ActionError("NOT_STUCK");
              uploaded = true;
              record(f, "RESUME_UPLOADED", "resume", profile.resume.name);
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
              record(f, `DEGRADED:${e.code}`, "none");
            }
          }
        }
        const choosable = current.fields.length > 0 && current.controls.some((c) => c.region === "main" && TYPE_MYSELF_TEXT.test(c.text.trim()));
        if (uploaded) {
          await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
          await sleep(parsePauseMs);
        }
        // A resume-first page shows nothing but the file: its way on may take a moment to appear.
        if ((uploaded || choosable) && current.fields.every((f) => f.kind === "file") && profile.resume) await resumeFirst(current, profile.resume);

        // ---- rules; a second round picks up fields that answers revealed ----
        const unanswered = new Map<string, GenericField>();
        const results = new Map<string, MappingResult>();
        /** Answers that would not go in the normal ways: what the vision help may still try. */
        const stuck = new Map<string, MappingResult>();
        /** Not on the page any more, also on a second look a moment later (not just hidden while it redraws). */
        const goneNow = async (keys: readonly string[]): Promise<Set<string>> => {
          const missing = async (from: readonly string[]) => {
            const there = new Set((await scan(page, true)).fields.map(keyOf));
            return from.filter((k) => !there.has(k));
          };
          const first = await missing(keys);
          if (first.length === 0) return new Set();
          await sleep(pollMs);
          return new Set(await missing(first));
        };
        /** Fields in a row that would not take their answer: something may have come up over the page. */
        let inARow = 0;
        let covered = false;
        const failedUnder: string[] = [];
        // Up to two more rounds when the page swapped fields out from under the answers.
        for (let round = 0; round < 4; round++) {
          current = await scan(page, true);
          if (addedFields) {
            for (const f of current.fields) if (!addedFields.has(keyOf(f))) modelOnly.add(keyOf(f));
            addedFields = null;
          }
          const fresh = current.fields.filter((f) => f.kind !== "file" && !done.has(keyOf(f)));
          // A select whose choices load late is read before anything is mapped to it.
          for (const f of fresh) {
            if (f.kind !== "select" || f.widget || f.filled || f.options?.length) continue;
            try {
              const texts = await actor.selectOptions(f.selector);
              if (texts?.length) f.options = texts;
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError) || e.code === "ACTOR_STUCK") throw e;
            }
          }
          const labels = current.fields.map((f) => f.label);
          for (const label of labels) seenLabels.add(normalizeLabel(label));
          await ctx.eyes?.before(fresh.filter((f) => !f.filled).map((f) => f.selector));
          const history = profile.answers.history;
          if (history && current.fields.some((f) => f.entry)) {
            // Which saved job or school each panel is, by the name already in it.
            const names = entryNameFields(current.fields);
            const read = await withValues(page, names);
            for (const section of ["experience", "education"] as const) {
              const panels = [...new Set(current.fields.flatMap((f) => (f.entry?.section === section ? [f.entry.index] : [])))].map((index) => {
                const at = names.findIndex((f) => f.entry?.section === section && f.entry.index === index);
                return { index, name: [read[at]?.value ?? ""].flat().join(" ") };
              });
              assignEntries(section, panels, history, onPage.assigned[section]);
            }
          }
          // Wordings no rule knows: the model may name which rule's question they ask (never the answer).
          const via = await intentLabels(
            ai,
            profile.answers,
            fresh
              .filter((f) => !f.filled && !ctx.corrected?.(f) && !f.entry && f.eeoSection !== true && !modelOnly.has(keyOf(f)) && !THIRD_PARTY.test(normalizeLabel(f.label)) && !OPEN_QUESTION.test(normalizeLabel(f.label)))
              .map((f) => ({ key: keyOf(f), label: f.label, kind: f.kind, required: f.required, options: f.options, help: f.help })),
            { signal, log },
          );
          const signatureBoxes = await findDisabilityBoxes(page, current.fields);
          if (current.step === "self_identify") {
            for (const f of current.fields) {
              const box = disabilityBox(f.label);
              if (box) signatureBoxes.set(f.selector, box);
            }
          }
          for (const f of current.fields) if (f.signs) signatureBoxes.set(f.selector, f.signs);
          for (const [selector, box] of signatureBoxes) onPage.signatureBoxes.set(selector, box);
          // Country first: choosing it can redraw the whole address block.
          const isCountry = (f: GenericField) => /^(country|country region|country of residence)$/.test(normalizeLabel(f.label));
          for (const f of [...fresh].sort((a, b) => Number(isCountry(b)) - Number(isCountry(a)))) {
            signal.throwIfAborted();
            const eeo = f.eeoSection === true || isEeoLabel(f.label);
            if (cover.on && !eeo && !f.filled && !f.entry && isCoverLetterField(f)) {
              await answerCover(f);
              continue;
            }
            // "If yes, ..." about something that is a no: left blank, not asked for.
            if (!f.entry && !f.filled && mootFollowUp(f.label, profile.answers)) {
              record({ ...f, required: false }, "SKIPPED", "none");
              continue;
            }
            // A field of a repeated job or school panel is answered from the history only, on any site.
            // The disability form's name and date are its signature: signed after the page is filled, or not at all.
            if (signatureBoxes.has(f.selector) && !f.filled) {
              record(f, f.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED", "none");
              continue;
            }
            const special = current.step || f.entry ? mapWorkdayField(f, { answers: profile.answers, eeo: ctx.eeo, step: current.step, assigned: onPage.assigned }) : null;
            if (special === "IGNORE") continue;
            // A follow-up waits for the answer above it: rules only, never the model, a past answer or a look-alike option.
            // A panel field whose own words make it a follow-up is gated like any other.
            const child = (f.entry || special) && !isFollowUpLabel(f.label) ? null : await followUpState(page, current.fields, current.fields.indexOf(f), (at) => {
              const mine = results.get(keyOf(current.fields[at]!));
              return mine?.kind === "VALUE" ? mine.value : undefined;
            });
            if (child) children.set(keyOf(f), child);
            else children.delete(keyOf(f));
            let result: MappingResult = special ?? (modelOnly.has(keyOf(f)) && !eeo ? (f.required ? { kind: "NEEDS_HUMAN", reason: "UNKNOWN_QUESTION" } : { kind: "SKIP" }) : mapGeneric(f, ctx, isBesideSignature(labels, current.fields.indexOf(f))));
            if (child) result = gatedResult(child, f, result, profile.answers.referralSource);
            const found = ctx.corrected?.({ ...f, eeoSection: eeo }) ?? null;
            // A corrected answer still waits for a follow-up's condition.
            const fixed = found?.do === "answer" && child && child.gate !== "MET" ? null : found;
            if (found) held.add(keyOf(f));
            if (fixed?.do === "answer") result = { kind: "VALUE", value: fixed.hit.value };
            else if (fixed) result = f.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
            const canonical = child || found ? undefined : via.get(keyOf(f));
            if (!special && canonical && result.kind === "NEEDS_HUMAN") {
              const again = mapGeneric({ ...f, label: canonical }, ctx, false);
              if (again.kind === "VALUE") {
                result = again;
                viaIntent.add(keyOf(f));
                readAs.set(keyOf(f), canonical);
              }
            }
            if (!f.filled && result.kind !== "VALUE" && dayMayBeBlank(f)) {
              record({ ...f, required: false }, "SKIPPED", "none");
              continue;
            }
            // Workday's parsed guess in an entry is overwritten, once, with the saved value.
            const overwrite = !revisiting && f.entry !== undefined && result.kind === "VALUE" && !onPage.written.has(keyOf(f));
            // A value that appeared with the upload is the site's guess from the resume: our saved answer beats it.
            const guessed = (uploaded && emptyBefore.has(keyOf(f))) || (resumeGate?.page === onPage.number && !resumeGate.held.has(normalizeLabel(f.label)));
            const parsed = !revisiting && guessed && f.filled && result.kind === "VALUE";
            if (f.filled && !parsed && !overwrite) {
              ruledFilled.set(keyOf(f), result);
              record(f, "ALREADY_FILLED", "page");
              continue;
            }
            // A kind nothing can write is not attempted: blank when optional, the user's when not.
            if (f.kind === "unknown" && !f.widget && result.kind === "VALUE") {
              stuck.set(keyOf(f), result);
              result = f.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
            }
            // A parked form's own answer beats the rules.
            const saved = found || eeo || modelOnly.has(keyOf(f)) ? null : replayed(child, f.required, ctx.prepared?.(f) ?? null, result.kind === "VALUE");
            if (fixed?.do === "answer") fromPast.set(keyOf(f), fixed.hit.id);
            if (saved) {
              fromPast.set(keyOf(f), saved.id);
              if (result.kind === "VALUE") behind.set(keyOf(f), result);
              result = { kind: "VALUE", value: saved.value };
            // An entry's "Company" is not a general question: past answers and the model never speak for it.
            } else if (!found && !child && (result.kind === "NEEDS_HUMAN" || result.kind === "SKIP") && !eeo && !f.entry && !modelOnly.has(keyOf(f))) {
              let hit = findLearned(f, pastAnswers);
              // Before a required question can reach the user: they may have answered it since the run started.
              if (!hit && f.required && !onPage.reloaded && ctx.learned?.reload) {
                onPage.reloaded = true;
                pastAnswers = await ctx.learned.reload();
                signal.throwIfAborted();
                hit = findLearned(f, pastAnswers);
              }
              if (hit) {
                fromPast.set(keyOf(f), hit.id);
                result = { kind: "VALUE", value: hit.value };
              }
            }
            if (result.kind === "VALUE" || result.kind === "EEO_PICKS") {
              const source = eeo ? "eeo" : fromPast.has(keyOf(f)) ? "past" : "rules";
              try {
                // Workday reformats a phone number as it is typed.
                await apply(current.step && f.kind === "text" && /^phone number$/.test(normalizeLabel(f.label)) ? { ...f, kind: "tel" } : f, result);
                results.set(keyOf(f), result);
                if (f.entry) onPage.written.add(keyOf(f));
                if (result.kind === "VALUE") for (const category of result.ack ?? []) log("generic.auto_ack", { category });
                if (ctx.eeo && !fromPast.has(keyOf(f)) && (eeo || current.step === "self_identify") && isDisabilityQuestion(f.label, f.options)) onPage.disabilityAnswered = true;
                record(f, "FILLED", source, result.kind === "VALUE" && typeof result.value !== "boolean" ? result.value : undefined);
                inARow = 0;
              } catch (e) {
                signal.throwIfAborted();
                if (!(e instanceof ActionError)) throw e;
                if (e.causeCode) causes.set(keyOf(f), e.causeCode);
                // A cookie banner that came up late: closed, and the field written once more.
                if (e.causeCode === "COVERED_COOKIE" && (await closeCookie(await scan(page, true)))) {
                  try {
                    await apply(f, result);
                    results.set(keyOf(f), result);
                    record(f, "FILLED", source, result.kind === "VALUE" && typeof result.value !== "boolean" ? result.value : undefined);
                    continue;
                  } catch (again) {
                    signal.throwIfAborted();
                    if (!(again instanceof ActionError)) throw again;
                  }
                }
                const ruled = retreat(keyOf(f));
                if (ruled?.kind === "VALUE") {
                  try {
                    await apply(f, ruled);
                    results.set(keyOf(f), ruled);
                    record(f, "FILLED", "rules", typeof ruled.value !== "boolean" ? ruled.value : undefined);
                    continue;
                  } catch (again) {
                    signal.throwIfAborted();
                    if (!(again instanceof ActionError)) throw again;
                  }
                }
                record(f, `DEGRADED:${e.code}`, source);
                failedUnder.push(keyOf(f));
                if (++inARow >= 2) {
                  const now = await scan(page, false);
                  if (coversTheForm(now.dialog) && !now.controls.some((c) => c.overlay && classify(now, c) !== null)) {
                    covered = true;
                    break;
                  }
                  inARow = 0;
                }
                if (e.optionsSeen !== undefined) offered.set(keyOf(f), { optionsSeen: e.optionsSeen, optionsSample: (e.optionsSample ?? []).slice(0, 6).map((t) => t.slice(0, 60)), ...(e.trail ? { trail: e.trail } : {}) });
                // Nothing to point at in a free street box: no picture is spent on it.
                if (homeAddressPart(f.label) !== "addressLine1") stuck.set(keyOf(f), result);
                if (e.code === "NO_OPTION" && !eeo && !f.entry && !child && !found) unanswered.set(keyOf(f), f);
              }
            } else {
              record(f, result.kind === "NEEDS_HUMAN" ? "NEEDS_HUMAN_MAPPER" : "SKIPPED", "none");
              if (!eeo && !f.entry && !child && !found) unanswered.set(keyOf(f), f);
            }
          }
          if (covered) break;
          // A field that left the page is not the user's to fill: forget it, the next round reads what replaced it.
          const open = [...done].filter(([, d]) => !FILLED_OUTCOMES.has(d.outcome) && d.field.kind !== "file").map(([key]) => key);
          const gone = await goneNow(open);
          for (const key of gone) for (const map of [done, needHuman, unanswered, stuck, results]) map.delete(key);
          // ---- the saved answer is worded unlike every option ----
          const equivalents = fresh.flatMap((f): EquivalenceItem[] => {
            const key = keyOf(f);
            const outcome = done.get(key)?.outcome;
            if (outcome !== "NEEDS_HUMAN_MAPPER" && outcome !== "DEGRADED:NO_OPTION") return [];
            if (f.eeoSection === true || isEeoLabel(f.label) || f.entry || modelOnly.has(key) || held.has(key) || THIRD_PARTY.test(normalizeLabel(f.label))) return [];
            if (f.kind !== "select" && f.kind !== "radio" && f.kind !== "combobox") return [];
            const rule = ruleChoice({ key, label: via.get(key) ?? f.label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}) }, profile.answers);
            const past = rule ? null : findLearned(f, pastAnswers);
            const choice = rule ?? (past && typeof past.value === "string" ? { rule: "past", values: [past.value] } : null);
            if (!choice) return [];
            return [
              {
                key,
                choice,
                options: f.options,
                ...(f.kind === "combobox"
                  ? {
                      loadOptions: async () => {
                        const listed = f.widget === "menu" ? await actor.listMenu(f.selector) : await actor.listComboboxOptions(f.selector);
                        // Shares of time are picked by the saved figure only: a bare "yes" could agree to more.
                        return choice.rule === "setup" && listed.some((o) => /%|percent/i.test(o)) ? [] : listed;
                      },
                    }
                  : {}),
                model: past === null,
                apply: async (option) => {
                  const result: MappingResult = { kind: "VALUE", value: option };
                  if (f.kind === "combobox" && f.widget !== "menu") await actor.pickComboboxBy(f.selector, option, (texts) => exactOptionIndex(texts, option), f.multi);
                  else await apply(f, result);
                  if (past) fromPast.set(key, past.id);
                  if (choice.values[0]) closestTo.set(key, choice.values[0]);
                  results.set(key, result);
                  record(f, "FILLED", past ? "past" : "rules", option);
                },
              },
            ];
          });
          for (const key of (await runEquivalenceStep(ai, equivalents, { signal, log })).keys()) {
            matchedKeys.add(key);
            const asked = via.get(key);
            if (asked) {
              viaIntent.add(key);
              readAs.set(key, asked);
            }
            unanswered.delete(key);
          }
          if (fresh.length === 0 || (round >= 1 && gone.size === 0)) break;
        }

        if (covered) {
          // Once the dialog is gone these are filled again like any other field.
          for (const key of failedUnder) {
            onPage.attempted.delete(key);
            onPage.written.delete(key);
          }
          // A click held up by the dialog can leave the actor refusing everything after it.
          actor = newActor();
          continue;
        }

        // ---- verify and refill once ----
        if (results.size > 0) {
          signal.throwIfAborted();
          const lostNow = async () => {
            const now = new Map((await scan(page, false)).fields.map((f) => [keyOf(f), f]));
            // A field that left the page (a conditional one) is not a lost value.
            return [...results.keys()].filter((k) => now.get(k)?.filled === false);
          };
          const lost = await lostNow();
          log("generic.refill", { count: lost.length });
          for (const key of lost) {
            const entry = done.get(key);
            const result = results.get(key);
            if (!entry || !result) continue;
            const ruled = retreat(key);
            if (ruled) {
              results.set(key, ruled);
              entry.source = "rules";
            }
            try {
              await apply(entry.field, ruled ?? result);
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
            }
          }
          if (lost.length > 0) {
            for (const key of await lostNow()) {
              const entry = done.get(key);
              if (entry) record(entry.field, "DEGRADED:NOT_STUCK", entry.source);
            }
          }
        }

        // ---- the model, for what is left ----
        let pageState: PageState = s.fields.length > 0 ? "form" : "landing";
        let actions = 0;
        let modelClick = undefined as AgentAction | undefined;
        if (ai && !revisiting) {
          const askable = new Map<string, { field: GenericField; ask: AskableField }>();
          for (const [key, f] of unanswered) {
            if (onPage.attempted.has(key)) continue;
            const kind: AiQuestionKind | null = f.kind === "email" || f.kind === "tel" || f.kind === "url" || f.kind === "file" || f.kind === "unknown" ? null : f.kind;
            // Prose never goes into a date box or an unlabelled scale.
            if (!kind || f.widget === "datepicker" || (f.widget === "range" && !f.options)) continue;
            const blocked = (q: AiQuestion) =>
              aiBlockReason(q, ai.facts) !== null || isHindsightQuestion(q.label) || isSetupFactQuestion(q.label) || isOpenDegreeChoice(q.label, q.options) ||
              // Any one option that reads like a consent makes the whole group the human's.
              (q.options ?? []).some((o) => aiBlockReason({ label: o, kind: "select" }, ai.facts) === "ATTESTATION");
            const refuse = (outcome: "AI_BLOCKED" | "AI_DECLINED") => {
              if (f.required) log("ai.field", { label: labelForLog(f.label), kind, outcome, provider: "none" });
            };
            const question: AiQuestion = {
              id: f.aid,
              label: f.label,
              kind,
              required: f.required,
              multi: f.multi === true,
              ...(f.options ? { options: f.options } : {}),
              ...(f.maxLength ? { maxLength: f.maxLength } : {}),
              ...(f.help ? { help: f.help } : {}),
            };
            if (blocked(question)) {
              refuse("AI_BLOCKED");
              continue;
            }
            if (kind === "combobox" && !question.options) {
              try {
                question.options = f.widget === "menu" ? await actor.listMenu(f.selector) : await actor.listComboboxOptions(f.selector);
              } catch (e) {
                signal.throwIfAborted();
                if (!(e instanceof ActionError)) throw e;
                log("ai.field", { label: labelForLog(f.label), kind, outcome: "AI_ERROR", provider: "none", code: e.code });
                continue;
              }
              // The options themselves can reveal a consent or self-ID question.
              if (blocked(question)) {
                refuse("AI_BLOCKED");
                continue;
              }
            }
            // Nothing to choose from, or a list too long to be a screening question (countries, schools).
            if (!isTextKind(kind) && (!question.options || question.options.length === 0 || question.options.length > MAX_AI_OPTIONS)) {
              refuse("AI_DECLINED");
              continue;
            }
            askable.set(f.aid, { field: f, ask: { question, ...(f.section ? { section: f.section } : {}), ...(f.invalid ? { invalid: true } : {}) } });
          }

          const errors = onPage.fedErrors ? (await scan(page, false)).errors : [];
          if (askable.size > 0) {
            for (const { field } of askable.values()) onPage.attempted.add(keyOf(field));
            const reply = await askModel(current, [...askable.values()].map((a) => a.ask), errors);
            if (reply) {
              pageState = reply.pageState;
              const applied = new Map<string, { field: GenericField; question: AiQuestion; answer: string[]; result: MappingResult; provider: ProviderName | "none"; confidence?: AgentAction["confidence"] }>();
              const refused = new Map<string, DraftProblem>();
              /** What is left of a refused draft without what it could not back up. */
              const rests = new Map<string, { text: string; provider: ProviderName | "none" }>();
              /** Answers that failed for another reason: the page, or a reply that could not be used. */
              const unwritten = new Set<string>();
              const take = async (answered: typeof reply, only?: ReadonlyMap<string, DraftProblem>) => {
                for (const action of answered.actions) {
                  signal.throwIfAborted();
                  if (action.type === "click") {
                    if (!only) modelClick ??= action;
                    continue;
                  }
                  const target = askable.get(action.aid);
                  if (!target || applied.has(action.aid) || (only ? !only.has(action.aid) : refused.has(action.aid))) {
                    log("agent.refused", { type: action.type });
                    continue;
                  }
                  const { question } = target.ask;
                  const provider: ProviderName | "none" = answered.provider ?? "none";
                  // As in the AI step: an answer the model calls a guess is the user's.
                  if (action.confidence === "low") {
                    log("ai.field", { label: labelForLog(question.label), kind: question.kind, outcome: "AI_DECLINED", provider });
                    continue;
                  }
                  const answer = acceptValue(action, question, ai.context);
                  if (!answer) {
                    const claim = draftRefusal(action, question, ai.context);
                    const rest = draftRest(action, question, ai.context);
                    if (rest) rests.set(action.aid, { text: rest, provider });
                    if (!claim) unwritten.add(action.aid);
                    if (claim && !only) refused.set(action.aid, claim);
                    else log("ai.field", { label: labelForLog(question.label), kind: question.kind, outcome: claim ? "AI_BLOCKED" : "AI_ERROR", provider, code: claim ?? "INVALID_REPLY" });
                    continue;
                  }
                  await put(action.aid, target.field, question, answer, provider, action.confidence);
                }
              };
              const put = async (aid: string, field: GenericField, question: AiQuestion, answer: string[], provider: ProviderName | "none", confidence?: AgentAction["confidence"]) => {
                const result: MappingResult = { kind: "VALUE", value: question.kind === "checkboxes" || answer.length > 1 ? answer : (answer[0] ?? "") };
                try {
                  await apply(field, result);
                  applied.set(aid, { field, question, answer, result, provider, ...(confidence ? { confidence } : {}) });
                } catch (e) {
                  signal.throwIfAborted();
                  if (!(e instanceof ActionError)) throw e;
                  unwritten.add(aid);
                  log("ai.field", { label: labelForLog(question.label), kind: question.kind, outcome: "AI_ERROR", provider, code: e.code });
                }
              };
              await take(reply);
              // One more try per page for the drafts the honesty checks refused, all together. Same checks.
              if (refused.size > 0) {
                signal.throwIfAborted();
                const again = onPage.corrected ? null : await askModel(current, [...refused.keys()].flatMap((aid) => askable.get(aid)?.ask ?? []), [], [...refused].map(([id, code]) => ({ id, code })));
                onPage.corrected = true;
                if (again) await take(again, refused);
                for (const [aid, code] of refused) {
                  const question = askable.get(aid)?.ask.question;
                  const rest = rests.get(aid);
                  const field = askable.get(aid)?.field;
                  if (rest && question && field && !applied.has(aid) && !unwritten.has(aid)) {
                    await put(aid, field, question, [rest.text], rest.provider, "medium");
                    continue;
                  }
                  // What the second reply answered or was refused for is logged already.
                  if (question && !again?.actions.some((a) => a.aid === aid)) log("ai.field", { label: labelForLog(question.label), kind: question.kind, outcome: "AI_BLOCKED", provider: again?.provider ?? reply.provider ?? "none", code });
                }
              }
              for (const [aid, { field, ask }] of askable) {
                if (isTextKind(ask.question.kind) && field.required && !applied.has(aid) && !unwritten.has(aid)) unknownToUs.add(keyOf(field));
              }
              // Read back, refill a lost value once, read again.
              if (applied.size > 0) {
                const filledNow = async () => new Set((await scan(page, false)).fields.filter((f) => f.filled).map(keyOf));
                let now = await filledNow();
                const lost = [...applied.values()].filter((a) => !now.has(keyOf(a.field)));
                for (const a of lost) {
                  signal.throwIfAborted();
                  try {
                    await apply(a.field, a.result);
                  } catch (e) {
                    signal.throwIfAborted();
                    if (!(e instanceof ActionError)) throw e;
                  }
                }
                if (lost.length > 0) now = await filledNow();
                for (const { field, question, answer, provider, confidence } of applied.values()) {
                  const draft = isTextKind(question.kind);
                  const outcome = now.has(keyOf(field)) ? (draft ? "AI_DRAFT" : "AI_FILLED") : "AI_ERROR";
                  log("ai.field", { label: labelForLog(question.label), kind: question.kind, outcome, provider, ...(outcome === "AI_ERROR" ? { code: "NOT_STUCK" } : {}) });
                  if (outcome === "AI_ERROR") continue;
                  results.set(keyOf(field), { kind: "VALUE", value: answer.length === 1 && question.kind !== "checkboxes" ? (answer[0] ?? "") : answer });
                  actions += 1;
                  aiLabels.push(labelForLog(question.label));
                  record(field, "AI_ANSWERED", "ai");
                  // Anything the model did not call certain is marked for the user to check.
                  const entry = reportEntry({ label: question.label, kind: question.kind, required: question.required, outcome, source: "ai", value: answer, ...(confidence !== "high" || needsCheck(question, answer, ai.context) ? { flag: "check" as const } : {}) });
                  report?.(confidence ? { ...entry, confidence } : entry);
                }
              }
              const usage = ai.usage();
              log("ai.summary", { calls: usage.calls, filled: actions });
            }
          }
        }
        // ---- self-check: what was written is still there, in a shape the site accepts ----
        const written = [...results].flatMap(([key, result]): Written[] => {
          const entry = done.get(key);
          if (!entry || !FILLED_OUTCOMES.has(entry.outcome)) return [];
          // A Workday date widget holds only the parts it asks for, and checked them as it was filled.
          const exact = result.kind === "VALUE" && !result.suggest && !result.pick && !result.choose && entry.field.widget !== "date";
          return [{ key, kind: entry.field.kind, options: entry.field.options, expected: exact ? expectedOf(result.value) : undefined }];
        });
        /** A value the site calls badly shaped is written once more in the shape it asks for. */
        const reformat = async (messages: readonly string[]): Promise<number> => {
          if (onPage.wrote.size === 0 || page.url() !== here) return 0;
          let count = 0;
          const fields = (await scan(page, false)).fields;
          const values = await withValues(page, fields);
          for (const [i, f] of fields.entries()) {
            const label = normalizeLabel(f.label);
            const wrote = onPage.wrote.get(label);
            const message = f.error ?? messages.find((e) => normalizeLabel(e).includes(label));
            const held = values[i]?.value;
            // Only our own answer is rewritten, never something typed over it since.
            if (wrote === undefined || !message || onPage.reformatted.has(label) || (typeof held === "string" && !sameValue(wrote, held))) continue;
            const next = reformatValue(wrote, { kind: f.kind, label: f.label, message, placeholder: f.placeholder });
            if (next === null) continue;
            onPage.reformatted.add(label);
            try {
              await apply(f, { kind: "VALUE", value: next });
              onPage.wrote.set(label, next);
              count += 1;
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
            }
          }
          return count;
        };
        for (const w of written) {
          const entry = done.get(w.key);
          const [value] = w.expected ?? [];
          if (entry && value !== undefined && ["text", "tel", "url", "email"].includes(w.kind) && entry.source !== "eeo") onPage.wrote.set(normalizeLabel(entry.field.label), value);
        }
        const reformatted = await reformat([]);
        // A rewritten value is compared in its new shape.
        const checks = written.map((w) => {
          const label = normalizeLabel(done.get(w.key)?.field.label ?? "");
          const now = onPage.reformatted.has(label) ? onPage.wrote.get(label) : undefined;
          return now === undefined ? w : { ...w, expected: [now] };
        });
        let lastRead: { field: GenericField; value: string | readonly string[] | undefined }[] = [];
        const checked = await selfCheck(
          checks,
          {
            read: async () => {
              const fields = (await scan(page, false)).fields;
              const values = await withValues(page, fields);
              lastRead = fields.map((field, i) => ({ field, value: values[i]?.value }));
              return new Map(fields.map((f, i): [string, Shown] => [keyOf(f), { filled: f.filled, value: values[i]?.value, options: f.options }]));
            },
            refill: async (key) => {
              // Another page is showing: nothing is written again on the strength of the old one.
              if (page.url() !== here) return;
              const entry = done.get(key);
              const ruled = retreat(key);
              if (ruled?.kind === "VALUE") {
                results.set(key, ruled);
                const check = checks.find((c) => c.key === key);
                if (check && check.expected) check.expected = expectedOf(ruled.value);
              }
              const result = results.get(key);
              if (entry && result) await apply(entry.field, result);
            },
            ...(ctx.eyes
              ? {
                  look: (items: readonly Written[], again: boolean) =>
                    ctx.eyes!.check(items.flatMap((w) => { const entry = done.get(w.key); return entry ? [{ ...w, selector: entry.field.selector, label: entry.field.label }] : []; }), again),
                  doubt: (keys: readonly string[]) => ctx.eyes!.doubt(keys.flatMap((k) => done.get(k)?.field.label ?? [])),
                }
              : {}),
          },
          signal,
        );
        for (const key of checked.lost) {
          const entry = done.get(key);
          if (!entry) continue;
          record(entry.field, "DEGRADED:NOT_STUCK", entry.source);
          // The report below says FAILED, which replaces an AI answer reported as it went in.
        }
        if (checked.checked > 0 || reformatted > 0) log("agent.selfcheck", { checked: checked.checked, refilled: checked.refilled, reformatted });
        // What was written here, for the proof check: looked for again by label, not by the element written to.
        if (s.fields.length > 0 && !s.password) formPages.add(onPage.number);
        const places = fieldKeys(lastRead.map((r) => r.field));
        for (const [i, { field, value }] of lastRead.entries()) {
          const check = checks.find((c) => c.key === keyOf(field));
          if (!check) continue;
          const answers = pageAnswers.get(onPage.number) ?? new Map<string, Answer>();
          pageAnswers.set(onPage.number, answers);
          answers.set(places[i] ?? "", {
            label: field.label, nth: Number(places[i]?.split("|")[0] ?? 0), kind: check.kind, options: check.options,
            // Stars and sliders say their value in no comparable way: presence only.
            ...(field.widget === "rating" || field.widget === "range" ? {} : { expected: check.expected, seen: value === undefined ? undefined : typeof value === "string" ? [value] : value }),
            write: async () => {
              const entry = done.get(check.key);
              const result = results.get(check.key);
              if (page.url() === here && entry && result) await apply(entry.field, result);
            },
          });
        }
        // ---- vision help: only what the normal ways could not fill; the answer is still the rules' ----
        if (ctx.eyes?.canHelp) {
          const help = async (f: GenericField, result: MappingResult, source: Done["source"]) => {
            if (result.kind !== "VALUE" || f.eeoSection || f.entry) return;
            const values = (Array.isArray(result.value) ? result.value : [result.value]).filter((v): v is string => typeof v === "string");
            if (await ctx.eyes!.rescue({ label: f.label, selector: f.selector, kind: f.kind, required: f.required, values })) record(f, "FILLED", source, result.value === true ? undefined : values);
          };
          for (const [key, d] of [...done]) {
            const failed = /^(DEGRADED:(NO_OPTION|NOT_STUCK|TIMEOUT|APPLY_TIMEOUT)|NEEDS_HUMAN_MAPPER)$/.test(d.outcome);
            const result = results.get(key) ?? stuck.get(key);
            if (failed && result) await help(d.field, result, d.source === "none" ? "rules" : d.source);
          }
          // Dropdowns the reader never saw: the rules answer by their question, the model only finds the control.
          for (const [i, orphan] of (await ctx.eyes.orphans()).entries()) {
            const field: GenericField = { aid: `unread${i}`, selector: orphan.selector, kind: "combobox", label: orphan.label, required: orphan.required, filled: false };
            if (!orphan.required || isEeoLabel(field.label) || done.has(keyOf(field))) continue;
            record(field, "NEEDS_HUMAN_MAPPER", "none");
            await help(field, mapGeneric(field, ctx, false), "rules");
          }
        }
        // ---- the disability form's own name and date (domain/disability-signature.ts) ----
        if (onPage.disabilityAnswered && onPage.signatureBoxes.size > 0 && maySignDisability(profile.answers, ctx.eeo)) {
          const now = (await scan(page, false)).fields;
          const held = now.some((f) => f.filled && isDisabilityQuestion(f.label, f.options));
          for (const f of held ? now : []) {
            const box = onPage.signatureBoxes.get(f.selector);
            if (!box || f.filled) continue;
            try {
              await apply(f, { kind: "VALUE", value: disabilitySignatureValue(box, profile.answers, { now: new Date(), hint: f.placeholder, timeZone: ctx.timeZone }) });
              onPage.signed.add(keyOf(f));
              record(f, "FILLED", "rules");
            } catch (e) {
              signal.throwIfAborted();
              if (!(e instanceof ActionError)) throw e;
              record(f, `DEGRADED:${e.code}`, "rules");
            }
          }
        }
        // The guesses are written over once; what the user types from here on is theirs.
        if (resumeGate?.page === onPage.number) resumeGate.page = -1;
        yield { kind: "CONTINUE" };

        // ---- diagnostics and review report ----
        const pageHeld = await readPageAnswers(page, signal, [...done].flatMap(([key, d]) => {
          if (d.outcome !== "ALREADY_FILLED" || d.field.eeoSection || isEeoLabel(d.field.label) || d.field.kind === "file" || isCodeField(d.field) || d.field.maxLength === 1) return [];
          return [{ field: d.field, ruled: ruledFilled.get(key) ?? { kind: "SKIP" as const } }];
        }));
        for (const [key, d] of done) {
          const seen = `${onPage.id}:${key}`;
          if (reported.has(seen)) continue;
          reported.add(seen);
          counts[d.outcome] = (counts[d.outcome] ?? 0) + 1;
          // A page seen again adds nothing, except that the user filled what was left to them.
          if (revisiting && reportedLabels.has(d.field.label)) {
            if (d.outcome === "ALREADY_FILLED" && openLabels.has(d.field.label)) {
              openLabels.delete(d.field.label);
              report?.(reportEntry({ label: d.field.label, kind: d.field.kind, required: d.field.required, outcome: "FILLED", source: "you" }));
            }
            continue;
          }
          reportedLabels.add(d.field.label);
          if (d.field.required && !FILLED_OUTCOMES.has(d.outcome)) openLabels.add(d.field.label);
          const pastId = d.outcome === "FILLED" ? fromPast.get(key) : undefined;
          if (pastId) ctx.learned?.used(pastId);
          log("generic.field", { label: labelForLog(d.field.label), kind: d.field.kind, required: d.field.required, filled: FILLED_OUTCOMES.has(d.outcome), outcome: d.outcome, source: d.source, ...(d.outcome.startsWith("DEGRADED:") && (causes.has(key) || d.outcome === "DEGRADED:NO_OPTION") ? { cause: causes.get(key) ?? "NO_MATCH" } : {}), ...(d.outcome === "DEGRADED:NO_OPTION" ? offeredForLog(d.field, offered.get(key)) : {}) });
          // The model's answers were reported as they stuck.
          if (report && d.outcome !== "AI_ANSWERED" && !d.outcome.startsWith("COVER_")) {
            report(reportEntry({
              label: d.field.label, help: d.field.help, kind: d.field.kind, required: d.field.required, ...reviewOf(d),
              ...(onPage.signed.has(key) ? { signed: true } : {}),
              ...(d.outcome === "FILLED" && flagOf(results.get(key)) ? { flag: flagOf(results.get(key)) } : {}),
              intent: d.outcome === "FILLED" && viaIntent.has(key) && !fromPast.has(key),
              note: FILLED_OUTCOMES.has(d.outcome) ? undefined : (children.get(key)?.note ?? (unknownToUs.has(key) ? UNKNOWN_ABOUT_YOU : undefined)),
              // Kept with a degree left open, so it can say why even when the run is parked at once.
              ...(!FILLED_OUTCOMES.has(d.outcome) && isOpenDegreeChoice(d.field.label, d.field.options) ? { options: d.field.options } : {}),
              matched: d.outcome === "FILLED" && matchedKeys.has(key) ? "equivalence" : undefined,
              ...(d.outcome === "ALREADY_FILLED" ? pageReport(pageHeld.get(d.field.selector)) : {}),
              ...(d.outcome === "FILLED" ? receiptFrom(readAs.get(key), closestTo.get(key)) : {}),
            }));
          }
          if (!d.field.eeoSection && !isEeoLabel(d.field.label)) {
            await ctx.snapshot?.({
              selector: d.field.selector, label: d.field.label, kind: d.field.kind, outcome: d.outcome, required: d.field.required,
              entry: d.field.entry !== undefined, widget: d.field.widget, cause: causes.get(key), list: actor.lists.of(d.field.selector),
            });
          }
        }

        // ---------- move on ----------
        const filledOn = new Set(s.fields.map((f) => normalizeLabel(f.label)));
        s = await scan(page, true);
        // The page was replaced while it was being filled: what was decided belongs to the old one. Look again.
        const replaced = bareUrl(page.url(), "origin") !== bareUrl(here, "origin") || (filledOn.size > 0 && !s.fields.some((f) => filledOn.has(normalizeLabel(f.label))));
        if (replaced) {
          step(pageState, actions, "none", "moved");
          continue;
        }
        signs = addSigns(signs, s.fields);
        if ([...done.values()].some((d) => d.outcome === "RESUME_UPLOADED")) signs = { ...signs, named: true };
        onPage.keys = new Set(s.fields.map(keyOf));
        if (needHuman.size > 0) log("generic.needs_human_fields", { count: needHuman.size });

        // Another entry of the profile to add, or a tab the model asked for.
        const clickAid = modelClick?.aid;
        const wanted = clickAid ? s.controls.find((c) => c.aid === clickAid) : undefined;
        const add = find(s, "add");
        const other = add ?? (wanted && ["tab", "add"].includes(classify(s, wanted) ?? "") ? wanted : undefined);
        const otherKind = other ? classify(s, other) : null;
        if (wanted && classify(s, wanted) === null) log("agent.refused", { type: "click" });
        if (modelClick && !wanted) log("agent.refused", { type: "click" });
        if (other && otherKind && !other.href && !(otherKind === "tab" && used.has(`tab:${here}`))) {
          used.add(`tab:${here}`);
          const section = otherKind === "add" ? addSection(other) : null;
          if (section) {
            added[section] += 1;
            // Workday's panels are told apart by the rules; elsewhere the new fields are the model's.
            if (!s.entries && !s.panels?.[section]) addedFields = new Set(onPage.keys);
          }
          step(pageState, actions, otherKind, (await press(other)) ? "clicked" : "click_failed");
          continue;
        }

        if (pageState === "login_required" && !loginHandedOff) {
          loginHandedOff = true;
          step(pageState, actions, "none", "handoff");
          yield human("LOGIN_REQUIRED", accountMessage(page.url()), async (p) => !movedOn({ url: here, keys: onPage.keys }, await scan(p, false), p.url()));
          continue;
        }

        // A password box: its button would open or create an account, so that step is the human's, then the loop goes on.
        if (s.password && passwordAsks < 2) {
          passwordAsks += 1;
          step("login_required", actions, "none", "handoff");
          yield human("LOGIN_REQUIRED", s.newPassword && filledAny ? MSG.setPassword : accountMessage(page.url()), async (p) => !(await scan(p, false)).password);
          continue;
        }

        // More panels than the profile has jobs or schools: the resume parser's. Nothing is deleted; the user looks.
        const history = profile.answers.history;
        const extra = s.entries && history ? Math.max(0, s.entries.experience - history.work.length) + Math.max(0, s.entries.education - history.education.length) : 0;
        const left = [...needHuman.values()].map((f) => labelForLog(f.label));
        const extraNote = extra > 0 ? `Workday read ${extra} more work or education entr${extra === 1 ? "y" : "ies"} from your resume than your profile has: check or delete. ` : "";
        if (left.length > 0 || extraNote) deferred.set(onPage.number, { labels: [...new Set(left)], note: extraNote, heading: s.fields[0]?.section ?? "" });
        else deferred.delete(onPage.number);
        unfinished = deferred.size > 0;
        logWorkdayPage(s, onPage, needHuman.size + extra);

        let next = find(s, "next");
        // A way on the reader did not list: the model may point at it, classifyClick still decides.
        if (!next && ctx.eyes && !s.reviewPage && !s.password && !s.controls.some(isSubmitControl) && s.fields.length > 0) {
          const seen = await ctx.eyes.wayOn();
          if (seen && !isSubmitControl(seen) && classify(s, seen) === "next") next = seen;
          else if (seen) log("agent.refused", { type: "click" });
        }
        // A way on that is there but disabled, with nothing required left: say why, or wait for the user's tick.
        const greyed = !next && !s.reviewPage && !s.password && !s.controls.some(isSubmitControl)
          ? s.controls.find((c) => c.disabled && classify(s, { ...c, disabled: false }) === "next")
          : undefined;
        if (greyed && needHuman.size === 0 && requiredEmpty(s.fields).length === 0) {
          let now = s;
          // Some sites enable it a moment after the last field.
          for (let i = 0; i < 4 && !find(now, "next"); i++) {
            signal.throwIfAborted();
            await sleep(pollMs);
            now = await scan(page, false);
          }
          if (!find(now, "next")) {
            reachHandoff();
            const before = { url: here, keys: onPage.keys };
            const onward = async (p: PageLike) => {
              const later = await scan(p, false);
              return movedOn(before, later, p.url()) || find(later, "next") !== undefined;
            };
            step(pageState, actions, "none", "handoff");
            yield now.challenge ? human("CAPTCHA", CAPTCHA_NEXT_MESSAGE, onward) : human("UNKNOWN_FIELD", greyedButtonMessage(greyed.text), onward);
          }
          continue;
        }
        // The page to review (or a password box that will not go away): nothing more is clicked.
        // The model's "final review" does not stand against a Next with nothing to send beside it.
        if (!next || s.reviewPage || s.password || (pageState === "final_review" && s.controls.some(isSubmitControl))) {
          // A Next that would not be pressed, or a dialog still up, is never followed by "done".
          if ((nextFailed || blocksThePage(s.dialog)) && !s.reviewPage && !s.controls.some(isSubmitControl)) {
            step("error", actions, "none", "stuck");
            unfinished = true;
            cappedOut = false;
            break;
          }
          step("final_review", actions, "none", "done");
          cappedOut = false;
          atReview = !s.password;
          break;
        }
        const signature = shapeOf(here, s.fields);
        onPage.shape = signature;
        const before = { url: here, keys: onPage.keys, shape: signature, empty: requiredEmpty(s.fields) };
        /** The one list of what is left, asked where the site will not go on without it. */
        const stopHere = async (): Promise<StepResult> => {
          onPage.askedHuman = true;
          step(pageState, actions, "none", "handoff");
          const entries = [...deferred].sort(([x], [y]) => x - y);
          for (const f of needHuman.values()) asked.add(proofLabel(f.label));
          const total = entries.reduce((sum, [, d]) => sum + d.labels.length, 0);
          const earlier = entries.reduce((sum, [page, d]) => sum + (page === onPage.number ? 0 : d.labels.length), 0);
          const later = (await ctx.upcoming?.())?.filter((label) => !seenLabels.has(label)).length ?? 0;
          const list = earlier > 0 ? pageList(entries) : `${entries.flatMap(([, d]) => d.labels).join("; ")}.`;
          const count = earlier > 0 ? `${total} field(s) left empty (${earlier} on earlier pages)` : `${total} field(s) left empty`;
          const ask = total > 0 ? `Fill in the ${count}, then press I'm done, resume. Needed: ${list}` : "Then press I'm done, resume.";
          const notes = entries.map(([, d]) => d.note).join("");
          const detail = `${notes}${ask}${earlier > 0 ? " Use the site's Back button for earlier pages." : ""}`.slice(0, 1400);
          // Resolved only once a page not seen before shows: a half-typed answer, or going back, must not start the agent.
          return human("UNKNOWN_FIELD", later > 0 ? `${detail} ${later} more expected on later pages.` : detail, async (p) => {
            const now = await scan(p, false);
            return movedOn(before, now, p.url()) && findPage(p.url(), now.fields.map((f) => f.label)) === 0;
          });
        };
        const needs = needHuman.size > 0 || extra > 0;
        /** The user went on past this page themselves: the site accepted it, so nothing is owed there. */
        const leftBehind = async (): Promise<void> => {
          if (movedOn(before, await scan(page, false), page.url())) deferred.delete(onPage.number);
          unfinished = deferred.size > 0;
        };
        // "Next" is not tried first beside a button that sends the application, nor over entries the parser made up
        // (they are not missing answers but wrong ones).
        if (needs && !onPage.askedHuman && (extra > 0 || s.controls.some(isSubmitControl))) {
          yield await stopHere();
          onPage.reloaded = false;
          await leftBehind();
          continue;
        }

        if (next.href && !followable(next.href, here)) {
          step(pageState, actions, "none", "external_link");
          cappedOut = false;
          break;
        }
        const filledNames = [...fieldNames(s.fields.filter((f) => f.filled)).map((name, i, all) => `${name}#${all.slice(0, i).filter((x) => x === name).length}`), `rewritten#${onPage.reformatted.size}`, `errors#${onPage.fedErrors}`];
        const earlierPress = presses.get(signature);
        // Not pressed, it is treated as a page that stayed: the errors, the one question, then the end.
        const spent = earlierPress !== undefined && (earlierPress.n >= 2 || filledNames.every((name) => earlierPress.filled.has(name)));
        if (!spent) presses.set(signature, { n: (earlierPress?.n ?? 0) + 1, filled: new Set([...(earlierPress?.filled ?? []), ...filledNames]) });
        // This page's own check, as it is left behind; it counts only if Next gets us past it.
        let leaving: { proof: PageProof; shot: Buffer | null } | null = null;
        if (!spent && formPages.has(onPage.number)) {
          // Messages from a refused earlier try are moot if Next accepts the page now.
          const accepted = async (p: PageLike) => (await proofRead(p)).map((f) => ({ ...f, invalid: false }));
          const checkedPage = await checkForm(page, { ...source, read: accepted, earlier: undefined, accepted: true }, proofDeps, true);
          const [proof] = checkedPage.result.pages.filter((x) => x.page === onPage.number);
          if (proof && !checkedPage.result.problems.includes("UNCHECKED")) {
            const shot = committed.size < 5 ? ((await ctx.proofShot?.(page, checkedPage.cover)) ?? null) : null;
            leaving = { proof, shot };
          }
        }
        // With a send control there and nothing required left, a "Next" that does not take a click is not waited for.
        const hasty = !needs && requiredEmpty(s.fields).length === 0 && s.controls.some(isSubmitControl);
        const pressed = spent ? false : next.href ? (await open(next.href), true) : await press(next, hasty ? 3_000 : undefined);
        let after = await scan(page, false);
        for (let i = 0; i < Math.ceil(formWaitMs / pollMs) && pressed && !movedOn(before, after, page.url()) && after.errors.length === 0; i++) {
          signal.throwIfAborted();
          await sleep(pollMs);
          after = await scan(page, false);
        }
        if (!spent && !next.href && !pressed) {
          // The "Next" that could not be pressed stands beside the button that sends it, and nothing is left: review.
          if (!needs && requiredEmpty(after.fields).length === 0 && after.controls.some(isSubmitControl) && !movedOn(before, after, page.url())) {
            step("final_review", actions, "none", "done");
            cappedOut = false;
            atReview = !after.password;
            break;
          }
          nextFailed = true;
        }
        // A dialog came up instead of the next page: it is looked at first (above), whatever else seems to have changed.
        if (!spent && (offersToSendCode(after.dialog) || (blocksThePage(after.dialog) && !after.controls.some((c) => c.overlay && classify(after, c) !== null)))) {
          step(pageState, actions, "next", "dialog");
          continue;
        }
        // A click that lost the page to its own navigation, or a page that moved by itself: the new one says so.
        if (!spent && movedOn(before, after, page.url())) {
          step(pageState, actions, "next", "moved");
          nextFailed = false;
          if (leaving) committed.set(onPage.number, leaving);
          if (left.length > 0) {
            const count = [...deferred.values()].reduce((sum, d) => sum + d.labels.length, 0);
            log("agent.deferred", { count });
            ctx.note?.(`Carried on with ${count} field(s) left for you`);
          }
          continue;
        }
        const rewritten = await reformat(after.errors);
        if (rewritten > 0) {
          log("agent.selfcheck", { checked: 0, refilled: 0, reformatted: rewritten });
          step("error", actions, "next", "reformatted");
          continue;
        }
        // The site named a field: it is written once more from the saved answer and Next tried again.
        let retried = 0;
        for (const f of after.fields.filter(complainedAbout)) {
          const key = keyOf(f);
          if (onPage.retried.has(key) || f.kind === "file" || f.entry || f.eeoSection || children.has(key)) continue;
          onPage.retried.add(key);
          const result = results.get(key) ?? mapGeneric(f, ctx, false);
          if (result.kind !== "VALUE") continue;
          try {
            await apply(f, result);
            retried += 1;
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
          }
        }
        if (retried > 0) {
          presses.delete(signature);
          log("agent.retry_rejected", { count: retried });
          step("error", actions, "next", "retried");
          continue;
        }
        if (needs && !onPage.askedHuman) {
          yield await stopHere();
          // Answers saved during this wait count on the next look at the page.
          onPage.reloaded = false;
          await leftBehind();
          nextFailed = false;
          continue;
        }
        // The page stayed: tell the model what the site said once, then the human once.
        if (!onPage.fedErrors && after.errors.length > 0) {
          onPage.fedErrors = true;
          for (const f of after.fields) if (f.invalid || !f.filled) onPage.attempted.delete(keyOf(f));
          step("error", actions, "next", "rejected");
          continue;
        }
        if (!onPage.rejected) {
          onPage.rejected = true;
          step("error", actions, "next", "handoff");
          const first = onPage.number === 1;
          if (first) log("agent.stuck", { code: "STUCK_FIRST_PAGE", fields: after.fields.length, shadowHosts: after.shadowHosts ?? 0, iframes: after.iframes.length });
          const named = siteErrors(after.fields);
          const asked = human("UNKNOWN_FIELD", named ? `${MSG.rejected} ${named}` : MSG.rejected, async (p) => movedOn(before, await scan(p, false), p.url()));
          yield first ? { ...asked, code: "STUCK_FIRST_PAGE" as const } : asked;
          nextFailed = false;
          continue;
        }
        step("error", actions, "next", "stuck");
        unfinished = true;
        cappedOut = false;
        break;
      }

      // ---------- everything left, asked once ----------
      const last = await scan(page, false);
      const onScreen = new Set(last.fields.map((f) => labelForLog(f.label)));
      // Not the user's to fill: a follow-up to a "no", and a resume parser's own box beside the real upload.
      const moot = (f: GenericField) => mootFollowUp(f.label, profile.answers) || dayMayBeBlank(f) || (f.kind === "file" && isParserUpload(f) && !isResumeField(f, last.fields));
      const waiting = last.fields.filter((f) => f.required && !f.filled && !moot(f)).map(keyOf);
      const here = [...new Set(last.fields.filter((f) => waiting.includes(keyOf(f))).map((f) => labelForLog(f.label)))];
      const earlier = [...deferred].sort(([x], [y]) => x - y).filter(([, d]) => d.labels.every((l) => !onScreen.has(l)));
      const earlierCount = earlier.reduce((sum, [, d]) => sum + d.labels.length, 0);
      if (!askedAtEnd && (earlier.length > 0 || (here.length > 0 && unfinished && !cappedOut))) {
        askedAtEnd = true;
        for (const f of last.fields) if (waiting.includes(keyOf(f))) asked.add(proofLabel(f.label));
        const total = here.length + earlierCount;
        const needed =
          earlierCount > 0
            ? `${pageList(earlier)}${here.length > 0 ? ` This page: ${here.join("; ")}.` : ""}`
            : `${here.join("; ")}.`;
        const ask = total > 0 ? `Fill in the ${total} field(s) left empty${earlierCount > 0 ? ` (${earlierCount} on earlier pages)` : ""}. Needed: ${needed}` : "";
        const detail = `${earlier.map(([, d]) => d.note).join("")}${ask}${earlierCount > 0 ? " Use the site's Back button, then press I'm done, resume." : ""}`;
        yield human("UNKNOWN_FIELD", detail.slice(0, 1500), async (p) => {
          // Fields on other pages cannot be seen from here: then only the user can say they are done.
          if (earlier.length > 0) return false;
          const now = new Map((await scan(p, false)).fields.map((f) => [keyOf(f), f]));
          return waiting.every((k) => now.get(k)?.filled !== false);
        });
        if (await confirmationShown(page)) {
          yield { kind: "SUBMITTED" };
          return;
        }
        if (earlier.length > 0 && atReview) {
          // Walk back and forward once more to see what they filled. Without a way back it stays theirs to check.
          returning = true;
          revisiting = true;
          cappedOut = true;
          atReview = false;
          used.clear();
          memory = newPage(memory.id);
          continue walk;
        }
      }
      break;
      }

      // ---------- the human reviews and submits ----------
      slot.done();
      log("generic.summary", counts);
      log("agent.summary", { steps: n, ai_answers: aiLabels.length, capped: cappedOut });
      if (sawCaptcha) log("generic.captcha", { present: true });
      const stillEmpty = pageList([...deferred].sort(([x], [y]) => x - y));
      const limit = ai?.usage().capped;
      const detail = [
        cappedOut ? MSG.stepCap : unfinished ? MSG.partly : MSG.done,
        unfinished && stillEmpty ? `Left empty: ${stillEmpty}` : "",
        limit ? AI_LIMIT_WORDS[limit] : "",
        aiLabels.length > 0 ? `AI drafted ${aiLabels.length} answer(s): ${aiLabels.join("; ")}.` : "",
        sawCaptcha ? MSG.captcha.trim() : "",
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 1500);
      /**
       * Whether "the form is filled" would be untrue (domain/ready-check.ts): a dialog over the page, nothing filled, a
       * Next still to press, or nothing that would send it. `userHadIt`: what the user filled counts from then on.
       */
      const notReady = (end: PageScan, userHadIt: boolean): boolean => {
        if (blocksThePage(end.dialog) || offersToSendCode(end.dialog)) return true;
        if (!filledAny && !(userHadIt && (userFilled || end.reviewPage || end.fields.some((f) => f.filled)))) return true;
        // No name or resume anywhere, or just an email box: a search, a sign-up or a sign-in step, not an application.
        if (!isApplication(addSigns(signs, end.fields)) && !end.reviewPage) return true;
        if (end.reviewPage || end.controls.some(isSubmitControl)) return false;
        return find(end, "next") !== undefined || (nextFailed && !userHadIt) || !end.controls.some((c) => canSend(c, end));
      };
      // No cap here: each turn takes a tap of the user's, and the wait clocks bound it. A finished form is never failed.
      for (let i = 0; ; i++) {
        signal.throwIfAborted();
        // Only after a human had the page can a confirmation mean the application went in.
        if (i > 0 && (await confirmationShown(page))) {
          yield { kind: "SUBMITTED" };
          return;
        }
        // "Ready" needs something filled, nothing in the way and a way to send it (or the site's review page).
        const end = await scan(page, false);
        if (handedOver && end.fields.some((f) => f.filled)) userFilled = true;
        if (notReady(end, handedOver)) {
          const ready = async (p: PageLike) => (await confirmationShown(p)) || !notReady(await scan(p, false), true);
          if (offersToSendCode(end.dialog) && !asksForCode(end)) {
            yield human("LOGIN_REQUIRED", SEND_CODE_MESSAGE, async (p) => !offersToSendCode((await scan(p, false)).dialog));
            continue;
          }
          const code = memory.number <= 1 ? ("STUCK_FIRST_PAGE" as const) : ("NO_FORM" as const);
          log("agent.stuck", { code, fields: end.fields.length, controls: end.controls.length });
          const why = end.dialog && blocksThePage(end.dialog) ? dialogMessage(end.dialog.heading) : cappedOut || unfinished ? detail : MSG.notReady;
          yield { ...human("UNKNOWN_FIELD", why, ready), code };
          continue;
        }
        // A field left empty on an earlier page was already put to the user (or cannot be reached from here).
        for (const c of committed.values()) for (const u of c.proof.unproven) asked.add(u.label);
        const pictures = [...committed].sort(([x], [y]) => x - y).flatMap(([number, c]) => (number !== memory.number && c.shot ? [c.shot] : []));
        const proof = yield* proveBeforeReady({ page, source, ...proofDeps, report: ctx.report, asked, pictures });
        // The user was asked about a field: the page is looked at afresh.
        if (proof.askedUser) continue;
        // A field the site is complaining about is never "all filled".
        const named = siteErrors(end.fields);
        // A box to tick beside a finished form: the last step is the user's, said as such.
        const told = end.challenge && detail.startsWith(MSG.done) ? `${MSG.robot}${detail.slice(MSG.done.length).replace(MSG.captcha.trim(), "").trimEnd()}` : detail;
        yield {
          kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof, isResolved: confirmationShown,
          detail: named ? `${named} Fix it before you submit. ${detail === MSG.done || detail.startsWith(MSG.done) ? detail.slice(MSG.done.length).trim() : detail}`.trim().slice(0, 1500) : told,
          ...(atReview && !unfinished && filledAny && !named ? { submit: { ats: "generic" as const, recheck: async (p: PageLike) => withValues(p, (await scan(p, false)).fields) } } : {}),
        };
      }
  }
}

const flagOf = (result: MappingResult | undefined) => (result?.kind === "VALUE" ? result.flag : undefined);

/** What the review screen says about one field. */
function reviewOf(d: Done): { outcome: FillOutcome; source: FillSource; value?: string | readonly string[] } {
  const eeo = d.source === "eeo" || d.field.eeoSection === true || isEeoLabel(d.field.label);
  const source = (s: FillSource): FillSource => (eeo ? "eeo" : s);
  if (d.outcome === "ALREADY_FILLED") return { outcome: "FILLED", source: source("page") };
  if (d.outcome === "FILLED" || d.outcome === "RESUME_UPLOADED") {
    return { outcome: "FILLED", source: source(d.source === "resume" ? "profile" : d.source === "past" ? "past_answer" : ruleSource(d.field.label)), ...(d.value !== undefined && !eeo ? { value: d.value } : {}) };
  }
  if (d.outcome.startsWith("DEGRADED:")) return { outcome: "FAILED", source: source("none") };
  return { outcome: unfilledOutcome(d.field.required), source: source("none") };
}
