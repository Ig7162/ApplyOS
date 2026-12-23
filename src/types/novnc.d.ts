declare module "@novnc/novnc" {
  export interface RFBOptions {
    wsProtocols?: string[];
    credentials?: { username?: string; password?: string; target?: string };
    shared?: boolean;
  }
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RFBOptions);
    viewOnly: boolean;
    scaleViewport: boolean;
    clipViewport: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    background: string;
    disconnect(): void;
    focus(): void;
    blur(): void;
    /** Without `down`, a press and a release. Ignored while viewOnly. */
    sendKey(keysym: number, code: string | null, down?: boolean): void;
  }
}
