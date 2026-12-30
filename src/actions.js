import { normalizeOffer } from './surplus.js';

// The only code that changes an offer. Every path here: re-read first, refuse if the offer moved since the
// proposal, write, read back, and record what happened.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const UNDO_HOURS = 24;

/** Set an offer to `targetPct` off the reference. Reads back and corrects once, since the multiplier is rounded. */
async function setDiscount(client, offerId, targetPct) {
  let multiplier = 1 - targetPct / 100;
  let got = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await client.patchOffer(offerId, { pricing_mode: 'cost_multiplier', cost_multiplier: Math.round(multiplier * 1e6) / 1e6 });
    got = normalizeOffer(await client.getOffer(offerId)).discountPct;
    if (isNum(got) && Math.abs(got - targetPct) <= 0.05) break;
    if (!isNum(got) || got >= 100) break;
    multiplier *= (1 - targetPct / 100) / (1 - got / 100);
  }
  return got;
}

/**
 * Apply one open item. Returns a line saying what happened; never throws for an expected refusal.
 * @param {import('./surplus.js').SurplusClient} client
 */
export async function applyItem(client, item, cfg, now = Date.now()) {
  if (item.state !== 'open') return { ok: false, message: `${item.id}: not open (it is ${item.state}).` };
  if (item.action !== 'reprice' && item.action !== 'pause') return { ok: false, message: `${item.id}: nothing to apply.` };

  const live = normalizeOffer(await client.getOffer(item.offerId));
  const before = item.before;
  if (live.status !== 'active' || !before || !isNum(live.discountPct) || Math.abs(live.discountPct - before.discountPct) > 0.05) {
    item.state = 'stale';
    item.closedAt = now;
    return { ok: false, message: `${item.id}: skipped, the offer changed since this was proposed.` };
  }

  if (item.action === 'pause') {
    await client.patchOffer(item.offerId, { status: 'paused' });
    const after = normalizeOffer(await client.getOffer(item.offerId));
    if (after.status === 'active') return { ok: false, message: `${item.id}: pause did not take effect.` };
    Object.assign(item, { state: 'applied', appliedAt: now, closedAt: now, after: { status: after.status } });
    return { ok: true, message: `${item.id}: paused ${item.model}.` };
  }

  // Hard limits, checked again at the moment of writing whatever the proposal said.
  if (!isNum(item.toPct) || item.toPct > cfg.maxDiscountPct + 0.05 || item.toPct < Math.min(cfg.minDiscountPct, 0) - 0.05) {
    return { ok: false, message: `${item.id}: target ${item.toPct}% is outside your allowed range; not applied.` };
  }
  const got = await setDiscount(client, item.offerId, item.toPct);
  Object.assign(item, { state: 'applied', appliedAt: now, closedAt: now, after: { discountPct: got } });
  const onTarget = isNum(got) && Math.abs(got - item.toPct) <= 0.5;
  return { ok: onTarget, message: `${item.id}: ${item.model} ${before.discountPct}% -> ${got}% off${onTarget ? '' : ` (NOT ON TARGET, wanted ${item.toPct}%)`}.` };
}

/** Put an applied item back, if it is recent and nobody has changed the offer since. */
export async function undoItem(client, item, now = Date.now()) {
  if (item.state !== 'applied') return { ok: false, message: `${item.id}: not applied, nothing to undo.` };
  if (now - item.appliedAt > UNDO_HOURS * 3_600_000) return { ok: false, message: `${item.id}: older than ${UNDO_HOURS} hours; change the offer by hand.` };
  const live = normalizeOffer(await client.getOffer(item.offerId));
  const before = item.before;

  if (item.action === 'pause') {
    if (live.status !== 'paused') return { ok: false, message: `${item.id}: the offer is no longer paused; left alone.` };
    await client.patchOffer(item.offerId, { status: 'active' });
  } else {
    if (isNum(item.after?.discountPct) && isNum(live.discountPct) && Math.abs(live.discountPct - item.after.discountPct) > 0.05) {
      return { ok: false, message: `${item.id}: the offer was changed again after this; left alone.` };
    }
    if (before.pricingMode === 'cost_multiplier' && isNum(before.costMultiplier)) {
      await client.patchOffer(item.offerId, { pricing_mode: 'cost_multiplier', cost_multiplier: before.costMultiplier });
    } else {
      await setDiscount(client, item.offerId, before.discountPct);
    }
  }
  const after = normalizeOffer(await client.getOffer(item.offerId));
  Object.assign(item, { state: 'undone', closedAt: now });
  return { ok: true, message: `${item.id}: restored ${item.model} to ${after.status}, ${after.discountPct}% off.` };
}

export function denyItem(item, now = Date.now()) {
  if (item.state !== 'open') return { ok: false, message: `${item.id}: not open.` };
  Object.assign(item, { state: 'denied', closedAt: now });
  return { ok: true, message: `${item.id}: denied. This offer will not be proposed again for 3 days.` };
}
