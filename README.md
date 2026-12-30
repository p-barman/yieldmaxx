# yieldmaxx

A pricing manager for sellers on [Surplus Intelligence](https://surplusintelligence.ai).

For every live offer it compares **what the offer costs you** with **the healthy offers competing on the same model right now**, and tells you what to change: stop a loss, match a market you can afford, or raise a price you are discounting more than you need to.

It runs on your machine, as a CLI or as a local MCP server for your agent. **Your keys never leave your environment. There is no hosted service and no database of ours.**

```text
**Yieldmaxx report** 2026-01-10 00:00 UTC
41 active offers on 17 models, 1 unhealthy. Last 7 days: $1,204.10 earned, 38,220 requests, average 14.2% off by dollars.
6 with no requests in 7 days, 3 priced above the reference, 9 cheapest on their model. Cost known for 35 of 41.

**Recommended changes (3)**
- `2026-01-10-1` **LOSS** model-a on acme (key ..abcd): 25% -> **18% off** ($31.40/week)
  At 25% off you are below break-even (20% off, you pay 20% below list).
- `2026-01-10-2` **LEAVING_MONEY** model-b on acme (key ..abcd): 20% -> **15% off** ($12.75/week)
  You are 12 points cheaper than the next healthy offer (8% off). Up to the amount shown per week if last week's volume repeats.
- `2026-01-10-3` **OVERPRICED** model-c on acme (key ..abcd): -40% -> **0% off**
  Priced 40% above the reference with no requests in 7 days. Buyers compare against the reference.
```

## Quick start

Needs Node 20.12 or newer.

```bash
git clone https://github.com/p-barman/yieldmaxx.git
cd yieldmaxx
npm install
cp .env.example .env                 # put your si_seller_ key in it
cp examples/yieldmaxx.config.json .  # tell it your cost (optional, see below)
node bin/yieldmaxx.js report
```

`report` is read-only. It changes nothing and saves nothing, so it is safe to run first.

## How a change gets made

Nothing is changed unless you say so, one item at a time.

| Step | Command | Touches your offers |
| --- | --- | --- |
| Look | `yieldmaxx report` | No |
| Save the recommendations as items | `yieldmaxx propose` | No |
| Approve the ones you want | `yieldmaxx apply 2026-01-10-1` | **Yes** |
| Dismiss the rest | `yieldmaxx deny 2026-01-10-2` | No |
| Change your mind (24 hours) | `yieldmaxx undo 2026-01-10-1` | **Yes** |

Before it writes, `apply` reads the offer again and skips it if anything changed since the proposal. After it writes, it reads the offer back and tells you if the result is not on target.

## Telling it your cost

Without a cost, yieldmaxx still compares you with the market and can tell you to *raise* a price, which cannot cause a loss. It will never *lower* one, because it cannot know where your loss starts.

Put your cost in `yieldmaxx.config.json`. The first matching entry wins. Match on any of `provider`, `model` (a trailing `*` is a prefix), `keyHint` (last four characters of the provider key, as Surplus shows it) and `host`.

```json
{
  "costs": [
    { "match": { "provider": "fal" }, "discountOffListPct": 15 },
    { "match": { "model": "my-finetune-*" }, "costPer1m": { "input": 0.10, "output": 0.40 } },
    { "match": { "keyHint": "abcd" }, "credits": { "maxDiscountPct": 40, "balanceUsd": 5000, "expiresAt": "2026-06-30T00:00:00Z" } }
  ]
}
```

| Entry | Use it when | What yieldmaxx does with it |
| --- | --- | --- |
| `discountOffListPct` | You pay the provider's list price less a negotiated percentage | Break-even is that percentage, adjusted for the Surplus seller fee |
| `costPer1m` | You know your cost per 1M input and output tokens in USD | Break-even weighs input and output at `inputTokensPerOutputToken` (default 3) against your offer's own prices |
| `credits` | You hold prepaid or expiring credits, so the next token costs you nothing extra | No break-even. Your `maxDiscountPct` is the floor, and it warns when the balance will outlast the expiry |

`discountOffListPct` assumes the Surplus reference price for the model equals your provider's list price. That is not always true: the reference is often the model maker's own list price, and a provider that resells OpenRouter bills OpenRouter's price, which can be far lower. Get this wrong and healthy offers show up as `LOSS`.

If your provider bills OpenRouter's prices, say so. yieldmaxx then reads the public OpenRouter price list (no key is sent) and works your cost out from that:

```json
{ "match": { "provider": "fal" }, "discountOffListPct": 15, "list": "openrouter" }
```

A model that OpenRouter does not list falls back to the reference price. For anything else, use `costPer1m`.

## The rules

| Rule | Fires when | Recommends |
| --- | --- | --- |
| `LOSS` | Your discount is deeper than your break-even | Reprice to the floor, or pause if no allowed discount covers cost |
| `KEY_LOSS` | A provider billed a key more than its offers earned (needs a billing key) | Reprice that key's deepest offers to the key's break-even |
| `PRICED_OUT` | No requests in 7 days, healthy offers are cheaper, and your floor lets you match | Move toward the best healthy offer |
| `OVERPRICED` | Priced above the reference with no requests in 7 days, and your cost allows the reference | Reprice to the reference |
| `LEAVING_MONEY` | Selling, and cheaper than the next healthy offer by more than `raiseGapPct` | Raise to just under that offer |
| `CREDITS_EXPIRING` | At this pace a declared credit balance will not be used before it expires | Deepen the discount, up to your maximum |
| `CANNOT_COMPETE` | Competitors are below your floor | Nothing. Holding is right; chasing would lose money |
| `NEEDS_COST` | A lower price might help, but no cost was given | Nothing. Add a cost entry |
| `UNHEALTHY` | The offer is failing health checks | Nothing. Fix the offer first; price is not the problem |

Limits that hold for every rule:

- A price is never recommended below your floor, and `apply` re-checks your `minDiscountPct` to `maxDiscountPct` range at the moment it writes.
- At most `maxStepPct` (5) points per change. A loss is the exception: it goes straight to the floor.
- One change per offer per `cooldownHours` (24), whoever made it. A price moved yesterday has not shown its effect yet.
- A competitor is an offer a buyer could be routed to right now: available, healthy, and not one of your own.
- Dollar figures are "if last week's volume repeats". They are estimates, not promises.

All tunables and their defaults are in [`src/config.js`](src/config.js).

## Use it from your agent (MCP)

yieldmaxx is also a local MCP server over stdio. Add it to Claude Code:

```bash
claude mcp add yieldmaxx --env SURPLUS_SELLER_KEY=si_seller_your_key -- node /absolute/path/to/yieldmaxx/bin/yieldmaxx.js mcp
```

Or to any client that takes a JSON server entry:

```json
{
  "mcpServers": {
    "yieldmaxx": {
      "command": "node",
      "args": ["/absolute/path/to/yieldmaxx/bin/yieldmaxx.js", "mcp"],
      "env": { "SURPLUS_SELLER_KEY": "si_seller_your_key", "YIELDMAXX_CONFIG": "/absolute/path/to/yieldmaxx.config.json", "YIELDMAXX_HOME": "/absolute/path/to/.yieldmaxx" }
    }
  }
}
```

| Tool | Changes offers |
| --- | --- |
| `yieldmaxx_report`, `yieldmaxx_items`, `yieldmaxx_rules` | No |
| `yieldmaxx_propose`, `yieldmaxx_deny` | No (they save or close items locally) |
| `yieldmaxx_apply`, `yieldmaxx_undo` | **Yes** |

The two tools that change offers are marked destructive, so a well-behaved client asks you before calling them. Keep that prompt on.

### Run it as a daily routine

Schedule your agent with the prompt in [`examples/routine-prompt.md`](examples/routine-prompt.md). It proposes, posts the report, and stops; you approve by telling your agent which ids to apply. Or skip the agent and use cron:

```bash
0 17 * * * cd /path/to/yieldmaxx && node bin/yieldmaxx.js propose --post
```

## Discord

Set `YIELDMAXX_DISCORD_WEBHOOK` to a channel webhook URL and add `--post` to `report`, `propose` or `autopilot`.

Running more than one account into one channel? Set `YIELDMAXX_LABEL` (or `"label"` in the config) and each report says which account it is.

A webhook can only post. It cannot read reactions, so approving a change happens in the CLI or through your agent, not in Discord.

## Measured cost (optional, experimental)

A declared cost is what you believe you pay. A provider's bill is what you paid, and it includes requests no buyer was charged for (failed, cut off, retried), so a key can lose money with every offer priced above break-even.

With a read-only billing key, yieldmaxx reads the provider's own bill for the last 7 days and compares it, per provider key, with what that key's offers earned.

```json
{
  "billing": {
    "fal": { "keyNames": { "my-fal-key-name": "abcd" }, "ignore": ["a-key-not-listed-on-surplus"] },
    "wavespeed": { "keyNames": { "my-wavespeed-key-name": "wxyz" } }
  }
}
```

`keyNames` maps the name of a key in your provider account to the last four characters of that key as listed on Surplus. Set `FAL_BILLING_KEY` or `WAVESPEED_BILLING_KEY` in your environment.

- The readers only read billing. They never submit a job.
- The two 7-day windows are not cut at the same instant, so treat a small difference as noise. A reprice is proposed only when the bill is more than 2% above earnings.
- A busy WaveSpeed account is thousands of billing pages a week. Finished days are cached under `.yieldmaxx/` as totals per key name.

## Autopilot

Off by default. To let yieldmaxx apply some rules without asking:

```json
{ "autopilot": { "enabled": true, "rules": ["LOSS", "OVERPRICED"] } }
```

`yieldmaxx autopilot` then proposes as usual and applies only items from the listed rules. Everything else stays open for you. Every limit above still applies, and `undo` works for 24 hours. Start with `LOSS` only.

## Security

- **Keys stay local.** They are read from your environment or a local `.env`. They are never written to disk by yieldmaxx, never put in the config file, and scrubbed from every error and report.
- **Where data goes.** Only to `api.surplusintelligence.ai`, to your providers' billing APIs if you configure them, and to your Discord webhook if you set one. Nothing else.
- **The order book is read without your key.** It is a public endpoint.
- **A request that carries a key never follows a redirect.**
- **Local state** (`.yieldmaxx/state.json`) holds offer ids, models, prices and discounts so that `undo` can work. It holds no key. It is git-ignored.
- **Use a dedicated seller key** for yieldmaxx so you can revoke it on its own.
- **Never commit** `.env`, `yieldmaxx.config.json` or `.yieldmaxx/`. The `.gitignore` here already excludes them, and `npm run check:secrets` scans tracked files for key-shaped strings.

## What it does not do

- It does not create offers, rotate keys, or touch payouts.
- It does not know your cost unless you tell it or connect a bill.
- It does not see other sellers' identities or sales. Competing offers come from the public order book, which carries neither.
- It does not predict demand. A raise is recommended on the gap to the next offer, not on a forecast.

## Development

```bash
npm test                # node:test, no network
npm run check:secrets   # fails if a tracked file contains a key-shaped string
```

## License

MIT. This is an independent tool for the Surplus Intelligence seller API; use it at your own risk and check each recommendation before applying it.
