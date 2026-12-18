import { describe, expect, it } from "vitest";
import { RfbClientFilter, RfbPolicyError, type FilterMode } from "./rfb-filter";

const hello = Buffer.concat([Buffer.from("RFB 003.008\n", "latin1"), Buffer.from([1]), Buffer.from([0])]);
const key = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]);
const pointer = Buffer.from([5, 1, 0, 10, 0, 10]);
const fbReq = Buffer.from([3, 1, 0, 0, 0, 0, 5, 0, 5, 0]);
const setEnc = Buffer.from([2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 1]); // 2 encodings
const cut = (text: string) => { const t = Buffer.from(text); const h = Buffer.alloc(8); h[0] = 6; h.writeInt32BE(t.length, 4); return Buffer.concat([h, t]); };
const fence = Buffer.from([248, 0, 0, 0, 0, 0, 0, 1, 2, 0xaa, 0xbb]);

function run(chunks: Buffer[], mode: FilterMode = "VIEW") {
  return new Promise<{ out: Buffer; error?: RfbPolicyError }>((resolve) => {
    const out: Buffer[] = [];
    const f = new RfbClientFilter({ getMode: () => mode });
    f.on("data", (d) => out.push(d));
    f.on("error", (e) => resolve({ out: Buffer.concat(out), error: e as RfbPolicyError }));
    f.on("end", () => resolve({ out: Buffer.concat(out) }));
    for (const c of chunks) f.write(c);
    f.end();
  });
}
const split = (b: Buffer, sizes: number[]) => { const out: Buffer[] = []; let i = 0; for (const s of sizes) { if (i >= b.length) break; out.push(b.subarray(i, i + s)); i += s; } if (i < b.length) out.push(b.subarray(i)); return out; };
function lcg(seed: number) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32; }

describe("RfbClientFilter", () => {
  it("VIEW forwards the handshake and safe messages but drops input", async () => {
    const { out } = await run([Buffer.concat([hello, setEnc, fbReq, key, pointer, cut("secret"), fence])]);
    expect(out.equals(Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([1]), setEnc, fbReq, fence]))).toBe(true);
  });
  it("CONTROL forwards input messages", async () => {
    const { out } = await run([Buffer.concat([hello, key, pointer, cut("hi")])], "CONTROL");
    expect(out.subarray(14).equals(Buffer.concat([key, pointer, cut("hi")]))).toBe(true);
  });
  it("rewrites ClientInit to shared", async () => {
    const { out } = await run([Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([0])])]);
    expect(out[out.length - 1]).toBe(1);
  });
  it("gives identical output regardless of chunk boundaries (fuzz)", async () => {
    const stream = Buffer.concat([hello, setEnc, fbReq, key, pointer, cut("clipboard text"), fence, pointer, fbReq]);
    const expected = (await run([stream], "CONTROL")).out;
    const rnd = lcg(42);
    for (let i = 0; i < 200; i++) {
      const sizes = Array.from({ length: 60 }, () => 1 + Math.floor(rnd() * 9));
      const r = await run(split(stream, sizes), "CONTROL");
      expect(r.error).toBeUndefined();
      expect(r.out.equals(expected)).toBe(true);
    }
  });
  it("mode is evaluated per message", async () => {
    let mode: FilterMode = "VIEW";
    const out: Buffer[] = [];
    const f = new RfbClientFilter({ getMode: () => mode });
    f.on("data", (d) => out.push(d));
    f.write(hello);
    f.write(pointer); // dropped
    mode = "CONTROL";
    f.write(pointer); // forwarded
    await new Promise((r) => setImmediate(r));
    expect(Buffer.concat(out).subarray(14).equals(pointer)).toBe(true);
  });
  it("reports forwarded input for idle tracking", async () => {
    let n = 0;
    const f = new RfbClientFilter({ getMode: () => "CONTROL", onInputForwarded: () => n++ });
    f.on("data", () => {});
    f.write(Buffer.concat([hello, key, fbReq, pointer]));
    await new Promise((r) => setImmediate(r));
    expect(n).toBe(2);
  });
  it.each([
    ["wrong version", Buffer.from("RFB 003.003\n"), 4004],
    ["non-None security type", Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([2])]), 4005],
    ["unknown message type", Buffer.concat([hello, Buffer.from([99])]), 4002],
    ["XVP message", Buffer.concat([hello, Buffer.from([250, 0, 1, 2])]), 4002],
    ["GII message", Buffer.concat([hello, Buffer.from([253, 0, 0, 0])]), 4002],
    ["unknown QEMU submessage", Buffer.concat([hello, Buffer.from([255, 9])]), 4002],
    ["oversized clipboard", Buffer.concat([hello, (() => { const h = Buffer.alloc(8); h[0] = 6; h.writeInt32BE(2 * 1024 * 1024, 4); return h; })()]), 4006],
    ["oversized fence payload", Buffer.concat([hello, Buffer.from([248, 0, 0, 0, 0, 0, 0, 0, 200])]), 4006],
  ])("closes on %s", async (_n, bytes, code) => {
    const r = await run([bytes]);
    expect(r.error).toBeInstanceOf(RfbPolicyError);
    expect(r.error?.code).toBe(code);
  });
  it("handles extended clipboard (negative length) by size, dropping it in VIEW", async () => {
    const h = Buffer.alloc(8); h[0] = 6; h.writeInt32BE(-4, 4);
    const ext = Buffer.concat([h, Buffer.from([1, 2, 3, 4])]);
    const view = await run([Buffer.concat([hello, ext, fbReq])]);
    expect(view.out.subarray(14).equals(fbReq)).toBe(true);
  });
  it("SetDesktopSize and QEMU key events are input and dropped in VIEW", async () => {
    const dsz = Buffer.concat([Buffer.from([251, 0, 5, 0, 3, 0, 1, 0]), Buffer.alloc(16)]);
    const qemu = Buffer.concat([Buffer.from([255, 0]), Buffer.alloc(10)]);
    const r = await run([Buffer.concat([hello, dsz, qemu, fbReq])]);
    expect(r.out.subarray(14).equals(fbReq)).toBe(true);
  });
});
