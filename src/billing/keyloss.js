// Key-level check: a provider bills every request it serves, including ones a buyer was never charged for
// (failed, cut off, retried). So a key can lose money while every offer on it is priced above break-even.
// This compares the provider's own bill for a key with what that key's offers earned over the same 7 days.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * @param {string} provider                  e.g. "fal"
 * @param {Record<string, number>} bill      provider key name -> USD billed over the trailing 7 days
 * @param {Record<string, string>} keyNames  provider key name -> last four characters of the key as listed on Surplus
 * @param {Array<object>} offers             normalized offers
 * @param {object} cfg
 * @param {number} now
 * @returns {{findings: object[], recs: object[]}}
 */
export function keyLoss(provider, bill, keyNames, offers, cfg, now) {
  const findings = [];
  const recs = [];
  const windowStart = now - 7 * 86_400_000;
  const costByHint = {};
  for (const [name, hint] of Object.entries(keyNames ?? {})) costByHint[hint] = (costByHint[hint] ?? 0) + (bill[name] ?? 0);

  for (const [hint, cost] of Object.entries(costByHint)) {
    const mine = offers.filter((o) => o.provider === provider && o.keyHint === hint);
    const sales = mine.reduce((s, o) => s + o.earned7dUsd, 0);
    const requests = mine.reduce((s, o) => s + o.requests7d, 0);
    if (!mine.length) {
      // The key is in the config but no offer on this account uses it: comparing its bill with $0 would be a false loss.
      findings.push({ provider, keyHint: hint, billedUsd: round2(cost), earnedUsd: null, netUsd: null, requests7d: 0, confidence: 'measured', note: 'No offer on this account uses this key, so its bill is not compared. Check the last four characters in keyNames.' });
      continue;
    }
    const finding = { provider, keyHint: hint, billedUsd: round2(cost), earnedUsd: round2(sales), netUsd: round2(sales - cost), requests7d: requests, confidence: 'measured', note: null };
    findings.push(finding);
    if (requests < cfg.minRequests7d || sales <= 0 || cost <= sales * 1.02) continue;

    const selling = mine.filter((o) => o.status === 'active' && o.earned7dUsd > 0 && isNum(o.discountPct));
    const weight = selling.reduce((s, o) => s + o.earned7dUsd, 0);
    if (!weight) continue;
    // A bill run up at the old prices says nothing about the new ones.
    const fresh = selling.filter((o) => isNum(o.updatedAt) && o.updatedAt > windowStart).reduce((s, o) => s + o.earned7dUsd, 0);
    if (fresh >= 0.5 * weight) {
      finding.note = 'Offers behind most of its sales were repriced inside the 7-day window; no change proposed until the window is all at the new prices.';
      continue;
    }
    const avgDiscount = selling.reduce((s, o) => s + o.earned7dUsd * o.discountPct, 0) / weight;
    const breakEven = 100 * (1 - (1 - avgDiscount / 100) * (cost / sales));
    const safe = Math.min(cfg.maxDiscountPct, Math.floor(breakEven - cfg.safetyMarginPct));
    if (safe < cfg.minDiscountPct) {
      finding.note = `Break-even for this key is ${round1(breakEven)}% off, outside your allowed range. Decide by hand.`;
      continue;
    }
    for (const o of selling.filter((x) => x.discountPct > safe + 0.5)) {
      recs.push({
        offerId: o.id,
        model: o.model,
        provider: o.provider,
        keyHint: hint,
        rule: 'KEY_LOSS',
        action: 'reprice',
        fromPct: round2(o.discountPct),
        toPct: safe,
        weeklyUsd: round2((cost - sales) * (o.earned7dUsd / weight)),
        earned7dUsd: round2(o.earned7dUsd),
        reason: `${provider} billed this key $${round2(cost)} in 7 days against $${round2(sales)} earned. Break-even for the key is ${round1(breakEven)}% off.`,
      });
    }
  }
  return { findings, recs };
}
