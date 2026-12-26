/** X11 keysyms for text typed on a phone and forwarded to the live view. */
export const KEYSYM = { backspace: 0xff08, tab: 0xff09, enter: 0xff0d, control: 0xffe3, a: 0x61 } as const;

export function textToKeysyms(text: string): number[] {
  return [...text].flatMap((char) => {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\n") return [KEYSYM.enter];
    if (char === "\t") return [KEYSYM.tab];
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return [];
    // Latin-1 maps to itself; everything else uses the Unicode range.
    return [code <= 0xff ? code : 0x01000000 + code];
  });
}
