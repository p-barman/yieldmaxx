import fs from 'node:fs';
import path from 'node:path';

/** Every tunable, with the value used when the config file does not set it. */
export const DEFAULTS = Object.freeze({
  // Discounts are percent off the Surplus reference price. A negative discount means priced above it.
  minDiscountPct: 0,
  maxDiscountPct: 30,
  // Kept between a price and its break-even.
  safetyMarginPct: 2,
  // Input tokens per output token, used to weigh input and output prices when cost is given per 1M tokens.
  inputTokensPerOutputToken: 3,
  // Largest change one recommendation may make (a loss is the exception: it goes straight to the floor).
  maxStepPct: 5,
  // "Leaving money": fires when you are cheaper than the next healthy offer by more than this.
  raiseGapPct: 3,
  // After a raise you stay this far below the next healthy offer.
  undercutPct: 0.5,
  // An offer needs this many requests in 7 days to count as "selling".
  minRequests7d: 20,
  // No second change to one offer inside this many hours.
  cooldownHours: 24,
  // Recommendations kept per run, ranked by dollars at stake.
  maxItems: 15,
  // How many order books to fetch at once.
  concurrency: 4,
  // Cost declarations, first match wins. See README "Telling it your cost".
  costs: [],
  // Optional provider billing readers. See README "Measured cost".
  billing: {},
  // Autopilot is off unless you turn it on and name the rules it may apply.
  autopilot: { enabled: false, rules: [] },
});

const NUMERIC = ['minDiscountPct', 'maxDiscountPct', 'safetyMarginPct', 'maxStepPct', 'raiseGapPct', 'undercutPct', 'minRequests7d', 'cooldownHours', 'maxItems', 'concurrency', 'inputTokensPerOutputToken'];

/** Load `.env` from the working directory if there is one. Values already in the environment win. */
export function loadDotEnv(cwd = process.cwd()) {
  const file = path.join(cwd, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

export function validateConfig(cfg) {
  for (const key of NUMERIC) {
    if (typeof cfg[key] !== 'number' || !Number.isFinite(cfg[key])) throw new Error(`config: ${key} must be a number`);
  }
  if (cfg.minDiscountPct > cfg.maxDiscountPct) throw new Error('config: minDiscountPct is above maxDiscountPct');
  if (cfg.maxDiscountPct >= 100) throw new Error('config: maxDiscountPct must be below 100');
  if (cfg.maxStepPct <= 0) throw new Error('config: maxStepPct must be above 0');
  if (!Array.isArray(cfg.costs)) throw new Error('config: costs must be a list');
  cfg.costs.forEach((c, i) => {
    if (!c || typeof c !== 'object' || !c.match || typeof c.match !== 'object') throw new Error(`config: costs[${i}] needs a "match" object`);
    const kinds = ['discountOffListPct', 'costPer1m', 'credits'].filter((k) => c[k] !== undefined);
    if (kinds.length !== 1) throw new Error(`config: costs[${i}] needs exactly one of discountOffListPct, costPer1m, credits`);
    if (c.discountOffListPct !== undefined && !(c.discountOffListPct >= 0 && c.discountOffListPct < 100)) throw new Error(`config: costs[${i}].discountOffListPct must be from 0 to below 100`);
    if (c.list !== undefined && (c.list !== 'openrouter' || c.discountOffListPct === undefined)) throw new Error(`config: costs[${i}].list may only be "openrouter", on a discountOffListPct entry`);
    if (c.costPer1m !== undefined && !(c.costPer1m.input >= 0 && c.costPer1m.output >= 0)) throw new Error(`config: costs[${i}].costPer1m needs input and output in USD`);
  });
  return cfg;
}

/**
 * Settings come from `yieldmaxx.config.json` (or the path in YIELDMAXX_CONFIG); secrets only from the environment.
 * Nothing here is ever written back to disk.
 */
export function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const file = env.YIELDMAXX_CONFIG ? path.resolve(cwd, env.YIELDMAXX_CONFIG) : path.join(cwd, 'yieldmaxx.config.json');
  let fromFile = {};
  if (fs.existsSync(file)) {
    try {
      fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`config: ${file} is not valid JSON (${err.message})`);
    }
  } else if (env.YIELDMAXX_CONFIG) {
    throw new Error(`config: ${file} not found`);
  }
  const cfg = validateConfig({
    ...DEFAULTS,
    ...fromFile,
    autopilot: { ...DEFAULTS.autopilot, ...(fromFile.autopilot ?? {}) },
    billing: { ...(fromFile.billing ?? {}) },
    costs: fromFile.costs ?? [],
  });
  return {
    ...cfg,
    configFile: fs.existsSync(file) ? file : null,
    // Shown in the report header. Useful when you run more than one account into one channel.
    label: String(env.YIELDMAXX_LABEL || fromFile.label || '').slice(0, 60) || null,
    apiUrl: (env.SURPLUS_API_URL || 'https://api.surplusintelligence.ai').replace(/\/+$/, ''),
    sellerKey: env.SURPLUS_SELLER_KEY || null,
    discordWebhook: env.YIELDMAXX_DISCORD_WEBHOOK || null,
    falBillingKey: env.FAL_BILLING_KEY || null,
    wavespeedBillingKey: env.WAVESPEED_BILLING_KEY || null,
    stateDir: path.resolve(cwd, env.YIELDMAXX_HOME || '.yieldmaxx'),
  };
}

export function requireSellerKey(cfg) {
  if (!cfg.sellerKey) throw new Error('SURPLUS_SELLER_KEY is not set. Put it in your environment or in a local .env file (never commit it).');
  return cfg.sellerKey;
}
