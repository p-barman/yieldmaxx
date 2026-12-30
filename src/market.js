// Where one of your offers stands against everyone else's on the same model, from the public order book.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const median = (sorted) => {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * @param {object|null} book   Response of GET /api/markets/:model, or null when it could not be read.
 * @param {Set<string>} ownIds Every offer id on your account. Your other offers are not competitors.
 * @param {{id: string, discountPct: number|null}} offer
 */
export function marketView(book, ownIds, offer) {
  if (!book || !Array.isArray(book.offers)) return { known: false };
  // A competitor is an offer a buyer could be routed to right now: available, healthy, priced against the reference.
  const rivals = book.offers
    .filter((o) => !ownIds.has(o.id) && o.available === true && o.healthy !== false && isNum(o.discount_pct))
    .map((o) => o.discount_pct)
    .sort((a, b) => b - a);
  const best = rivals.length ? rivals[0] : null;
  const mine = offer.discountPct;
  const deeper = isNum(mine) ? rivals.filter((d) => d > mine + 1e-9).length : null;
  const direct = book.direct_price ?? {};
  return {
    known: true,
    competitors: rivals.length,
    bestCompetitorPct: best,
    medianCompetitorPct: median([...rivals].sort((a, b) => a - b)),
    // 1 means nobody healthy is cheaper than you.
    rank: deeper === null ? null : deeper + 1,
    // Positive: you are cheaper than the best competitor by this many points. Negative: they are cheaper.
    leadPct: isNum(mine) && best !== null ? mine - best : null,
    refInputUsd: isNum(direct.input_per_1m) ? direct.input_per_1m / 1e6 : null,
    refOutputUsd: isNum(direct.output_per_1m) ? direct.output_per_1m / 1e6 : null,
  };
}
