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
 * Break-even discount for a cost given per 1M input and output tokens.
 * Input and output are weighed at `mix` input tokens per output token, because an offer may discount the two differently
 * and comparing either one alone calls healthy offers a loss. When the offer's own prices are known, break-even is where
 * scaling those prices together just covers cost; otherwise it is worked out against the reference price.
 */
function blendedBreakEven(cost, offer, ref, keep, mix) {
  const blend = (p) => mix * p.input + p.output;
  const d = offer.discountPct;
  const own = { input: offer.priceInputPer1m / 1e6, output: offer.priceOutputPer1m / 1e6 };
  if (isNum(d) && d < 100 && own.input > 0 && own.output > 0) return 100 * (1 - (1 - d / 100) * (blend(cost) / (blend(own) * keep)));
  return 100 * (1 - blend(cost) / (blend(ref) * keep));
}

/**
 * @returns {{kind: 'reseller'|'credits'|'unknown', breakEvenPct: number|null, floorPct: number|null,
 *            confidence: 'declared'|'none', source: string, credits?: object}}
 * `floorPct` is the deepest discount the rules may recommend for this offer. Null means no cost was given,
 * so no rule may deepen the discount.
 */
export function resolveCost(offer, market, cfg, feeBps = 0, lists = {}) {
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
  const listed = entry.list === 'openrouter' ? lists.openrouter?.get(offer.model.toLowerCase()) : null;
  if (listed) {
    // Your provider bills against OpenRouter's price, not the Surplus reference, so cost is worked out from that.
    const ref = referencePrices(offer, market);
    if (!ref || ref.input <= 0 || ref.output <= 0) return { kind: 'unknown', breakEvenPct: null, floorPct: null, confidence: 'none', source: 'cost given, but the model has no reference price' };
    const k = 1 - entry.discountOffListPct / 100;
    breakEven = blendedBreakEven({ input: listed.input * k, output: listed.output * k }, offer, ref, keep, cfg.inputTokensPerOutputToken);
    source = `OpenRouter lists $${+listed.input.toFixed(3)}/$${+listed.output.toFixed(3)} per 1M and you pay ${entry.discountOffListPct}% below it`;
  } else if (entry.discountOffListPct !== undefined) {
    breakEven = 100 * (1 - (1 - entry.discountOffListPct / 100) / keep);
    source = `you pay ${entry.discountOffListPct}% below the reference price`;
  } else {
    const ref = referencePrices(offer, market);
    if (!ref || ref.input <= 0 || ref.output <= 0) return { kind: 'unknown', breakEvenPct: null, floorPct: null, confidence: 'none', source: 'cost given, but the model has no reference price' };
    breakEven = blendedBreakEven(entry.costPer1m, offer, ref, keep, cfg.inputTokensPerOutputToken);
    source = `you pay $${entry.costPer1m.input}/$${entry.costPer1m.output} per 1M`;
  }
  const floor = Math.min(cfg.maxDiscountPct, Math.floor((breakEven - cfg.safetyMarginPct) * 10 + 1e-6) / 10);
  return { kind: 'reseller', breakEvenPct: Math.round(breakEven * 100) / 100, floorPct: floor, confidence: 'declared', source };
}
