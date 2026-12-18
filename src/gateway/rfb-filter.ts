import { Transform, type TransformCallback } from "node:stream";

/** Thrown (as a stream error) when a client message violates policy. `code` is used as the WebSocket close code. */
export class RfbPolicyError extends Error {
  constructor(message: string, readonly code = 4002) {
    super(message);
    this.name = "RfbPolicyError";
  }
}

export type FilterMode = "VIEW" | "CONTROL";

export interface RfbFilterOptions {
  /** Effective mode, evaluated per message. CONTROL input is only forwarded while this returns "CONTROL". */
  getMode: () => FilterMode;
  /** Called whenever an input message is forwarded (used for idle tracking). */
  onInputForwarded?: () => void;
  /**
   * If set, policy violations are reported here instead of erroring the stream (an erroring stream makes the
   * surrounding pipeline terminate the socket, losing the WebSocket close code). All further input is discarded.
   */
  onViolation?: (err: RfbPolicyError) => void;
}

const VERSION = Buffer.from("RFB 003.008\n", "latin1");
const MAX_CUT_TEXT = 1024 * 1024;
const MAX_FENCE_PAYLOAD = 64;
const MAX_PENDING = 2 * 1024 * 1024;

type Phase = "VERSION" | "SECURITY" | "CLIENT_INIT" | "MESSAGES";

/** Input-bearing message types, dropped unless the session is effectively CONTROL. */
const INPUT_TYPES = new Set([4, 5, 6, 251, 255]);

/**
 * Filters the client->server half of an RFB 3.8 connection (security type None, as offered by x11vnc -nopw behind
 * token-gated websockify). Fail-closed: anything it does not recognize closes the connection.
 * Handles messages split across arbitrary chunk boundaries.
 */
export class RfbClientFilter extends Transform {
  private buf: Buffer = Buffer.alloc(0);
  private phase: Phase = "VERSION";
  private dead = false;

  constructor(private readonly opts: RfbFilterOptions) {
    super();
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    if (this.dead) return cb();
    try {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      if (this.buf.length > MAX_PENDING) throw new RfbPolicyError("client buffer too large", 4003);
      this.drain();
      cb();
    } catch (e) {
      if (this.opts.onViolation && e instanceof RfbPolicyError) {
        this.dead = true;
        this.buf = Buffer.alloc(0);
        this.opts.onViolation(e);
        return cb();
      }
      cb(e as Error);
    }
  }

  private drain(): void {
    for (;;) {
      if (this.phase === "VERSION") {
        if (this.buf.length < VERSION.length) return;
        if (!this.buf.subarray(0, VERSION.length).equals(VERSION)) throw new RfbPolicyError("unsupported RFB version", 4004);
        this.push(this.consume(VERSION.length));
        this.phase = "SECURITY";
      } else if (this.phase === "SECURITY") {
        if (this.buf.length < 1) return;
        if (this.buf[0] !== 1) throw new RfbPolicyError("unsupported security type", 4005);
        this.push(this.consume(1));
        this.phase = "CLIENT_INIT";
      } else if (this.phase === "CLIENT_INIT") {
        if (this.buf.length < 1) return;
        this.consume(1);
        this.push(Buffer.from([1])); // always shared, so multiple viewers never disconnect each other
        this.phase = "MESSAGES";
      } else {
        const size = this.messageSize();
        if (size === null || this.buf.length < size) return;
        const msg = this.consume(size);
        this.emitMessage(msg);
      }
    }
  }

  /** Returns total size of the next message, or null if more bytes are needed to know. Throws on unknown types. */
  private messageSize(): number | null {
    const b = this.buf;
    if (b.length < 1) return null;
    switch (b[0]) {
      case 0: return 20; // SetPixelFormat
      case 2: // SetEncodings
        return b.length < 4 ? null : 4 + 4 * b.readUInt16BE(2);
      case 3: return 10; // FramebufferUpdateRequest
      case 4: return 8; // KeyEvent
      case 5: return 6; // PointerEvent
      case 6: { // ClientCutText (negative length = extended clipboard, payload is abs(len))
        if (b.length < 8) return null;
        const len = Math.abs(b.readInt32BE(4));
        if (len > MAX_CUT_TEXT) throw new RfbPolicyError("clipboard too large", 4006);
        return 8 + len;
      }
      case 150: return 10; // EnableContinuousUpdates
      case 248: { // Fence
        if (b.length < 9) return null;
        const len = b[8];
        if (len > MAX_FENCE_PAYLOAD) throw new RfbPolicyError("fence payload too large", 4006);
        return 9 + len;
      }
      case 251: // SetDesktopSize
        return b.length < 8 ? null : 8 + 16 * b[6];
      case 255: { // QEMU extended messages: only extended key event (submessage 0)
        if (b.length < 2) return null;
        if (b[1] !== 0) throw new RfbPolicyError("unsupported QEMU message", 4002);
        return 12;
      }
      default:
        throw new RfbPolicyError(`unsupported client message type ${b[0]}`, 4002);
    }
  }

  private emitMessage(msg: Buffer): void {
    const type = msg[0];
    if (INPUT_TYPES.has(type)) {
      if (this.opts.getMode() !== "CONTROL") return; // view-only: silently drop
      this.opts.onInputForwarded?.();
    }
    this.push(msg);
  }

  private consume(n: number): Buffer {
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
}
