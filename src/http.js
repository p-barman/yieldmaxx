// Small fetch wrapper: retries on transient errors, never follows a redirect with credentials,
// and scrubs anything that looks like a key out of error text before it can be printed.

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/** Remove credentials from a string that may end up in a log, a report or a thrown error. */
export function redact(text) {
  return String(text)
    .replace(/\b(Bearer|Key) [A-Za-z0-9._:~+\/=-]{8,}/g, '$1 ***')
    .replace(/si_(seller|buyer)_[A-Za-z0-9_-]+/g, 'si_$1_***')
    .replace(/https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/[^\s"'<]+/g, 'https://discord.com/api/webhooks/***');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {string} url
 * @param {{method?: string, headers?: Record<string,string>, body?: unknown, retries?: number,
 *          timeoutMs?: number, fetchImpl?: typeof fetch, label?: string, raw?: boolean}} [opts]
 */
export async function request(url, opts = {}) {
  const { method = 'GET', headers = {}, body, retries = 4, timeoutMs = 60_000, fetchImpl = fetch, label = 'request', raw = false } = opts;
  const hasAuth = Object.keys(headers).some((h) => h.toLowerCase() === 'authorization');
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        method,
        headers: { 'user-agent': 'yieldmaxx', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect must never carry the caller's key to another host.
        redirect: hasAuth ? 'error' : 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return raw ? await res.text() : await res.json();
      const text = redact((await res.text()).slice(0, 300));
      if (RETRY_STATUS.has(res.status) && attempt < retries) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      throw new HttpError(`${label}: HTTP ${res.status} ${text}`, res.status);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastError = err;
      if (attempt < retries) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
    }
  }
  throw new Error(`${label}: ${redact(lastError?.message ?? 'failed')}`);
}

export class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Run `fn` over `items` with at most `limit` in flight. Results keep the input order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
