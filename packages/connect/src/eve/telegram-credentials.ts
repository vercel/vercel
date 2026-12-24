import type { TelegramChannelCredentials } from 'eve/channels/telegram';

import { createConnectWebhookVerifier } from '../chat/webhook-verifier.js';

import {
  getToken,
  type ConnectOptions,
  type ConnectTokenParams,
} from '../index.js';

/**
 * Token parameters accepted by {@link connectTelegramCredentials}.
 *
 * Mirrors {@link ConnectTokenParams} from `@vercel/connect`, minus
 * `subject`. Telegram bot tokens are app-scoped, so this helper pins the
 * subject to `{ type: "app" }`.
 */
export type ConnectTelegramCredentialsParams = Omit<
  ConnectTokenParams,
  'subject'
>;

/**
 * Build {@link TelegramChannelCredentials} backed by a Vercel Connect
 * Telegram connector.
 *
 * Connect registers the bot's webhook, checks Telegram's secret-token header,
 * and forwards each update with a Vercel OIDC token. `webhookVerifier`
 * validates that token, so the eve deployment needs neither
 * `TELEGRAM_BOT_TOKEN` nor `TELEGRAM_WEBHOOK_SECRET_TOKEN`.
 *
 * ```ts
 * import { connectTelegramCredentials } from '@vercel/connect/eve';
 * import { telegramChannel } from 'eve/channels/telegram';
 *
 * export default telegramChannel({
 *   botUsername: 'my_bot',
 *   credentials: connectTelegramCredentials('telegram/my-agent'),
 * });
 * ```
 */
export function connectTelegramCredentials(
  connector: string,
  params: ConnectTelegramCredentialsParams = {},
  options?: ConnectOptions
): TelegramChannelCredentials {
  return {
    botToken: () =>
      getToken(connector, { ...params, subject: { type: 'app' } }, options),
    webhookVerifier: createConnectWebhookVerifier({ connector }),
  };
}
