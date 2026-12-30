import fs from 'node:fs';
import path from 'node:path';

// Local state: what was proposed, what was applied, and what each offer looked like before a change (for undo).
// It holds offer ids, models, prices and discounts. It never holds a key.

const FILE = 'state.json';
const KEEP_DAYS = 30;

export function loadState(stateDir) {
  const file = path.join(stateDir, FILE);
  if (!fs.existsSync(file)) return { items: [] };
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { items: Array.isArray(data.items) ? data.items : [] };
  } catch {
    throw new Error(`state: ${file} is not valid JSON. Move it aside to start fresh.`);
  }
}

export function saveState(stateDir, state, now = Date.now()) {
  fs.mkdirSync(stateDir, { recursive: true });
  const cutoff = now - KEEP_DAYS * 86_400_000;
  const items = state.items.filter((i) => (i.closedAt ?? i.createdAt) >= cutoff || i.state === 'open');
  const file = path.join(stateDir, FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ items }, null, 1)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

/** Offers changed by yieldmaxx inside the cooldown. The rules leave these alone. */
export function recentlyChanged(state, cooldownHours, now = Date.now()) {
  const since = now - cooldownHours * 3_600_000;
  return new Set(state.items.filter((i) => i.state === 'applied' && i.appliedAt >= since).map((i) => i.offerId));
}

/**
 * Save new recommendations as open items. An offer that already has an open item, or was denied in the last
 * 3 days, is not proposed again.
 */
export function addProposals(state, recommendations, rows, now = Date.now()) {
  const byId = new Map(rows.map((r) => [r.offer.id, r.offer]));
  const quiet = now - 3 * 86_400_000;
  const busy = new Set(state.items.filter((i) => i.state === 'open' || (i.state === 'denied' && i.closedAt >= quiet)).map((i) => i.offerId));
  const day = new Date(now).toISOString().slice(0, 10);
  let seq = state.items.filter((i) => i.id.startsWith(day)).length;
  const added = [];
  for (const r of recommendations) {
    if (r.action === 'none' || busy.has(r.offerId)) continue;
    const offer = byId.get(r.offerId);
    seq += 1;
    const item = {
      id: `${day}-${seq}`,
      state: 'open',
      createdAt: now,
      ...r,
      // What the offer looked like when this was proposed. Apply refuses if it has changed; undo restores it.
      before: offer ? { status: offer.status, pricingMode: offer.pricingMode, costMultiplier: offer.costMultiplier, priceInputPer1m: offer.priceInputPer1m, priceOutputPer1m: offer.priceOutputPer1m, discountPct: offer.discountPct } : null,
    };
    state.items.push(item);
    busy.add(r.offerId);
    added.push(item);
  }
  return added;
}

export const findItem = (state, id) => state.items.find((i) => i.id === id) ?? null;
