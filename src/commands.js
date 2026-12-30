import { requireSellerKey } from './config.js';
import { SurplusClient } from './surplus.js';
import { buildReport } from './engine.js';
import { renderReport } from './render.js';
import { loadState, saveState, recentlyChanged, addProposals, findItem } from './state.js';
import { applyItem, undoItem, denyItem } from './actions.js';
import { postToDiscord } from './discord.js';

// One implementation behind both the CLI and the MCP server.

const clientFor = (cfg, deps) => deps.client ?? new SurplusClient({ apiUrl: cfg.apiUrl, sellerKey: requireSellerKey(cfg), fetchImpl: deps.fetchImpl });

/** Read-only. Saves nothing unless `save` is set, and never changes an offer. */
export async function runReport(cfg, { save = false, post = false, details = false, ...deps } = {}) {
  const now = deps.now ?? Date.now();
  const client = clientFor(cfg, deps);
  const state = loadState(cfg.stateDir);
  const report = await buildReport(cfg, { ...deps, client, now, recentlyChanged: recentlyChanged(state, cfg.cooldownHours, now) });
  let added = [];
  if (save) {
    added = addProposals(state, report.recommendations, report.rows, now);
    saveState(cfg.stateDir, state, now);
  }
  const open = state.items.filter((i) => i.state === 'open');
  const text = renderReport(report, open, { details });
  if (post) await postToDiscord(cfg.discordWebhook, text, deps);
  return { report, text, added, open };
}

export function listItems(cfg, { all = false } = {}) {
  const items = loadState(cfg.stateDir).items;
  return all ? items : items.filter((i) => i.state === 'open' || i.state === 'applied');
}

async function each(cfg, ids, deps, fn) {
  const now = deps.now ?? Date.now();
  const client = clientFor(cfg, deps);
  const state = loadState(cfg.stateDir);
  const results = [];
  for (const id of ids) {
    const item = findItem(state, id);
    if (!item) {
      results.push({ ok: false, message: `${id}: no such item.` });
      continue;
    }
    try {
      results.push(await fn(client, item, now));
    } catch (err) {
      results.push({ ok: false, message: `${id}: failed (${err.message}).` });
    }
    // Saved after every item, so a crash half way never loses what was already changed.
    saveState(cfg.stateDir, state, now);
  }
  return results;
}

export const applyItems = (cfg, ids, deps = {}) => each(cfg, ids, deps, (client, item, now) => applyItem(client, item, cfg, now));
export const undoItems = (cfg, ids, deps = {}) => each(cfg, ids, deps, (client, item, now) => undoItem(client, item, now));
export const denyItems = (cfg, ids, deps = {}) => each(cfg, ids, { ...deps, client: deps.client ?? {} }, async (_client, item, now) => denyItem(item, now));

/** Propose, then apply only the rules the seller listed under autopilot. Off unless autopilot.enabled is true. */
export async function runAutopilot(cfg, deps = {}) {
  if (!cfg.autopilot?.enabled) return { text: 'Autopilot is off. Set "autopilot": {"enabled": true, "rules": [...]} in yieldmaxx.config.json to use it.', results: [] };
  const allowed = new Set(cfg.autopilot.rules ?? []);
  const { added, text } = await runReport(cfg, { ...deps, save: true });
  const ids = added.filter((i) => allowed.has(i.rule)).map((i) => i.id);
  const results = ids.length ? await applyItems(cfg, ids, deps) : [];
  return { text, results };
}
