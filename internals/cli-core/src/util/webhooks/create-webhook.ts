import type Client from '../client';
import type { Webhook, WebhookEvent } from './types';
import { trackCreatedId } from '../telemetry/created-id';

type CreateWebhookRequest = {
  url: string;
  events: WebhookEvent[];
  projectIds?: string[];
};

type CreateWebhookResponse = Webhook & {
  secret: string;
};

export default async function createWebhook(
  client: Client,
  payload: CreateWebhookRequest
): Promise<CreateWebhookResponse> {
  const webhook = await client.fetch<CreateWebhookResponse>('/v1/webhooks', {
    method: 'POST',
    body: payload,
  });
  trackCreatedId(client, 'webhook', webhook.id);
  return webhook;
}
