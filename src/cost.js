// Turns what you told yieldmaxx about your cost into a floor: the deepest discount an offer may carry.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function matches(match, offer) {
  if (match.provider !== undefined && String(match.provider).toLowerCase() !== offer.provider) return false;
  if (match.keyHint !== undefined && String(match.keyHint) !== offer.keyHint) return false;
  if (match.host !== undefined && !(offer.baseUrl ?? '').toLowerCase().includes(String(match.host).toLowerCase())) return false;
  if (match.model !== undefined) {
    const m = String(match.model).toLowerCase();
    const model = offer.model.toLowerCase();
    if (m.endsWith('*') ? !model.startsWith(m.slice(0, -1)) : m !== model) return false;
  }
  return true;
}

/** Reference price per 1M tokens in USD: from the order book, else worked back from your own price and discount. */
function referencePrices(offer, market) {
  if (market?.known && isNum(market.refInputUsd) && isNum(market.refOutputUsd)) return { input: market.refInputUsd, output: market.refOutputUsd };
  const d = offer.discountPct;
  if (!isNum(d) || d >= 100 || !isNum(offer.priceInputPer1m) || !isNum(offer.priceOutputPer1m)) return null;
  const k = 1 - d / 100;
  return { input: offer.priceInputPer1m / 1e6 / k, output: offer.priceOutputPer1m / 1e6 / k };
}

/**
 * @returns {{kind: 'reseller'|'credits'|'unknown', breakEvenPct: number|null, floorPct: number|null,
 *            confidence: 'declared'|'none', source: string, credits?: object}}
 * `floorPct` is the deepest discount the rules may recommend for this offer. Null means no cost was given,
 * so no rule may deepen the discount.
 */
export function resolveCost(offer, market, cfg, feeBps = 0) {
  const entry = cfg.costs.find((c) => matches(c.match, offer));
  if (!entry) return { kind: 'unknown', breakEvenPct: null, floorPct: null, confidence: 'none', source: 'no cost given' };

  if (entry.credits !== undefined) {
    const max = isNum(entry.credits.maxDiscountPct) ? entry.credits.maxDiscountPct : cfg.maxDiscountPct;
    return { kind: 'credits', breakEvenPct: null, floorPct: max, confidence: 'declared', source: 'prepaid credits', credits: entry.credits };
  }

  // You keep (1 - fee) of the sale, so break-even is where (1 - d)(1 - fee) of the reference equals your cost.
  const keep = 1 - feeBps / 10_000;
  let breakEven = null;
  let source = '';
  if (entry.discountOffListPct !== undefined) {
    breakEven = 100 * (1 - (1 - entry.discountOffListPct / 100) / keep);
    source = `you pay ${entry.discountOffListPct}% below list`;
  } else {
    const ref = referencePrices(offer, market);
    if (!ref || ref.input <= 0 || ref.output <= 0) return { kind: 'unknown', breakEvenPct: null, floorPct: null, confidence: 'none', source: 'cost given, but the model has no reference price' };
    // Without your token mix the safe answer is the tighter of the two components.
    breakEven = Math.min(100 * (1 - entry.costPer1m.input / (ref.input * keep)), 100 * (1 - entry.costPer1m.output / (ref.output * keep)));
    source = `you pay $${entry.costPer1m.input}/$${entry.costPer1m.output} per 1M`;
  }
  const floor = Math.min(cfg.maxDiscountPct, Math.floor((breakEven - cfg.safetyMarginPct) * 10 + 1e-6) / 10);
  return { kind: 'reseller', breakEvenPct: Math.round(breakEven * 100) / 100, floorPct: floor, confidence: 'declared', source };
}
