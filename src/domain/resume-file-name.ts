/**
 * The name a resume is uploaded under: "Jane_Doe_Resume.pdf". The same for the original and a tailored one, so the name
 * never says that a resume was written for the job. Pure.
 */
const plain = (word: string): string => word.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^A-Za-z0-9-]+/g, "").replace(/^-+|-+$/g, "").slice(0, 40);
const SUFFIX_RE = /^(jr|sr|ii|iii|iv|phd|md)$/i;

/** `file` gives the extension only. A name with no Latin letters gives "Resume.pdf". */
export function resumeFileName(fullName: string, file: string): string {
  const ext = /\.(pdf|docx)$/i.exec(file)?.[1]?.toLowerCase() ?? "pdf";
  const words = fullName.trim().split(/\s+/).map(plain).filter((w) => w !== "" && !SUFFIX_RE.test(w));
  const [first] = words;
  const last = words.length > 1 ? words.at(-1) : undefined;
  return `${[first, last, "Resume"].filter(Boolean).join("_")}.${ext}`;
}
