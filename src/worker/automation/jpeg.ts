/**
 * A small baseline JPEG writer (4:4:4), for the one picture that has to be painted over before it is stored
 * (proof-picture.ts). Huffman tables are built from fixed code lengths and written into the file, so nothing here
 * depends on a decoder knowing them.
 */
import type { Bitmap } from "@/domain/visual-check";

const N = 8;
/** Zigzag order: position in the stream -> index in the 8x8 block. */
const ZIGZAG: number[] = Array.from({ length: 64 }, (_, i) => i).sort((a, b) => {
  const [ax, ay, bx, by] = [a % N, Math.floor(a / N), b % N, Math.floor(b / N)];
  const d = ax + ay - (bx + by);
  if (d !== 0) return d;
  return (ax + ay) % 2 === 0 ? ax - bx : ay - by;
});
const COS: number[] = Array.from({ length: 64 }, (_, i) => Math.cos(((2 * (i % N) + 1) * Math.floor(i / N) * Math.PI) / 16) * (Math.floor(i / N) === 0 ? Math.SQRT1_2 : 1) * 0.5);

interface Huffman {
  lengths: number[];
  symbols: number[];
  code: Map<number, [number, number]>;
}

/** Canonical codes for symbols listed shortest first. */
function huffman(groups: ReadonlyArray<readonly [number, readonly number[]]>): Huffman {
  const lengths = new Array<number>(16).fill(0);
  const symbols: number[] = [];
  const code = new Map<number, [number, number]>();
  let next = 0;
  let bits = 0;
  for (const [length, list] of groups) {
    next <<= length - bits;
    bits = length;
    for (const s of list) {
      code.set(s, [next++, length]);
      symbols.push(s);
    }
    lengths[length - 1] = list.length;
  }
  return { lengths, symbols, code };
}

const DC = huffman([[4, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]]]);
const SHORT_AC = [0x00, 0x01, 0x02, 0x03, 0x11];
const MID_AC = [0x04, 0x21, 0x31, 0x05, 0x12, 0x41, 0xf0];
const AC = huffman([
  [4, SHORT_AC],
  [6, MID_AC],
  [11, Array.from({ length: 16 }, (_, run) => Array.from({ length: 10 }, (_, s) => (run << 4) | (s + 1))).flat().filter((s) => !SHORT_AC.includes(s) && !MID_AC.includes(s))],
]);

const quantTable = (quality: number): number[] => {
  const scale = quality < 50 ? 50 / quality : 2 - quality / 50;
  return Array.from({ length: 64 }, (_, i) => Math.max(1, Math.min(255, Math.round((12 + 6 * ((i % N) + Math.floor(i / N))) * scale))));
};

export function encodeJpeg(img: Bitmap, quality: number): Buffer {
  const out: number[] = [];
  const word = (v: number) => out.push((v >> 8) & 255, v & 255);
  const segment = (marker: number, body: number[]) => {
    out.push(0xff, marker);
    word(body.length + 2);
    out.push(...body);
  };
  const q = quantTable(quality);
  out.push(0xff, 0xd8);
  segment(0xdb, [0, ...ZIGZAG.map((i) => q[i]!)]);
  segment(0xc0, [8, img.height >> 8, img.height & 255, img.width >> 8, img.width & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
  segment(0xc4, [0x00, ...DC.lengths, ...DC.symbols]);
  segment(0xc4, [0x10, ...AC.lengths, ...AC.symbols]);
  segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]);

  let buffer = 0;
  let count = 0;
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) {
      buffer = (buffer << 1) | ((value >> i) & 1);
      if (++count === 8) {
        out.push(buffer);
        if (buffer === 0xff) out.push(0);
        buffer = 0;
        count = 0;
      }
    }
  };
  const symbol = (table: Huffman, s: number) => {
    const [code, length] = table.code.get(s)!;
    put(code, length);
  };
  const size = (v: number) => (v === 0 ? 0 : 32 - Math.clz32(Math.abs(v)));
  const amplitude = (v: number, bits: number) => put(v < 0 ? v + (1 << bits) - 1 : v, bits);

  const block = new Float64Array(64);
  const rows = new Float64Array(64);
  const coefficients = new Int32Array(64);
  const last = [0, 0, 0];
  const encode = (component: number) => {
    let flat = true;
    for (let i = 1; i < 64 && flat; i++) flat = block[i] === block[0];
    coefficients.fill(0);
    if (flat) {
      // Most of a page is one colour: only the first coefficient.
      coefficients[0] = Math.round((block[0]! * 8) / q[0]!);
    } else {
      for (let y = 0; y < N; y++)
        for (let u = 0; u < N; u++) {
          let sum = 0;
          for (let x = 0; x < N; x++) sum += block[y * N + x]! * COS[u * N + x]!;
          rows[y * N + u] = sum;
        }
      for (let v = 0; v < N; v++)
        for (let u = 0; u < N; u++) {
          let sum = 0;
          for (let y = 0; y < N; y++) sum += rows[y * N + u]! * COS[v * N + y]!;
          coefficients[v * N + u] = Math.max(-1023, Math.min(1023, Math.round(sum / q[v * N + u]!)));
        }
    }
    const difference = coefficients[0]! - last[component]!;
    last[component] = coefficients[0]!;
    symbol(DC, size(difference));
    amplitude(difference, size(difference));
    let run = 0;
    for (let i = 1; i < 64; i++) {
      const v = coefficients[ZIGZAG[i]!]!;
      if (v === 0) {
        run += 1;
        continue;
      }
      for (; run > 15; run -= 16) symbol(AC, 0xf0);
      symbol(AC, (run << 4) | size(v));
      amplitude(v, size(v));
      run = 0;
    }
    if (run > 0) symbol(AC, 0x00);
  };

  const planes = [new Float64Array(64), new Float64Array(64), new Float64Array(64)] as const;
  for (let top = 0; top < img.height; top += N)
    for (let left = 0; left < img.width; left += N) {
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const at = (Math.min(img.height - 1, top + y) * img.width + Math.min(img.width - 1, left + x)) * 4;
          const [r, g, b] = [img.data[at]!, img.data[at + 1]!, img.data[at + 2]!];
          planes[0][y * N + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          planes[1][y * N + x] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          planes[2][y * N + x] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      planes.forEach((plane, i) => {
        block.set(plane);
        encode(i);
      });
    }
  if (count > 0) put((1 << (8 - count)) - 1, 8 - count);
  out.push(0xff, 0xd9);
  return Buffer.from(out);
}
