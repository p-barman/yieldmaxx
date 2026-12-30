// Public list prices from outside Surplus. Used when your provider bills against a list that is not the Surplus reference
// (for example a provider that resells OpenRouter). No key is sent: this is a public catalogue.
import { request } from './http.js';

/** @returns {Promise<Map<string, {input: number, output: number}>>} USD per 1M tokens, keyed by the model name after the vendor prefix. */
export async function openRouterPrices({ fetchImpl = fetch } = {}) {
  const data = await request('https://openrouter.ai/api/v1/models', { fetchImpl, label: 'OpenRouter prices', timeoutMs: 30_000 });
  const prices = new Map();
  const clash = new Set();
  for (const m of data.data ?? []) {
    const id = String(m.id ?? '');
    // Aliases and variants (:free, :batch) are not the list price.
    if (!id.includes('/') || id.startsWith('~') || id.includes(':')) continue;
    const input = Number(m.pricing?.prompt) * 1e6;
    const output = Number(m.pricing?.completion) * 1e6;
    if (!(input > 0) || !(output > 0)) continue;
    const name = id.slice(id.indexOf('/') + 1).toLowerCase();
    const seen = prices.get(name);
    if (seen && (seen.input !== input || seen.output !== output)) clash.add(name);
    prices.set(name, { input, output });
  }
  // Two vendors with two prices under one name: do not guess.
  return new Map([...prices].filter(([name]) => !clash.has(name)));
}
