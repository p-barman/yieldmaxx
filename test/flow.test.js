import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, loadConfig, validateConfig } from '../src/config.js';
import { redact, request } from '../src/http.js';
import { runReport, applyItems, undoItems, denyItems, listItems, runAutopilot } from '../src/commands.js';
import { postToDiscord } from '../src/discord.js';
import { fit } from '../src/render.js';

const NOW = Date.parse('2026-01-10T00:00:00Z');
const FAKE_KEY = 'si_seller_TESTONLYnotarealkey';

/** A fake Surplus API holding two offers and one order book. Records every write. */
function fakeApi() {
  const offers = {
    cheap: { offer_id: 'cheap', model: 'model-a', provider: 'Acme', base_url: 'https://api.acme.test/v1', status: 'active', healthy: true, signed_discount_pct: 20, pricing_mode: 'cost_multiplier', cost_multiplier: 0.8, price_input_per_1m: 800_000, price_output_per_1m: 4_000_000, requests_24h: 30, requests_7d: 200, earned_7d_usdc: '100000000', updated_at: NOW - 5 * 86_400_000, api_key_hint: 'sk-...abcd' },
    idle: { offer_id: 'idle', model: 'model-a', provider: 'Acme', base_url: 'https://api.acme.test/v1', status: 'active', healthy: true, signed_discount_pct: -40, pricing_mode: 'cost_multiplier', cost_multiplier: 1.4, price_input_per_1m: 1_400_000, price_output_per_1m: 7_000_000, requests_24h: 0, requests_7d: 0, earned_7d_usdc: '0', updated_at: NOW - 9 * 86_400_000, api_key_hint: 'sk-...abcd' },
  };
  const writes = [];
  const seenAuth = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const auth = init.headers?.authorization ?? null;
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/v1/seller/offers') {
      seenAuth.push(auth);
      return json({ items: Object.values(offers), seller_platform_fee_bps: 0 });
    }
    if (u.pathname.startsWith('/v1/seller/offers/')) {
      const id = u.pathname.split('/').pop();
      if (init.method === 'PATCH') {
        const body = JSON.parse(init.body);
        writes.push({ id, body });
        if (body.cost_multiplier !== undefined) {
          offers[id].cost_multiplier = body.cost_multiplier;
          offers[id].signed_discount_pct = Math.round((1 - body.cost_multiplier) * 10_000) / 100;
        }
        if (body.status) offers[id].status = body.status;
      }
      return json(offers[id]);
    }
    if (u.pathname.startsWith('/api/markets/')) {
      assert.equal(auth, null, 'the public order book must be read without the seller key');
      return json({ offers: [
        { id: 'cheap', available: true, healthy: true, discount_pct: 20 },
        { id: 'rival', available: true, healthy: true, discount_pct: 8 },
      ], direct_price: { input_per_1m: 1_000_000, output_per_1m: 5_000_000 } });
    }
    return json({ error: 'not found' }, 404);
  };
  return { offers, writes, seenAuth, fetchImpl };
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yieldmaxx-test-'));
  const cfg = { ...DEFAULTS, costs: [{ match: { provider: 'acme' }, discountOffListPct: 25 }], ...extra, apiUrl: 'https://api.example.test', sellerKey: FAKE_KEY, stateDir: path.join(dir, '.yieldmaxx'), discordWebhook: null };
  return { cfg, dir };
}

test('report is read-only: no writes, no state file', async () => {
  const api = fakeApi();
  const { cfg } = setup();
  const { report, text } = await runReport(cfg, { fetchImpl: api.fetchImpl, now: NOW });
  assert.equal(api.writes.length, 0);
  assert.equal(fs.existsSync(cfg.stateDir), false);
  assert.deepEqual(report.recommendations.map((r) => r.rule).sort(), ['LEAVING_MONEY', 'OVERPRICED']);
  assert.match(text, /Yieldmaxx report/);
  const labelled = await runReport({ ...cfg, label: 'Account A' }, { fetchImpl: api.fetchImpl, now: NOW });
  assert.match(labelled.text, /Yieldmaxx report\*\* · Account A\n/);
  assert.ok(!text.includes(FAKE_KEY));
  assert.equal(api.seenAuth[0], `Bearer ${FAKE_KEY}`);
});

test('propose saves items and changes nothing; apply writes; undo restores', async () => {
  const api = fakeApi();
  const { cfg } = setup();
  const deps = { fetchImpl: api.fetchImpl, now: NOW };
  const { added } = await runReport(cfg, { ...deps, save: true });
  assert.equal(added.length, 2);
  assert.equal(api.writes.length, 0);

  const raise = added.find((i) => i.rule === 'LEAVING_MONEY');
  const [applied] = await applyItems(cfg, [raise.id], deps);
  assert.equal(applied.ok, true, applied.message);
  assert.equal(api.offers.cheap.signed_discount_pct, 15);
  assert.equal(api.writes.length, 1);

  // Proposing again does not touch the offer just changed (cooldown) or re-add the open one.
  const again = await runReport(cfg, { ...deps, save: true });
  assert.equal(again.added.length, 0);

  const [undone] = await undoItems(cfg, [raise.id], deps);
  assert.equal(undone.ok, true, undone.message);
  assert.equal(api.offers.cheap.cost_multiplier, 0.8);
  assert.equal(listItems(cfg, { all: true }).find((i) => i.id === raise.id).state, 'undone');
});

test('apply refuses when the offer changed since the proposal', async () => {
  const api = fakeApi();
  const { cfg } = setup();
  const deps = { fetchImpl: api.fetchImpl, now: NOW };
  const { added } = await runReport(cfg, { ...deps, save: true });
  const raise = added.find((i) => i.rule === 'LEAVING_MONEY');
  api.offers.cheap.signed_discount_pct = 11; // the seller edited it by hand in the meantime
  const [res] = await applyItems(cfg, [raise.id], deps);
  assert.equal(res.ok, false);
  assert.match(res.message, /changed since/);
  assert.equal(api.writes.length, 0);
});

test('apply refuses a target outside the allowed range, and unknown ids', async () => {
  const api = fakeApi();
  const { cfg } = setup();
  const deps = { fetchImpl: api.fetchImpl, now: NOW };
  const { added } = await runReport(cfg, { ...deps, save: true });
  const tight = { ...cfg, maxDiscountPct: 10 };
  const [res] = await applyItems(tight, [added.find((i) => i.rule === 'LEAVING_MONEY').id], deps);
  assert.equal(res.ok, false);
  assert.match(res.message, /outside your allowed range/);
  const [missing] = await applyItems(cfg, ['2020-01-01-9'], deps);
  assert.match(missing.message, /no such item/);
  assert.equal(api.writes.length, 0);
});

test('deny closes an item without touching the offer', async () => {
  const api = fakeApi();
  const { cfg } = setup();
  const deps = { fetchImpl: api.fetchImpl, now: NOW };
  const { added } = await runReport(cfg, { ...deps, save: true });
  const [res] = await denyItems(cfg, [added[0].id], deps);
  assert.equal(res.ok, true);
  assert.equal(api.writes.length, 0);
  const again = await runReport(cfg, { ...deps, save: true });
  assert.ok(!again.added.some((i) => i.offerId === added[0].offerId));
});

test('autopilot is off by default and applies only the listed rules when on', async () => {
  const api = fakeApi();
  const off = setup();
  const res = await runAutopilot(off.cfg, { fetchImpl: api.fetchImpl, now: NOW });
  assert.match(res.text, /Autopilot is off/);
  assert.equal(api.writes.length, 0);

  const on = setup({ autopilot: { enabled: true, rules: ['OVERPRICED'] } });
  const run = await runAutopilot(on.cfg, { fetchImpl: api.fetchImpl, now: NOW });
  assert.equal(run.results.length, 1);
  assert.deepEqual(api.writes.map((w) => w.id), ['idle']);
});

test('keys and webhook URLs are scrubbed from anything printable', async () => {
  assert.equal(redact(`Bearer ${FAKE_KEY}`), 'Bearer ***');
  assert.ok(!redact(`bad key ${FAKE_KEY} here`).includes('TESTONLY'));
  assert.ok(!redact('https://discord.com/api/webhooks/123/abcDEF').includes('abcDEF'));
  const fetchImpl = async () => new Response(`denied for ${FAKE_KEY}`, { status: 401 });
  await assert.rejects(request('https://api.example.test/x', { headers: { authorization: `Bearer ${FAKE_KEY}` }, fetchImpl }), (err) => !err.message.includes('TESTONLY') && /HTTP 401/.test(err.message));
});

test('a request that carries a key never follows a redirect', async () => {
  let seen;
  const fetchImpl = async (_url, init) => {
    seen = init.redirect;
    return new Response('{}', { status: 200 });
  };
  await request('https://api.example.test/x', { headers: { authorization: 'Bearer x' }, fetchImpl });
  assert.equal(seen, 'error');
  await request('https://api.example.test/x', { fetchImpl });
  assert.equal(seen, 'follow');
});

test('discord: only a Discord webhook URL is accepted, mentions are disabled, long text is cut', async () => {
  await assert.rejects(postToDiscord('https://example.test/hook', 'hi'), /not a Discord webhook/);
  let sent;
  const fetchImpl = async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response('{}', { status: 200 });
  };
  await postToDiscord('https://discord.com/api/webhooks/1/x', 'line\n'.repeat(1000), { fetchImpl });
  assert.ok(sent.content.length <= 2000);
  assert.deepEqual(sent.allowed_mentions, { parse: [] });
  assert.ok(fit('a\nb\nc', 100) === 'a\nb\nc');
});

test('config: secrets come from the environment only, and bad values are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yieldmaxx-cfg-'));
  fs.writeFileSync(path.join(dir, 'yieldmaxx.config.json'), JSON.stringify({ maxDiscountPct: 25, sellerKey: 'should-be-ignored', costs: [{ match: { provider: 'acme' }, discountOffListPct: 15 }] }));
  const cfg = loadConfig({ cwd: dir, env: { SURPLUS_SELLER_KEY: FAKE_KEY } });
  assert.equal(cfg.maxDiscountPct, 25);
  assert.equal(cfg.sellerKey, FAKE_KEY);
  assert.equal(cfg.apiUrl, 'https://api.surplusintelligence.ai');
  assert.equal(loadConfig({ cwd: dir, env: {} }).sellerKey, null);
  assert.throws(() => validateConfig({ ...DEFAULTS, minDiscountPct: 40 }), /above maxDiscountPct/);
  assert.throws(() => validateConfig({ ...DEFAULTS, costs: [{ match: {}, discountOffListPct: 10, credits: {} }] }), /exactly one/);
});
