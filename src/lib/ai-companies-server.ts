import "server-only";
import { aiCompanies, otherRecipients, type AiCompany, type LeavesServer } from "@/domain/your-data";
import { env } from "./env";
import { loadResetMail } from "./reset-mail";

type Source = Record<string, string | undefined>;

const set = (source: Source, name: string) => Boolean(source[name]?.trim());

/** Which AI companies this server is set up to use. Only whether a key is there is read, never the key. */
export function configuredAi(source: Source = process.env): AiCompany[] {
  return aiCompanies({
    groq: set(source, "GROQ_API_KEY"), gemini: set(source, "GEMINI_API_KEY"), openrouter: set(source, "OPENROUTER_API_KEY"),
    anthropic: set(source, "ANTHROPIC_API_KEY"), ownModel: set(source, "OLLAMA_MODEL"),
  });
}

export function recipients(mailConnected: boolean, source: Source = process.env): LeavesServer[] {
  return otherRecipients({
    fieldPictures: set(source, "GEMINI_API_KEY") && source.VISION_HELP?.trim() !== "false",
    jobReader: env.JOB_POSTING_FETCH,
    mailConnected,
    resetMail: loadResetMail(source) !== null,
  });
}
