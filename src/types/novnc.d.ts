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
    /**
     * Not public API, checked against 1.7.0 (lib/novnc-pointer.test.ts, components/live/phone-view.browser.test.ts). Pointer position in the canvas's own CSS pixels
     * (remote pixels while unscaled) and the RFB button mask. Ignored while viewOnly.
     */
    _sendMouse(x: number, y: number, mask: number): void;
  }
}
