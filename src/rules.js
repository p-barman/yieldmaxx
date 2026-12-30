// The rule engine. Pure: it reads one offer, its cost floor and its market position, and returns at most one
// recommendation. It never calls the network and never changes anything.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** What each rule means, in one line. Used by the report, the MCP tool list and the README. */
export const RULES = Object.freeze({
  LOSS: 'Selling below your break-even.',
  PRICED_OUT: 'No sales in 7 days and healthy offers are cheaper; you can afford to match them.',
  CANNOT_COMPETE: 'No sales in 7 days and competitors are below your floor. Holding is the right call.',
  OVERPRICED: 'Priced above the reference with no sales in 7 days, and your cost allows the reference price.',
  LEAVING_MONEY: 'Selling, and cheaper than the next healthy offer by more than you need to be.',
  CREDITS_EXPIRING: 'At this pace your prepaid credits will not be used before they expire.',
  KEY_LOSS: 'A provider key was billed more than its offers earned.',
  UNHEALTHY: 'Failing health checks. Price is not the problem; fix the offer first.',
  NEEDS_COST: 'Not selling and a lower price might fix it, but no cost was given, so yieldmaxx will not lower it.',
});

/** Rules that change a price or a status. The rest are for your information only. */
export const ACTIONABLE = Object.freeze(['LOSS', 'KEY_LOSS', 'PRICED_OUT', 'OVERPRICED', 'LEAVING_MONEY', 'CREDITS_EXPIRING']);

function rec(offer, rule, fields) {
  return {
    offerId: offer.id,
    model: offer.model,
    provider: offer.provider,
    keyHint: offer.keyHint,
    rule,
    action: 'none',
    fromPct: isNum(offer.discountPct) ? round2(offer.discountPct) : null,
    toPct: null,
    weeklyUsd: null,
    earned7dUsd: round2(offer.earned7dUsd ?? 0),
    ...fields,
  };
}

/**
 * @param {ReturnType<import('./surplus.js').normalizeOffer>} offer
 * @param {ReturnType<import('./cost.js').resolveCost>} cost
 * @param {ReturnType<import('./market.js').marketView>} market
 * @param {object} cfg
 * @param {{now?: number, recentlyChanged?: boolean}} [ctx]
 * @returns {object|null}
 */
export function recommend(offer, cost, market, cfg, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const d = offer.discountPct;
  if (offer.status !== 'active' || !isNum(d)) return null;

  if (!offer.healthy) return rec(offer, 'UNHEALTHY', { reason: 'Failing health checks, so it gets little or no traffic at any price.' });

  // One change per offer per cooldown, whoever made it: a price moved yesterday has not shown its effect yet.
  const cooling = ctx.recentlyChanged === true || (isNum(offer.updatedAt) && now - offer.updatedAt < cfg.cooldownHours * 3_600_000);

  const sales7 = offer.earned7dUsd;
  const selling = offer.requests7d >= cfg.minRequests7d;
  const idle = offer.requests7d === 0;

  // 1. LOSS. The only rule that ignores the step limit and the cooldown: stopping a loss does not wait.
  if (cost.kind === 'reseller' && d > cost.breakEvenPct + 0.05) {
    const lossPerWeek = sales7 > 0 ? round2(sales7 * ((1 - cost.breakEvenPct / 100) / (1 - d / 100) - 1)) : 0;
    const reason = `At ${round1(d)}% off you are below break-even (${round1(cost.breakEvenPct)}% off, ${cost.source}).${sales7 > 0 ? '' : ' No sales in 7 days, so nothing lost yet; any sale at this price would lose money.'}`;
    if (cost.floorPct < cfg.minDiscountPct) {
      return rec(offer, 'LOSS', { action: 'pause', reason: `${reason} No discount in your allowed range covers cost.`, weeklyUsd: lossPerWeek || null });
    }
    return rec(offer, 'LOSS', { action: 'reprice', toPct: round1(cost.floorPct), reason, weeklyUsd: lossPerWeek || null });
  }

  if (cooling) return null;

  const best = market.known ? market.bestCompetitorPct : null;

  // 2. Not selling. Either the market is cheaper, or the offer sits above the reference with nobody to compare to.
  if (idle) {
    const above = d < -0.05;
    const undercut = best !== null && best > d + 0.05;
    if ((above || undercut) && cost.floorPct === null) {
      const why = undercut ? `${market.competitors} healthy offers are cheaper (best ${round1(best)}% off).` : `Priced ${round1(-d)}% above the reference with no requests in 7 days.`;
      return rec(offer, 'NEEDS_COST', { reason: `${why} Tell yieldmaxx your cost to get a safe target.` });
    }
    if (above) {
      // Buyers compare against the reference, so the first move is back to it, not a step at a time.
      const target = round1(Math.max(cfg.minDiscountPct, 0));
      if (cost.floorPct < target) {
        return rec(offer, 'CANNOT_COMPETE', { reason: `Priced ${round1(-d)}% above the reference with no requests, but your cost leaves no room at or below it.` });
      }
      return rec(offer, 'OVERPRICED', { action: 'reprice', toPct: target, reason: `Priced ${round1(-d)}% above the reference with no requests in 7 days. Buyers compare against the reference.` });
    }
    if (undercut) {
      const ceiling = Math.min(cost.floorPct, cfg.maxDiscountPct);
      if (best > ceiling + 0.05) {
        return rec(offer, 'CANNOT_COMPETE', { reason: `Best healthy offer is ${round1(best)}% off; your floor is ${round1(ceiling)}% off. Chasing it would lose money.` });
      }
      const target = round1(Math.min(best, d + cfg.maxStepPct));
      return rec(offer, 'PRICED_OUT', {
        action: 'reprice',
        toPct: target,
        reason: `No requests in 7 days. Best healthy offer is ${round1(best)}% off and your floor allows ${round1(ceiling)}%.${target < best - 0.05 ? ` Moving ${cfg.maxStepPct} points now.` : ''}`,
      });
    }
  }

  // 3. LEAVING_MONEY. You already win on price by a wide gap; a smaller discount should win the same traffic.
  if (selling && best !== null && d - best > cfg.raiseGapPct) {
    const target = round1(clamp(Math.max(best + cfg.undercutPct, d - cfg.maxStepPct), cfg.minDiscountPct, d));
    if (d - target >= 0.5) {
      const upTo = sales7 > 0 ? round2(sales7 * ((1 - target / 100) / (1 - d / 100) - 1)) : null;
      return rec(offer, 'LEAVING_MONEY', {
        action: 'reprice',
        toPct: target,
        weeklyUsd: upTo,
        reason: `You are ${round1(d - best)} points cheaper than the next healthy offer (${round1(best)}% off). Up to the amount shown per week if last week's volume repeats.`,
      });
    }
  }

  // 4. CREDITS_EXPIRING. Prepaid credits only: speed up the burn while there is still time to use it.
  if (cost.kind === 'credits' && isNum(cost.credits?.balanceUsd) && cost.credits?.expiresAt) {
    const daysLeft = (Date.parse(cost.credits.expiresAt) - now) / 86_400_000;
    // Face value burned per day by this offer, taken from what it earned and the discount it sold at.
    const burnPerDay = sales7 > 0 && d < 100 ? sales7 / (1 - d / 100) / 7 : 0;
    const leftover = cost.credits.balanceUsd - burnPerDay * Math.max(daysLeft, 0);
    if (daysLeft > 0 && leftover > 0 && d < cost.floorPct - 0.05) {
      const target = round1(Math.min(cost.floorPct, d + cfg.maxStepPct));
      return rec(offer, 'CREDITS_EXPIRING', {
        action: 'reprice',
        toPct: target,
        reason: `About $${round2(leftover)} of the declared balance would be unused in ${Math.ceil(daysLeft)} days at this offer's pace.`,
      });
    }
  }

  return null;
}

/** Changes before notes, then dollars at stake, then what the offer earned, and keep the top `maxItems`. */
export function rank(recs, cfg) {
  const weight = (r) => (ACTIONABLE.includes(r.rule) && r.action !== 'none' ? 1 : 0);
  return [...recs]
    .sort((a, b) => weight(b) - weight(a) || (b.weeklyUsd ?? 0) - (a.weeklyUsd ?? 0) || (b.earned7dUsd ?? 0) - (a.earned7dUsd ?? 0) || a.model.localeCompare(b.model))
    .slice(0, cfg.maxItems);
}
