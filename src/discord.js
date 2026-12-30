import { request } from './http.js';
import { fit } from './render.js';

const DISCORD_LIMIT = 2000;

/**
 * Post text to a Discord channel webhook. A webhook can only post: it cannot read reactions, so approving
 * a change happens in the CLI or through your agent, not in Discord.
 */
export async function postToDiscord(webhookUrl, text, { fetchImpl = fetch } = {}) {
  if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(webhookUrl ?? '')) {
    throw new Error('YIELDMAXX_DISCORD_WEBHOOK is not a Discord webhook URL');
  }
  // allowed_mentions is empty so a model name can never ping a role or @everyone.
  await request(`${webhookUrl}?wait=true`, { method: 'POST', body: { content: fit(text, DISCORD_LIMIT - 50), allowed_mentions: { parse: [] } }, fetchImpl, label: 'Discord post', retries: 1 });
}
