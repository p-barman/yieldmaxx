#!/usr/bin/env node
import { loadConfig, loadDotEnv } from '../src/config.js';
import { redact } from '../src/http.js';
import { runReport, listItems, applyItems, undoItems, denyItems, runAutopilot } from '../src/commands.js';
import { renderRules } from '../src/render.js';

const HELP = `yieldmaxx: pricing manager for Surplus Intelligence sellers

Usage
  yieldmaxx report [--json] [--post]   Read-only report. Changes nothing, saves nothing.
                   [--details]         Add the reason for every line.
  yieldmaxx propose [--post]           Report, and save each recommended change as an item with an id.
  yieldmaxx items [--all]              List open and recently applied items.
  yieldmaxx apply <id...>              Apply items you approve. This changes live offers.
  yieldmaxx deny <id...>               Dismiss items. Not proposed again for 3 days.
  yieldmaxx undo <id...>               Put an applied item back (24 hours).
  yieldmaxx autopilot [--post]         Propose, then apply only the rules listed under "autopilot".
  yieldmaxx rules                      What each rule means.
  yieldmaxx mcp                        Run as a local MCP server over stdio.

Environment (or a local .env file, never committed)
  SURPLUS_SELLER_KEY          required. Your si_seller_ key.
  YIELDMAXX_DISCORD_WEBHOOK   optional. Where --post sends the report.
  FAL_BILLING_KEY             optional. Read-only billing key, for measured fal cost.
  WAVESPEED_BILLING_KEY       optional. Read-only billing key, for measured WaveSpeed cost.
  YIELDMAXX_LABEL             optional. A name shown in the report header, for when you run several accounts.
  YIELDMAXX_CONFIG            optional. Path to the config file (default ./yieldmaxx.config.json).
  YIELDMAXX_HOME              optional. Where local state is kept (default ./.yieldmaxx).
`;

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith('--')));
  const args = rest.filter((a) => !a.startsWith('--'));
  if (!command || command === 'help' || flags.has('--help') || command === '--help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === 'rules') {
    process.stdout.write(`${renderRules()}\n`);
    return 0;
  }

  loadDotEnv();
  const cfg = loadConfig();
  const post = flags.has('--post');
  const print = (results) => {
    for (const r of results) process.stdout.write(`${r.message}\n`);
    return results.every((r) => r.ok) ? 0 : 1;
  };
  const needIds = () => {
    if (!args.length) throw new Error(`${command} needs at least one item id. Run "yieldmaxx items" to see them.`);
    return args;
  };

  switch (command) {
    case 'report': {
      const { report, text } = await runReport(cfg, { post, details: flags.has('--details') });
      process.stdout.write(flags.has('--json') ? `${JSON.stringify({ summary: report.summary, keyFindings: report.keyFindings, recommendations: report.recommendations, notes: report.notes }, null, 2)}\n` : `${text}\n`);
      return 0;
    }
    case 'propose': {
      const { text, added } = await runReport(cfg, { save: true, post, details: flags.has('--details') });
      process.stdout.write(`${text}\n\n${added.length} new item(s) saved. Nothing was changed. Apply with: yieldmaxx apply <id>\n`);
      return 0;
    }
    case 'items': {
      const items = listItems(cfg, { all: flags.has('--all') });
      if (!items.length) process.stdout.write('No items.\n');
      for (const i of items) process.stdout.write(`${i.id} [${i.state}] ${i.rule} ${i.model}: ${i.action}${i.toPct === null ? '' : ` ${i.fromPct}% -> ${i.toPct}% off`}\n`);
      return 0;
    }
    case 'apply':
      return print(await applyItems(cfg, needIds()));
    case 'undo':
      return print(await undoItems(cfg, needIds()));
    case 'deny':
      return print(await denyItems(cfg, needIds()));
    case 'autopilot': {
      const { text, results } = await runAutopilot(cfg, { post });
      process.stdout.write(`${text}\n`);
      return results.length ? print(results) : 0;
    }
    case 'mcp': {
      const { serveStdio } = await import('../src/mcp.js');
      await serveStdio(cfg);
      return null;
    }
    default:
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`yieldmaxx: ${redact(err?.message ?? String(err))}\n`);
    process.exitCode = 1;
  },
);
