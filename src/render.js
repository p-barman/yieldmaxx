import { RULES } from './rules.js';

const usd = (v) => (v === null || v === undefined ? 'n/a' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const signed = (v) => `${v < 0 ? '-' : '+'}${usd(Math.abs(v))}`;
const small = (v) => (v > 0 && v < 0.01 ? '<$0.01' : usd(v ?? 0));
const pct = (v) => (v === null || v === undefined ? 'n/a' : `${Math.round(v * 10) / 10}%`);
const num = (v) => Number(v).toLocaleString('en-US');
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** One icon and one plain line per rule, shown as the heading of its group. */
const GROUPS = {
  LOSS: ['🔴', 'priced below your break-even'],
  KEY_LOSS: ['🔴', 'the provider billed this key more than it earned'],
  PRICED_OUT: ['🟠', 'not selling, and cheaper healthy offers exist'],
  OVERPRICED: ['🟠', 'above the reference price and not selling'],
  LEAVING_MONEY: ['🟢', 'selling well with room to raise the price'],
  CREDITS_EXPIRING: ['⏳', 'credits will expire before they are used'],
  UNHEALTHY: ['🚑', 'failing health checks, so buyers are not routed to it'],
  CANNOT_COMPETE: ['⚪', 'cannot reach the market price without selling below cost'],
  NEEDS_COST: ['❓', 'no cost set, so no price cut is suggested'],
};

/** A fixed-width table inside a code block: the only way to line columns up in Discord and in a terminal. */
function table(header, rows, rightFrom = 2) {
  const all = [header, ...rows];
  const width = header.map((_, c) => Math.max(...all.map((r) => String(r[c]).length)));
  const fmt = (r) => r.map((cell, c) => (c >= rightFrom ? String(cell).padStart(width[c]) : String(cell).padEnd(width[c]))).join('  ').trimEnd();
  return ['```', fmt(header), ...rows.map(fmt), '```'].join('\n');
}

function group(rule, recs, idByOffer, details) {
  const [icon, text] = GROUPS[rule] ?? ['•', ''];
  const withIds = recs.some((r) => idByOffer.has(r.offerId));
  const acts = recs.some((r) => r.action !== 'none');
  const header = [...(withIds ? ['ID'] : []), 'Model', 'Key', 'Now', ...(acts ? ['To'] : []), 'Earned 7d'];
  const rows = recs.map((r) => [
    ...(withIds ? [idByOffer.get(r.offerId) ?? ''] : []),
    clip(r.model, 26),
    r.keyHint ? `..${r.keyHint}` : r.provider,
    pct(r.fromPct),
    ...(acts ? [r.action === 'pause' ? 'pause' : r.action === 'reprice' ? pct(r.toPct) : 'keep'] : []),
    small(r.earned7dUsd),
  ]);
  const out = [`${icon} **${rule}** · ${recs.length} · ${text}`, table(header, rows, withIds ? 3 : 2)];
  if (details) out.push(recs.map((r) => `- ${r.model}: ${r.reason}`).join('\n'));
  return out.join('\n');
}

function grouped(recs, idByOffer, details) {
  const byRule = new Map();
  for (const r of recs) byRule.set(r.rule, [...(byRule.get(r.rule) ?? []), r]);
  const order = Object.keys(GROUPS);
  return [...byRule].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([rule, list]) => group(rule, list, idByOffer, details)).join('\n');
}

/**
 * The report as Markdown that reads well in Discord and in a terminal.
 * `items` are saved proposals, when there are any, so their ids can be shown. `details` adds the reason for every line.
 */
export function renderReport(report, items = [], { details = false } = {}) {
  const s = report.summary;
  const idByOffer = new Map(items.map((i) => [i.offerId, i.id]));
  const out = [];
  out.push(`📊 **Yieldmaxx report**${s.label ? ` · ${s.label}` : ''}`);
  out.push(`🕐 ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC`);

  out.push('', '**Snapshot**');
  out.push(`🟢 **${num(s.active)}** active offers on ${num(s.models)} models`);
  if (s.unhealthy) out.push(`🚑 **${num(s.unhealthy)}** unhealthy`);
  out.push(`💵 **${usd(s.earned7dUsd)}** earned in 7 days`);
  out.push(`📨 **${num(s.requests7d)}** requests in 7 days`);
  if (s.avgDiscountPctByDollars !== null) out.push(s.avgDiscountPctByDollars < 0 ? `🏷️ Sold **${pct(-s.avgDiscountPctByDollars)} above** the reference on average, by dollars` : `🏷️ **${pct(s.avgDiscountPctByDollars)}** average discount, by dollars`);
  out.push(`😴 **${num(s.noRequests7d)}** with no requests in 7 days`);
  out.push(`📈 **${num(s.aboveReference)}** priced above the reference`);
  out.push(`🥇 **${num(s.cheapestOnModel)}** cheapest on their model`);
  out.push(`🧾 Cost known for **${num(s.costKnown)}** of ${num(s.active)}`);

  if (report.keyFindings.length) {
    out.push('', '**Provider bills, 7 days**');
    out.push(table(['Key', 'Billed', 'Earned', 'Net'], report.keyFindings.map((f) => [`${f.provider} ..${f.keyHint}`, usd(f.billedUsd), f.netUsd === null ? 'n/a' : usd(f.earnedUsd), f.netUsd === null ? 'n/a' : signed(f.netUsd)]), 1));
    for (const f of report.keyFindings) if (f.note) out.push(`⏳ ..${f.keyHint}: ${f.note}`);
  }

  const act = report.recommendations.filter((r) => r.action !== 'none');
  const info = report.recommendations.filter((r) => r.action === 'none');
  out.push('', `**Recommended changes (${act.length})**`);
  out.push(act.length ? grouped(act, idByOffer, details) : '✅ None. Nothing here needs a price change.');
  if (info.length) out.push('', `**For your information (${info.length})**`, grouped(info, idByOffer, details));
  if (s.findings > s.shown) out.push(`➕ ${s.findings - s.shown} more not shown. Raise \`maxItems\` to see them.`);

  if (s.needsCost) {
    out.push('', `❓ **Needs your cost (${s.needsCost})**`);
    out.push(`- ${s.needsCost} offers are not selling while cheaper offers exist, or sit above the reference`);
    out.push(`- For example: ${s.needsCostModels.join(', ')}`);
    out.push('- No cost is set for them, so no price cut is suggested');
    out.push('- Fix: add them under `costs` in `yieldmaxx.config.json`');
  } else if (s.costKnown < s.active) {
    out.push('', `❓ No cost is set for ${s.active - s.costKnown} offers, so no price cut is suggested for them. Add them under \`costs\` in \`yieldmaxx.config.json\`.`);
  }
  if (report.notes.length) out.push('', '**Notes**', report.notes.map((n) => `📝 ${n}`).join('\n'));
  return out.join('\n');
}

export function renderRules() {
  return Object.entries(RULES).map(([name, text]) => `- ${GROUPS[name]?.[0] ?? '•'} ${name}: ${text}`).join('\n');
}

/** Cut a report to fit a size limit without breaking a line in half or leaving a code block open. */
export function fit(text, max) {
  if (text.length <= max) return text;
  const tail = '\n(cut to fit; run `yieldmaxx report` for the rest)';
  const kept = [];
  let size = 0;
  for (const l of text.split('\n')) {
    if (size + l.length + 1 > max - tail.length - 4) break;
    kept.push(l);
    size += l.length + 1;
  }
  const open = kept.filter((l) => l === '```').length % 2 === 1;
  return kept.join('\n') + (open ? '\n```' : '') + tail;
}
