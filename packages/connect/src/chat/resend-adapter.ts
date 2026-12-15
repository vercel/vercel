import {
  getToken,
  type ConnectOptions,
  type ConnectTokenParams,
} from '../index.js';
import { createConnectWebhookVerifier } from './webhook-verifier.js';
import type { ConnectResendAdapterConfig } from './types.js';

/**
 * Token parameters accepted by {@link connectResendAdapter}.
 *
 * Mirrors {@link ConnectTokenParams} from `@vercel/connect`, minus
 * `subject` — Resend API keys are app-scoped, so this helper pins the
 * subject to `{ type: "app" }`.
 */
export type ConnectResendAdapterParams = Omit<ConnectTokenParams, 'subject'>;

/**
 * Build a Resend adapter config fragment backed by a Vercel Connect
 * connector.
 *
 * Spread the result into `createResendAdapter` from
 * `@resend/chat-sdk-adapter`, alongside the adapter's own `fromAddress`:
 *
 * ```ts
 * import { createResendAdapter } from '@resend/chat-sdk-adapter';
 * import { connectResendAdapter } from '@vercel/connect/chat';
 *
 * createResendAdapter({
 *   ...connectResendAdapter('resend/acme-resend'),
 *   fromAddress: 'bot@acme.com',
 * });
 * ```
 *
 * The lazy `apiKey` resolver fetches the app-scoped Connect token each time
 * the adapter needs to call the Resend API, so Connect token rotation takes
 * effect without rebuilding the adapter.
 *
 * Connect retains Resend's webhook signing secret and verifies the Svix
 * signature on trigger-forwarded webhooks before attaching a Vercel OIDC
 * token. `webhookVerifier` validates that OIDC token, replacing the adapter's
 * native `webhookSecret` / `RESEND_WEBHOOK_SECRET` verification.
 *
 * The optional `params` and `options` arguments mirror the signature of
 * {@link getToken}, allowing callers to pass through fields like
 * `installationId`, `scopes`, or `validityBufferMs`.
 */
export function connectResendAdapter(
  connector: string,
  params: ConnectResendAdapterParams = {},
  options?: ConnectOptions
): ConnectResendAdapterConfig {
  return {
    apiKey: () =>
      getToken(connector, { ...params, subject: { type: 'app' } }, options),
    webhookVerifier: createConnectWebhookVerifier({ connector }),
  };
}
