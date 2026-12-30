import { RULES } from './rules.js';

const usd = (v) => (v === null || v === undefined ? 'n/a' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v) => (v === null || v === undefined ? 'n/a' : `${v}%`);
const key = (hint) => (hint ? ` (key ..${hint})` : '');

function line(r, id) {
  const head = id ? `\`${id}\` ` : '';
  const what = r.action === 'reprice' ? `${pct(r.fromPct)} -> **${pct(r.toPct)} off**` : r.action === 'pause' ? '**pause**' : `${pct(r.fromPct)} off, no change`;
  const money = r.weeklyUsd ? ` (${usd(r.weeklyUsd)}/week)` : '';
  return `- ${head}**${r.rule}** ${r.model} on ${r.provider}${key(r.keyHint)}: ${what}${money}\n  ${r.reason}`;
}

/** The report as Markdown. `items` are saved proposals, when there are any, so their ids can be shown. */
export function renderReport(report, items = []) {
  const s = report.summary;
  const idByOffer = new Map(items.map((i) => [i.offerId, i.id]));
  const out = [];
  out.push(`**Yieldmaxx report**${s.label ? ` · ${s.label}` : ''} ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC`);
  out.push(`${s.active} active offers on ${s.models} models, ${s.unhealthy} unhealthy. Last 7 days: ${usd(s.earned7dUsd)} earned, ${s.requests7d.toLocaleString('en-US')} requests${s.avgDiscountPctByDollars === null ? '' : s.avgDiscountPctByDollars < 0 ? `, sold on average ${pct(-s.avgDiscountPctByDollars)} above the reference by dollars` : `, average ${pct(s.avgDiscountPctByDollars)} off by dollars`}.`);
  out.push(`${s.noRequests7d} with no requests in 7 days, ${s.aboveReference} priced above the reference, ${s.cheapestOnModel} cheapest on their model. Cost known for ${s.costKnown} of ${s.active}.`);

  if (report.keyFindings.length) {
    out.push('', '**Measured cost by provider key (7 days)**');
    for (const f of report.keyFindings) {
      const compared = f.netUsd === null ? '' : `, earned ${usd(f.earnedUsd)}, net ${f.netUsd < 0 ? '-' : '+'}${usd(Math.abs(f.netUsd))}`;
      out.push(`- ${f.provider} ..${f.keyHint}: billed ${usd(f.billedUsd)}${compared}${f.note ? `\n  ${f.note}` : ''}`);
    }
  }

  const act = report.recommendations.filter((r) => r.action !== 'none');
  const info = report.recommendations.filter((r) => r.action === 'none');
  out.push('', `**Recommended changes (${act.length})**`);
  out.push(act.length ? act.map((r) => line(r, idByOffer.get(r.offerId))).join('\n') : 'None. Nothing here needs a price change.');
  if (info.length) out.push('', `**For your information (${info.length})**`, info.map((r) => line(r)).join('\n'));
  if (s.findings > s.shown) out.push('', `${s.findings - s.shown} more finding(s) not shown (maxItems is ${s.shown}).`);
  if (report.notes.length) out.push('', '**Notes**', report.notes.map((n) => `- ${n}`).join('\n'));
  if (s.needsCost) out.push('', `**Needs your cost (${s.needsCost})**`, `${s.needsCost} offer(s) are not selling while cheaper healthy offers exist, or sit above the reference (for example ${s.needsCostModels.join(', ')}). No cost is set for them, so yieldmaxx will not lower their price. Add them under "costs" in yieldmaxx.config.json.`);
  else if (s.costKnown < s.active) out.push('', `No cost is set for ${s.active - s.costKnown} offer(s), so no rule will lower their price. Add them under "costs" in yieldmaxx.config.json.`);
  return out.join('\n');
}

export function renderRules() {
  return Object.entries(RULES).map(([name, text]) => `- ${name}: ${text}`).join('\n');
}

/** Cut a report to fit a size limit without breaking a line in half. */
export function fit(text, max) {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const kept = [];
  let size = 0;
  const tail = '\n(cut to fit; run `yieldmaxx report` for the rest)';
  for (const l of lines) {
    if (size + l.length + 1 > max - tail.length) break;
    kept.push(l);
    size += l.length + 1;
  }
  return kept.join('\n') + tail;
}
