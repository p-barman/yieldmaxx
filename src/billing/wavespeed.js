import fs from 'node:fs';
import path from 'node:path';
import { request } from '../http.js';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function span({ billingKey, fromMs, toMs, fetchImpl }) {
  const out = {};
  let cursor = null;
  const lo = iso(fromMs).slice(0, 19);
  const hi = iso(toMs).slice(0, 19);
  for (let page = 0; page < 5000; page += 1) {
    const body = { page_size: 100, start_time: iso(fromMs), end_time: iso(toMs), ...(cursor ? { cursor } : {}) };
    const res = await request('https://api.wavespeed.ai/api/v3/billings/scroll', { method: 'POST', headers: { authorization: `Bearer ${billingKey}` }, body, fetchImpl, label: 'WaveSpeed billing', timeoutMs: 90_000 });
    if (res.code !== 200) throw new Error(`WaveSpeed billing: code ${res.code}`);
    for (const row of res.data?.items ?? []) {
      const at = String(row.created_at ?? '').slice(0, 19);
      // A failed job is refunded, so its charge is not a cost.
      if (row.billing_type !== 'deduct' || row.order?.state === 'refunded' || !(lo <= at && at < hi)) continue;
      const name = row.access_key_name || 'unknown';
      out[name] = (out[name] ?? 0) + Number(row.price ?? 0);
    }
    cursor = res.data?.next_cursor ?? null;
    if (!res.data?.has_more || !cursor) return out;
  }
  throw new Error('WaveSpeed billing: too many pages');
}

/**
 * What WaveSpeed charged in [fromMs, toMs), per access key name, in USD, refunds left out.
 * Read-only: it calls the billing list and nothing else, and never submits a job.
 *
 * The list is one record per charge, so a busy account is thousands of pages a week. A finished UTC day is cached
 * in `cacheFile` once it is read at least six hours after it ended; the cache holds totals per key name only.
 *
 * @returns {Promise<Record<string, number>>}
 */
export async function wavespeedBill({ billingKey, fromMs, toMs, cacheFile = null, fetchImpl = fetch, now = Date.now() }) {
  let cache = {};
  if (cacheFile && fs.existsSync(cacheFile)) {
    try {
      cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch {
      cache = {};
    }
  }
  const total = {};
  let a = fromMs;
  while (a < toMs) {
    const dayStart = Math.floor(a / DAY) * DAY;
    const b = Math.min(dayStart + DAY, toMs);
    const day = new Date(dayStart).toISOString().slice(0, 10);
    const full = a === dayStart && b === dayStart + DAY;
    let got = full ? cache[day] : undefined;
    if (!got) {
      got = await span({ billingKey, fromMs: a, toMs: b, fetchImpl });
      if (full && now - b >= 6 * 3_600_000) cache[day] = got;
    }
    for (const [name, usd] of Object.entries(got)) total[name] = (total[name] ?? 0) + usd;
    a = b;
  }
  if (cacheFile) {
    for (const old of Object.keys(cache).sort().slice(0, -40)) delete cache[old];
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify(cache));
    fs.renameSync(`${cacheFile}.tmp`, cacheFile);
  }
  return total;
}
