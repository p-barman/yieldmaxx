import { request } from '../http.js';

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * What fal billed in [fromMs, toMs), per fal key name, in USD, after any discount on your fal account.
 * Read-only: one GET endpoint, nothing else. Needs a fal key that can read billing (a plain inference key is refused).
 *
 * @returns {Promise<Record<string, number>>}
 */
export async function falBill({ billingKey, fromMs, toMs, fetchImpl = fetch }) {
  const out = {};
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const qs = new URLSearchParams({ start: iso(fromMs), end: iso(toMs), timeframe: 'day', expand: 'time_series,auth_method', ...(cursor ? { cursor } : {}) });
    const data = await request(`https://api.fal.ai/v1/models/usage?${qs}`, { headers: { authorization: `Key ${billingKey}` }, fetchImpl, label: 'fal billing', timeoutMs: 90_000 });
    for (const bucket of data.time_series ?? []) {
      for (const row of bucket.results ?? []) {
        const name = row.auth_method || 'unknown';
        out[name] = (out[name] ?? 0) + Number(row.cost_total ?? 0);
      }
    }
    cursor = data.next_cursor ?? null;
    if (!data.has_more || !cursor) return out;
  }
  throw new Error('fal billing: too many pages');
}
