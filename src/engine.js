import path from 'node:path';
import { mapLimit, redact } from './http.js';
import { SurplusClient, normalizeOffer } from './surplus.js';
import { marketView } from './market.js';
import { resolveCost } from './cost.js';
import { openRouterPrices } from './lists.js';
import { recommend, rank } from './rules.js';
import { falBill } from './billing/fal.js';
import { wavespeedBill } from './billing/wavespeed.js';
import { keyLoss } from './billing/keyloss.js';


/**
 * Read everything, change nothing: your offers, the order book of each model you sell, and (when configured)
 * your providers' bills. Returns the full picture plus ranked recommendations.
 *
 * @param {object} cfg  from loadConfig()
 * @param {{client?: SurplusClient, now?: number, recentlyChanged?: Set<string>, fetchImpl?: typeof fetch}} [deps]
 */
export async function buildReport(cfg, deps = {}) {
  const now = deps.now ?? Date.now();
  const client = deps.client ?? new SurplusClient({ apiUrl: cfg.apiUrl, sellerKey: cfg.sellerKey, fetchImpl: deps.fetchImpl });
  const notes = [];

  const { offers: raw, feeBps } = await client.listOffers();
  const offers = raw.map(normalizeOffer);
  const active = offers.filter((o) => o.status === 'active');
  const ownIds = new Set(offers.map((o) => o.id));

  const models = [...new Set(active.map((o) => o.model))];
  const books = new Map();
  let bookFailures = 0;
  await mapLimit(models, cfg.concurrency, async (model) => {
    try {
      books.set(model, await client.orderBook(model));
    } catch {
      bookFailures += 1;
      books.set(model, null);
    }
  });
  const lists = {};
  if (cfg.costs.some((c) => c.list === 'openrouter')) {
    try {
      lists.openrouter = await openRouterPrices({ fetchImpl: deps.fetchImpl });
    } catch (err) {
      notes.push(`OpenRouter prices could not be read (${redact(err.message)}); those costs fall back to the Surplus reference price.`);
    }
  }
  if (bookFailures) notes.push(`${bookFailures} of ${models.length} order books could not be read; those offers get no market comparison.`);

  const rows = active.map((offer) => {
    const market = marketView(books.get(offer.model) ?? null, ownIds, offer);
    const cost = resolveCost(offer, market, cfg, feeBps, lists);
    const recommendation = recommend(offer, cost, market, cfg, { now, recentlyChanged: deps.recentlyChanged?.has(offer.id) === true });
    return { offer, market, cost, recommendation };
  });

  // Provider bills, when the seller has set them up. A failure here never blocks the rest of the report.
  const keyFindings = [];
  const keyRecs = [];
  // Surplus counts "7 days" of earnings as today plus the six UTC days before it, so the bill must cover exactly that.
  // A rolling 168 hours, rounded by the provider to whole days, would compare eight days of bill with seven of sales.
  const billFrom = Math.floor(now / 86_400_000) * 86_400_000 - 6 * 86_400_000;
  const readers = [
    ['fal', cfg.falBillingKey, (billingKey) => falBill({ billingKey, fromMs: billFrom, toMs: now, fetchImpl: deps.fetchImpl })],
    ['wavespeed', cfg.wavespeedBillingKey, (billingKey) => wavespeedBill({ billingKey, fromMs: billFrom, toMs: now, cacheFile: path.join(cfg.stateDir, 'wavespeed-bill.json'), fetchImpl: deps.fetchImpl, now })],
  ];
  for (const [provider, billingKey, read] of readers) {
    const keyNames = cfg.billing?.[provider]?.keyNames;
    if (!billingKey || !keyNames || !Object.keys(keyNames).length) continue;
    try {
      const bill = await read(billingKey);
      const unknown = Object.keys(bill).filter((name) => !(name in keyNames) && !(cfg.billing[provider].ignore ?? []).includes(name));
      if (unknown.length) notes.push(`${provider} billed ${unknown.length} key name(s) that are in neither keyNames nor ignore; their cost is not counted.`);
      const { findings, recs } = keyLoss(provider, bill, keyNames, offers, cfg, now);
      keyFindings.push(...findings);
      keyRecs.push(...recs);
    } catch (err) {
      notes.push(`${provider} billing could not be read (${redact(err.message)}); no measured cost for it.`);
    }
  }

  // An offer gets one recommendation. A measured key-level loss outranks anything worked out from a declared cost.
  const keyed = new Set(keyRecs.map((r) => r.offerId));
  const perOffer = rows.map((r) => r.recommendation).filter((r) => r && !keyed.has(r.offerId));
  // NEEDS_COST is one message however many offers it covers, so it is counted, not listed.
  const needsCost = perOffer.filter((r) => r.rule === 'NEEDS_COST');
  const all = [...keyRecs, ...perOffer.filter((r) => r.rule !== 'NEEDS_COST')];
  const recommendations = rank(all, cfg);

  const withDiscount = active.filter((o) => typeof o.discountPct === 'number');
  const earned = active.reduce((s, o) => s + o.earned7dUsd, 0);
  const summary = {
    generatedAt: new Date(now).toISOString(),
    label: cfg.label ?? null,
    offers: offers.length,
    active: active.length,
    unhealthy: active.filter((o) => !o.healthy).length,
    models: models.length,
    earned7dUsd: Math.round(earned * 100) / 100,
    requests7d: active.reduce((s, o) => s + o.requests7d, 0),
    // Weighted by dollars earned. A token-weighted average is skewed by one cache-heavy burst.
    avgDiscountPctByDollars: earned > 0 ? Math.round((withDiscount.reduce((s, o) => s + o.earned7dUsd * o.discountPct, 0) / earned) * 10) / 10 : null,
    noRequests7d: active.filter((o) => o.requests7d === 0).length,
    aboveReference: withDiscount.filter((o) => o.discountPct < -0.05).length,
    cheapestOnModel: rows.filter((r) => r.market.known && r.market.rank === 1 && r.market.competitors > 0).length,
    costKnown: rows.filter((r) => r.cost.kind !== 'unknown').length,
    feeBps,
    findings: all.length,
    needsCost: needsCost.length,
    needsCostModels: [...new Set(needsCost.map((r) => r.model))].sort().slice(0, 5),
    shown: recommendations.length,
  };

  return { summary, rows, keyFindings, recommendations, notes };
}
