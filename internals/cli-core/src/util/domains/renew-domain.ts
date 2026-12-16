import type Client from '../client';
import { DomainChargeOutcomeUnknown, isAPIError } from '../errors-ts';
import getScope from '../get-scope';
import {
  DEFAULT_ORDER_WAIT_MS,
  chargeRequestCause,
  pollForOrder,
  remainingWait,
  type OrderPoll,
  type OrderReadError,
  type OrderStatus,
} from './get-order';
import { trackCreatedId } from '../telemetry/created-id';

type OrderResponse = {
  orderId: string;
};

/** A renewal the registrar accepted that hadn't finished when the wait ended. */
export type PendingRenewal = {
  status: 'pending';
  orderId: string;
  lastStatus: OrderStatus | null;
  readError?: OrderReadError;
};

/**
 * Renews a domain and returns the finished order. Same contract as
 * `purchaseDomain`: throws only when nothing was charged; a possible charge
 * without an order ID comes back as `DomainChargeOutcomeUnknown`, and an
 * accepted order still processing after `waitMs` (counted from when the
 * order is sent) as a `PendingRenewal`.
 */
export default async function renewDomain(
  client: Client,
  name: string,
  expectedPrice: number,
  years: number,
  {
    waitMs = DEFAULT_ORDER_WAIT_MS,
    onOrderAccepted,
  }: { waitMs?: number; onOrderAccepted?: (orderId: string) => void } = {}
) {
  const { team } = await getScope(client);
  const teamParam = team ? `?teamId=${team.slug}` : '';
  const sentAt = Date.now();

  let orderId: string;
  try {
    ({ orderId } = await client.fetch<OrderResponse>(
      `/v1/registrar/domains/${encodeURIComponent(name)}/renew${teamParam}`,
      {
        method: 'POST',
        body: {
          expectedPrice,
          years,
        },
        // See `purchaseDomain`: no retry, and a 429 fails right away.
        retry: { retries: 0 },
        bailOn429: true,
      }
    ));
  } catch (err: unknown) {
    if (isAPIError(err) && err.status < 500) {
      throw err;
    }
    return new DomainChargeOutcomeUnknown(
      name,
      'renew',
      chargeRequestCause(err)
    );
  }

  trackCreatedId(client, 'domain-order', orderId);
  onOrderAccepted?.(orderId);

  const pending = (
    poll: Extract<OrderPoll, { order: null }>
  ): PendingRenewal => ({
    status: 'pending',
    orderId,
    lastStatus: poll.lastStatus,
    ...(poll.readError && { readError: poll.readError }),
  });
  if (waitMs <= 0) return pending({ order: null, lastStatus: null });
  const poll = await pollForOrder(
    client,
    orderId,
    remainingWait(waitMs, sentAt)
  );
  return poll.order ? poll.order : pending(poll);
}
