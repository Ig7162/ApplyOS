export interface PostingFetcher {
  /** Returns the page as text. Throws on any failure. The result is untrusted. */
  fetchText(readerUrl: string): Promise<string>;
}

export interface JinaFetcherOptions {
  apiKey?: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Cap on bytes read from the response, whatever the server sends. */
  maxBytes?: number;
}

const READER_HOST = "r.jina.ai";

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - received;
    // A single chunk can be larger than the cap, so cut it rather than only checking between chunks.
    const chunk = value.byteLength > room ? value.subarray(0, room) : value;
    received += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });
    if (received >= maxBytes) {
      await reader.cancel();
      break;
    }
  }
  return text + decoder.decode();
}

/**
 * Reads a page through Jina Reader. Only ever calls the fixed reader host, refuses redirects, times out, caps the body
 * and asks for a token budget so one odd page cannot be expensive. The API key is optional and never logged.
 */
export function createJinaFetcher(options: JinaFetcherOptions = {}): PostingFetcher {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBytes = options.maxBytes ?? 300_000;
  return {
    async fetchText(readerUrl) {
      if (new URL(readerUrl).hostname !== READER_HOST) throw new Error("refusing to call a host other than the reader");
      const headers: Record<string, string> = {
        "X-Return-Format": "markdown",
        "X-Token-Budget": "15000",
      };
      if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
      const response = await fetchImpl(readerUrl, {
        method: "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`reader returned ${response.status}`);
      return readCapped(response, maxBytes);
    },
  };
}
