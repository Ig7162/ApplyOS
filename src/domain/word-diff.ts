/** Word-level difference between two sentences, for highlighting what a rewrite changed. Pure. */

export interface DiffPart {
  text: string;
  changed: boolean;
}

/** Case and surrounding punctuation do not count as a change. */
const key = (word: string) => word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#%]+$/gu, "");

const words = (v: string) => v.split(/\s+/).filter(Boolean);

/** Longest common subsequence length table over the two word lists. */
function table(a: string[], b: string[]): number[][] {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  }
  return t;
}

/** Each side as runs of kept and changed words. Joining a side's `text` with spaces gives that sentence back. */
export function diffWords(before: string, after: string): { before: DiffPart[]; after: DiffPart[] } {
  const a = words(before);
  const b = words(after);
  const ak = a.map(key);
  const bk = b.map(key);
  const t = table(ak, bk);
  const left: DiffPart[] = [];
  const right: DiffPart[] = [];
  const push = (side: DiffPart[], text: string, changed: boolean) => {
    const last = side.at(-1);
    if (last && last.changed === changed) last.text += ` ${text}`;
    else side.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && ak[i] === bk[j]) {
      push(left, a[i++]!, false);
      push(right, b[j++]!, false);
    } else if (j >= b.length || (i < a.length && t[i + 1]![j]! >= t[i]![j + 1]!)) push(left, a[i++]!, true);
    else push(right, b[j++]!, true);
  }
  return { before: left, after: right };
}
