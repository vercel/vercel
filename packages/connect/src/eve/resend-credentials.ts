import {
  createConnectWebhookVerifier,
  type ConnectWebhookVerifier,
} from '../chat/webhook-verifier.js';
import {
  getToken,
  type ConnectOptions,
  type ConnectTokenParams,
} from '../index.js';

/** Resend channel credentials returned by {@link connectResendCredentials}. */
export interface ConnectResendCredentials {
  /** App-scoped API key for outbound Resend API calls. */
  apiKey: () => Promise<string>;
  /** Verifies webhooks forwarded by Vercel Connect. */
  webhookVerifier: ConnectWebhookVerifier;
}

/**
 * Token parameters accepted by {@link connectResendCredentials}.
 *
 * Mirrors {@link ConnectTokenParams} from `@vercel/connect`, minus `subject`.
 * Resend API keys are app-scoped, so this helper always uses
 * `{ type: 'app' }`.
 */
export type ConnectResendCredentialsParams = Omit<
  ConnectTokenParams,
  'subject'
>;

/**
 * Build Resend channel credentials backed by a Vercel Connect connector.
 *
 * The API-key resolver keeps token rotation delegated to Connect.
 * `webhookVerifier` validates the Vercel OIDC token Connect attaches after it
 * has verified the Resend (Svix) signature and forwarded the webhook, so the
 * signing secret stays in Connect.
 *
 * ```ts
 * import { connectResendCredentials } from '@vercel/connect/eve';
 * import { resendChannel } from 'eve/channels/resend';
 *
 * export default resendChannel({
 *   credentials: connectResendCredentials('resend/my-agent'),
 *   fromAddress: 'agent@example.com',
 * });
 * ```
 */
export function connectResendCredentials(
  connector: string,
  params: ConnectResendCredentialsParams = {},
  options?: ConnectOptions
): ConnectResendCredentials {
  return {
    apiKey: () =>
      getToken(connector, { ...params, subject: { type: 'app' } }, options),
    webhookVerifier: createConnectWebhookVerifier({ connector }),
  };
}
