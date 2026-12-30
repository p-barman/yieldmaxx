import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../src/config.js';
import { recommend, rank } from '../src/rules.js';
import { resolveCost } from '../src/cost.js';
import { marketView } from '../src/market.js';
import { keyLoss } from '../src/billing/keyloss.js';

const NOW = Date.parse('2026-01-10T00:00:00Z');
const cfg = { ...DEFAULTS, costs: [] };
const offer = (o = {}) => ({ id: 'me', model: 'model-a', provider: 'acme', baseUrl: 'https://api.acme.test/v1', status: 'active', healthy: true, discountPct: 20, pricingMode: 'cost_multiplier', costMultiplier: 0.8, priceInputPer1m: 800_000, priceOutputPer1m: 4_000_000, requests24h: 10, requests7d: 100, earned7dUsd: 100, updatedAt: NOW - 5 * 86_400_000, keyHint: 'abcd', ...o });
const book = (discounts) => ({ offers: discounts.map((d, i) => ({ id: `rival-${i}`, available: true, healthy: true, discount_pct: d })), direct_price: { input_per_1m: 1_000_000, output_per_1m: 5_000_000 } });
const market = (discounts, o) => marketView(book(discounts), new Set(['me']), o);
const unknown = { kind: 'unknown', breakEvenPct: null, floorPct: null, confidence: 'none', source: '' };
const reseller = (breakEvenPct) => ({ kind: 'reseller', breakEvenPct, floorPct: Math.min(30, breakEvenPct - 2), confidence: 'declared', source: 'test' });

test('LOSS reprices straight to the floor, ignoring the cooldown', () => {
  const o = offer({ discountPct: 25, updatedAt: NOW - 3_600_000 });
  const r = recommend(o, reseller(15), market([10], o), cfg, { now: NOW });
  assert.equal(r.rule, 'LOSS');
  assert.equal(r.action, 'reprice');
  assert.equal(r.toPct, 13);
  assert.ok(r.weeklyUsd > 0);
});

test('LOSS pauses when no allowed discount covers cost', () => {
  const o = offer({ discountPct: 5 });
  const r = recommend(o, reseller(-10), market([], o), cfg, { now: NOW });
  assert.equal(r.action, 'pause');
});

test('an unhealthy offer gets no price change', () => {
  const o = offer({ healthy: false, discountPct: 25 });
  const r = recommend(o, reseller(15), market([10], o), cfg, { now: NOW });
  assert.equal(r.rule, 'UNHEALTHY');
  assert.equal(r.action, 'none');
});

test('LEAVING_MONEY raises toward the next healthy offer, one step at a time', () => {
  const o = offer({ discountPct: 20 });
  const r = recommend(o, unknown, market([8, 5], o), cfg, { now: NOW });
  assert.equal(r.rule, 'LEAVING_MONEY');
  assert.equal(r.toPct, 15); // capped by maxStepPct, not all the way to 8.5
  assert.ok(r.toPct > 8);
});

test('LEAVING_MONEY stops just under the next offer when it is close', () => {
  const o = offer({ discountPct: 12 });
  const r = recommend(o, unknown, market([8], o), cfg, { now: NOW });
  assert.equal(r.toPct, 8.5);
});

test('no raise when the gap is small, the offer is not selling, or it was changed recently', () => {
  const close = offer({ discountPct: 10 });
  assert.equal(recommend(close, unknown, market([8], close), cfg, { now: NOW }), null);
  const quiet = offer({ discountPct: 20, requests7d: 3 });
  assert.equal(recommend(quiet, unknown, market([8], quiet), cfg, { now: NOW }), null);
  const fresh = offer({ discountPct: 20, updatedAt: NOW - 3_600_000 });
  assert.equal(recommend(fresh, unknown, market([8], fresh), cfg, { now: NOW }), null);
  const ours = offer({ discountPct: 20 });
  assert.equal(recommend(ours, unknown, market([8], ours), cfg, { now: NOW, recentlyChanged: true }), null);
});

test('PRICED_OUT moves toward the best offer only inside the floor', () => {
  const o = offer({ discountPct: 5, requests7d: 0, earned7dUsd: 0 });
  const r = recommend(o, reseller(20), market([12], o), cfg, { now: NOW });
  assert.equal(r.rule, 'PRICED_OUT');
  assert.equal(r.toPct, 10); // 5 + maxStepPct
  assert.ok(r.toPct <= 18);
});

test('CANNOT_COMPETE never recommends going below the floor', () => {
  const o = offer({ discountPct: 5, requests7d: 0, earned7dUsd: 0 });
  const r = recommend(o, reseller(12), market([25], o), cfg, { now: NOW });
  assert.equal(r.rule, 'CANNOT_COMPETE');
  assert.equal(r.action, 'none');
  assert.equal(r.toPct, null);
});

test('with no cost given, no rule deepens a discount', () => {
  const o = offer({ discountPct: 5, requests7d: 0, earned7dUsd: 0 });
  const r = recommend(o, unknown, market([25], o), cfg, { now: NOW });
  assert.equal(r.rule, 'NEEDS_COST');
  assert.equal(r.action, 'none');
});

test('OVERPRICED brings an offer above the reference back to it', () => {
  const o = offer({ discountPct: -40, requests7d: 0, earned7dUsd: 0 });
  const r = recommend(o, reseller(20), market([], o), cfg, { now: NOW });
  assert.equal(r.rule, 'OVERPRICED');
  assert.equal(r.toPct, 0);
  assert.equal(recommend(o, unknown, market([], o), cfg, { now: NOW }).rule, 'NEEDS_COST');
  assert.equal(recommend(o, reseller(-10), market([], o), cfg, { now: NOW }).rule, 'CANNOT_COMPETE');
});

test('CREDITS_EXPIRING deepens only up to the declared maximum', () => {
  const o = offer({ discountPct: 28, earned7dUsd: 7 });
  const cost = { kind: 'credits', breakEvenPct: null, floorPct: 30, confidence: 'declared', source: 'prepaid credits', credits: { balanceUsd: 5000, expiresAt: '2026-02-01T00:00:00Z' } };
  const r = recommend(o, cost, market([40], o), cfg, { now: NOW });
  assert.equal(r.rule, 'CREDITS_EXPIRING');
  assert.equal(r.toPct, 30);
});

test('paused offers and offers with no discount are ignored', () => {
  assert.equal(recommend(offer({ status: 'paused' }), unknown, { known: false }, cfg, { now: NOW }), null);
  assert.equal(recommend(offer({ discountPct: null }), unknown, { known: false }, cfg, { now: NOW }), null);
});

test('rank puts changes before notes and bigger money first, and caps the list', () => {
  const recs = [
    { rule: 'UNHEALTHY', action: 'none', weeklyUsd: null, model: 'a' },
    { rule: 'LEAVING_MONEY', action: 'reprice', weeklyUsd: 5, model: 'b' },
    { rule: 'LOSS', action: 'reprice', weeklyUsd: 50, model: 'c' },
  ];
  assert.deepEqual(rank(recs, { maxItems: 2 }).map((r) => r.model), ['c', 'b']);
});

test('market view leaves out your own offers and unhealthy or unavailable ones', () => {
  const b = { offers: [
    { id: 'me', available: true, healthy: true, discount_pct: 20 },
    { id: 'mine-too', available: true, healthy: true, discount_pct: 45 },
    { id: 'sick', available: true, healthy: false, discount_pct: 40 },
    { id: 'capped', available: false, healthy: true, discount_pct: 35 },
    { id: 'rival', available: true, healthy: true, discount_pct: 25 },
  ] };
  const m = marketView(b, new Set(['me', 'mine-too']), { id: 'me', discountPct: 20 });
  assert.equal(m.competitors, 1);
  assert.equal(m.bestCompetitorPct, 25);
  assert.equal(m.rank, 2);
  assert.equal(marketView(null, new Set(), { id: 'me', discountPct: 1 }).known, false);
});

test('cost: a discount off list becomes a break-even, and the seller fee moves it', () => {
  const c = { ...cfg, costs: [{ match: { provider: 'acme' }, discountOffListPct: 20 }] };
  assert.equal(resolveCost(offer(), { known: false }, c, 0).breakEvenPct, 20);
  assert.equal(resolveCost(offer(), { known: false }, c, 0).floorPct, 18);
  assert.ok(resolveCost(offer(), { known: false }, c, 500).breakEvenPct < 20);
  assert.equal(resolveCost(offer({ provider: 'other' }), { known: false }, c, 0).kind, 'unknown');
  // The provider bills OpenRouter's price, which is half the reference here: break-even moves from 20% to 60% off.
  const viaList = { ...cfg, costs: [{ match: { provider: 'acme' }, discountOffListPct: 20, list: 'openrouter' }] };
  const o2 = offer({ priceInputPer1m: null, priceOutputPer1m: null });
  const ref = { known: true, refInputUsd: 2, refOutputUsd: 8 };
  const lists = { openrouter: new Map([[o2.model.toLowerCase(), { input: 1, output: 4 }]]) };
  assert.equal(resolveCost(o2, ref, viaList, 0, lists).breakEvenPct, 60);
  assert.equal(resolveCost(o2, ref, viaList, 0, { openrouter: new Map() }).breakEvenPct, 20);
});

test('cost: a price per 1M weighs input and output at the configured token mix', () => {
  const c = { ...cfg, costs: [{ match: { model: 'model-*' }, costPer1m: { input: 0.5, output: 4 } }] };
  const o = offer();
  const r = resolveCost(o, market([], o), c, 0);
  assert.equal(r.breakEvenPct, 31.25); // 3 input tokens per output token: cost 5.5 against a reference of 8
});

test('key loss: proposes a reprice only when the bill is above earnings and the window is clean', () => {
  const old = NOW - 20 * 86_400_000;
  const offers = [offer({ id: 'a', provider: 'fal', discountPct: 25, earned7dUsd: 80, updatedAt: old }), offer({ id: 'b', provider: 'fal', discountPct: 5, earned7dUsd: 20, updatedAt: old })];
  const hit = keyLoss('fal', { 'my-key': 110 }, { 'my-key': 'abcd' }, offers, cfg, NOW);
  assert.equal(hit.findings[0].netUsd, -10);
  assert.deepEqual(hit.recs.map((r) => r.offerId), ['a']);
  assert.ok(hit.recs[0].toPct < 25);

  const stranger = keyLoss('fal', { 'other-key': 300 }, { 'other-key': 'zzzz' }, offers, cfg, NOW);
  assert.equal(stranger.findings[0].netUsd, null);
  assert.match(stranger.findings[0].note, /No offer on this account/);
  assert.equal(stranger.recs.length, 0);

  const fine = keyLoss('fal', { 'my-key': 90 }, { 'my-key': 'abcd' }, offers, cfg, NOW);
  assert.equal(fine.recs.length, 0);

  const repriced = offers.map((o) => ({ ...o, updatedAt: NOW - 86_400_000 }));
  const skipped = keyLoss('fal', { 'my-key': 110 }, { 'my-key': 'abcd' }, repriced, cfg, NOW);
  assert.equal(skipped.recs.length, 0);
  assert.match(skipped.findings[0].note, /repriced/);
});
