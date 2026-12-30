import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { redact } from './http.js';
import { runReport, listItems, applyItems, undoItems, denyItems } from './commands.js';
import { renderRules } from './render.js';

// A local MCP server over stdio. It runs on your machine with keys from your environment; nothing is sent
// anywhere except the Surplus API and, if you set them up, your providers' billing APIs and your Discord webhook.

const text = (t) => ({ content: [{ type: 'text', text: redact(t) }] });
const fail = (err) => ({ isError: true, content: [{ type: 'text', text: redact(err?.message ?? String(err)) }] });
const guard = (fn) => async (args) => {
  try {
    return await fn(args ?? {});
  } catch (err) {
    return fail(err);
  }
};
const ids = z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}-\d+$/)).min(1).max(50).describe('Item ids, for example ["2026-01-05-1"]');
const lines = (results) => results.map((r) => r.message).join('\n');

export function createServer(cfg, deps = {}) {
  const server = new McpServer({ name: 'yieldmaxx', version: '0.1.0' });

  server.registerTool(
    'yieldmaxx_report',
    {
      title: 'Yield report',
      description: 'Read-only. Compares every active offer with your declared or measured cost and with the healthy offers on the same model, and returns a Markdown report with recommended changes. Changes nothing and saves nothing.',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async () => text((await runReport(cfg, deps)).text)),
  );

  server.registerTool(
    'yieldmaxx_propose',
    {
      title: 'Propose changes',
      description: 'Runs the report and saves each recommended change as an open item with an id. Changes no offer. Show the items to the seller and apply only the ones they approve.',
      inputSchema: { post_to_discord: z.boolean().optional().describe('Also post the report to the configured Discord webhook') },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    guard(async ({ post_to_discord: post }) => {
      const { text: body, added } = await runReport(cfg, { ...deps, save: true, post: post === true });
      return text(`${body}\n\n${added.length} new item(s) saved. Nothing was changed.`);
    }),
  );

  server.registerTool(
    'yieldmaxx_items',
    {
      title: 'List items',
      description: 'Lists saved items: open ones waiting for a decision and applied ones that can still be undone.',
      inputSchema: { all: z.boolean().optional().describe('Include denied, stale and undone items') },
      annotations: { readOnlyHint: true },
    },
    guard(async ({ all }) => {
      const items = listItems(cfg, { all: all === true });
      if (!items.length) return text('No items.');
      return text(items.map((i) => `${i.id} [${i.state}] ${i.rule} ${i.model}: ${i.action}${i.toPct === null ? '' : ` ${i.fromPct}% -> ${i.toPct}% off`}`).join('\n'));
    }),
  );

  server.registerTool(
    'yieldmaxx_apply',
    {
      title: 'Apply approved items',
      description: 'CHANGES LIVE OFFERS. Reprices or pauses the offers behind the given item ids. Call it only for items the seller has explicitly approved in this conversation. Each offer is re-read first and skipped if it changed since the proposal.',
      inputSchema: { ids },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    guard(async ({ ids: list }) => text(lines(await applyItems(cfg, list, deps)))),
  );

  server.registerTool(
    'yieldmaxx_undo',
    {
      title: 'Undo applied items',
      description: 'CHANGES LIVE OFFERS. Restores the price or status an offer had before an item was applied. Works for 24 hours, and only if nothing else changed the offer since.',
      inputSchema: { ids },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    guard(async ({ ids: list }) => text(lines(await undoItems(cfg, list, deps)))),
  );

  server.registerTool(
    'yieldmaxx_deny',
    {
      title: 'Deny items',
      description: 'Marks open items as denied. Changes no offer. A denied offer is not proposed again for 3 days.',
      inputSchema: { ids },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    guard(async ({ ids: list }) => text(lines(await denyItems(cfg, list, deps)))),
  );

  server.registerTool(
    'yieldmaxx_rules',
    {
      title: 'Explain the rules',
      description: 'Lists every rule yieldmaxx can fire and the limits currently in force.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    guard(async () =>
      text(
        `${renderRules()}\n\nLimits: discounts stay from ${cfg.minDiscountPct}% to ${cfg.maxDiscountPct}% off; at most ${cfg.maxStepPct} points per change; ${cfg.cooldownHours}h between changes to one offer; ${cfg.safetyMarginPct} points kept above break-even. Cost entries configured: ${cfg.costs.length}.`,
      ),
    ),
  );

  return server;
}

export async function serveStdio(cfg) {
  const server = createServer(cfg);
  await server.connect(new StdioServerTransport());
}
