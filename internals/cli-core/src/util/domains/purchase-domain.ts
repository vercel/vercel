import * as ERRORS from '../errors-ts';
import type Client from '../client';
import type { Domain } from '@vercel-internals/types';
import {
  DEFAULT_ORDER_WAIT_MS,
  ORDER_READ_TIMING,
  chargeRequestCause,
  getOrderOutcome,
  orderOutcomeCause,
  pollForOrder,
  remainingWait,
  type OrderReadError,
  type OrderStatus,
} from './get-order';
import getScope from '../get-scope';
import { buildCommandWithGlobalFlags } from '../agent-output';
import sleep from '../sleep';
import type { ContactInformation } from './collect-contact-information';
import { trackCreatedId } from '../telemetry/created-id';

type OrderResponse = {
  orderId: string;
};

/** How long `domains buy` reconciles a lost response. Tests lower it. */
export const PURCHASE_TIMING = {
  /**
   * For the domain to show up on the team after the buy request itself
   * failed with a 5xx or a lost connection, when there's no order to poll.
   */
  lostOrderReconcileMs: 10 * 1000,
};

/** Clock skew allowed between this machine and the registrar's `boughtAt`. */
const BOUGHT_AT_SKEW_MS = 5 * 60 * 1000;

/**
 * The domain record, when the domain is registered to the current team by a
 * purchase that finished after `since` and hasn't expired; otherwise null. A
 * domain added to the team without being bought has no `boughtAt`, so it
 * never counts. With `timeoutMs`, the lookup is one request cut off then, for
 * use inside a purchase's wait; a lookup that doesn't answer in time counts as
 * not bought.
 */
async function findPurchasedSince(
  client: Client,
  name: string,
  since: number,
  { timeoutMs }: { timeoutMs?: number } = {}
): Promise<Pick<Domain, 'id'> | null> {
  try {
    const { domain } = await client.fetch<{ domain: Domain }>(
      `/v5/domains/${encodeURIComponent(name)}`,
      {
        bailOn429: true,
        ...(timeoutMs !== undefined && {
          retry: { retries: 0 },
          signal: AbortSignal.timeout(timeoutMs),
        }),
      }
    );
    // The shared Domain type says both are numbers, but the API sends null
    // for a domain that wasn't bought here or has no expiry.
    const { boughtAt, expiresAt } = domain as {
      boughtAt?: number | null;
      expiresAt?: number | null;
    };
    return typeof boughtAt === 'number' &&
      boughtAt >= since - BOUGHT_AT_SKEW_MS &&
      (typeof expiresAt !== 'number' || expiresAt > Date.now())
      ? domain
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether the domain is registered to the current team by a purchase that
 * finished after `since` and hasn't expired. See `findPurchasedSince`.
 */
export async function isPurchasedSince(
  client: Client,
  name: string,
  since: number,
  opts: { timeoutMs?: number } = {}
): Promise<boolean> {
  return (await findPurchasedSince(client, name, since, opts)) !== null;
}

async function waitForPurchase(
  client: Client,
  name: string,
  since: number,
  timeoutMs: number
): Promise<Pick<Domain, 'id'> | null> {
  const startTime = Date.now();
  let intervalMs = 1000;
  const lookup = () =>
    findPurchasedSince(client, name, since, {
      timeoutMs: Math.max(timeoutMs - (Date.now() - startTime), 1000),
    });
  while (Date.now() - startTime < timeoutMs) {
    const domain = await lookup();
    if (domain) return domain;
    await sleep(Math.min(intervalMs, timeoutMs - (Date.now() - startTime)));
    intervalMs = Math.min(intervalMs * 2, 5000);
  }
  return lookup();
}

/**
 * What a purchase that wasn't rejected came to:
 * - `completed`: bought. `orderId` is null when it was confirmed from the
 *   team's domains after a lost response: no API returns the order ID then.
 * - `pending`: the registrar accepted the order and it hadn't finished when
 *   the wait ended. It may still go through, so it must be checked, never
 *   resent. `lastStatus` is the order status last read (`null` when none);
 *   `readError` says why reading the order was refused, if it was: then the
 *   domain was checked for the rest of the wait and wasn't found bought.
 * - `already_owned`: this run's order failed, but the team owns the domain
 *   from an earlier order.
 */
export type PurchaseResult =
  | { status: 'completed'; orderId: string | null }
  | {
      status: 'pending';
      orderId: string;
      lastStatus: OrderStatus | null;
      readError?: OrderReadError;
    }
  | {
      status: 'already_owned';
      orderId: string;
      orderOutcome: 'failed' | 'refunded';
    };

/**
 * Buys a domain. Throws only when nothing was charged (a failure before the
 * order is sent, or an unmapped 4xx); a possible charge without an order ID
 * comes back as `DomainChargeOutcomeUnknown`.
 *
 * The registrar takes no idempotency key, so the order is never resent.
 * `onOrderAccepted` runs as soon as the registrar returns the order ID, so
 * the ID is reported even if the run is stopped while waiting. `waitMs` bounds
 * the wait for the order to finish, counted from when the order is sent;
 * `0` returns the accepted order at once.
 */
export default async function purchaseDomain(
  client: Client,
  name: string,
  expectedPrice: number,
  years: number,
  autoRenew: boolean = true,
  contactInformation: ContactInformation,
  {
    waitMs = DEFAULT_ORDER_WAIT_MS,
    onOrderAccepted,
  }: { waitMs?: number; onOrderAccepted?: (orderId: string) => void } = {}
): Promise<
  | PurchaseResult
  | ERRORS.InvalidDomain
  | ERRORS.DomainNotAvailable
  | ERRORS.UnsupportedTLD
  | ERRORS.TLDNotSupportedViaCLI
  | ERRORS.DomainPriceChanged
  | ERRORS.DomainPurchaseInProgress
  | ERRORS.DomainChargeOutcomeUnknown
  | ERRORS.DomainPaymentError
  | ERRORS.DomainPaymentAuthenticationRequired
  | ERRORS.DomainPurchaseRefundFailed
  | ERRORS.DomainPurchaseRefunded
  | ERRORS.UnexpectedDomainPurchaseError
> {
  const { team } = await getScope(client);
  const teamParam = team ? `?teamId=${team.slug}` : '';
  const startedAt = Date.now();

  let orderId: string;
  try {
    ({ orderId } = await client.fetch<OrderResponse>(
      `/v1/registrar/domains/${name}/buy${teamParam}`,
      {
        body: {
          expectedPrice,
          autoRenew,
          years,
          contactInformation,
        },
        method: 'POST',
        // The registrar takes no idempotency key, so a retry after a lost
        // response could charge twice, and a 429 would only wait out a retry
        // that never comes.
        retry: { retries: 0 },
        bailOn429: true,
      }
    ));
  } catch (err: unknown) {
    if (ERRORS.isAPIError(err) && err.status < 500) {
      if (err.code === 'invalid_domain') {
        return new ERRORS.InvalidDomain(name);
      }
      if (err.code === 'domain_not_available') {
        return new ERRORS.DomainNotAvailable(name);
      }
      if (err.code === 'tld_not_supported') {
        return new ERRORS.UnsupportedTLD(name);
      }
      if (err.code === 'additional_contact_info_required') {
        return new ERRORS.TLDNotSupportedViaCLI(name);
      }
      if (err.code === 'expected_price_mismatch') {
        return new ERRORS.DomainPriceChanged(name);
      }
      // Another purchase of this domain is running (vercel/api#103256).
      if (err.code === 'purchase_in_progress') {
        const otherOrderId =
          typeof err.orderId === 'string' ? err.orderId : undefined;
        return new ERRORS.DomainPurchaseInProgress(
          name,
          otherOrderId,
          otherOrderId &&
            buildCommandWithGlobalFlags(
              client.argv,
              `api /v1/registrar/orders/${otherOrderId}`
            )
        );
      }
      throw err;
    }
    // The order may have been created even though the response was lost.
    const bought = await waitForPurchase(
      client,
      name,
      startedAt,
      PURCHASE_TIMING.lostOrderReconcileMs
    );
    if (bought) {
      // No API the CLI can call maps a domain back to its order (orders are
      // read by ID only, and the domain record has no order ID), so record
      // the bought domain's ID instead: it still joins this run to the
      // purchase.
      trackCreatedId(client, 'domain', bought.id);
      return { status: 'completed', orderId: null };
    }
    return new ERRORS.DomainChargeOutcomeUnknown(
      name,
      'buy',
      chargeRequestCause(err)
    );
  }

  trackCreatedId(client, 'domain-order', orderId);
  onOrderAccepted?.(orderId);

  // The domain lookups after the wait share its deadline, with the same grace
  // a last order read gets, so the whole purchase stays near `waitMs`.
  const ownedSince = (since: number) =>
    isPurchasedSince(client, name, since, {
      timeoutMs: Math.max(
        startedAt + waitMs + ORDER_READ_TIMING.minReadMs - Date.now(),
        1000
      ),
    });

  if (waitMs <= 0) {
    return { status: 'pending', orderId, lastStatus: null };
  }

  const poll = await pollForOrder(
    client,
    orderId,
    remainingWait(waitMs, startedAt)
  );
  if (poll.order === null) {
    if (poll.readError) {
      // The order can't be read, but the domain can: keep checking it for
      // the rest of the wait instead of giving up at the first look.
      const bought = await waitForPurchase(
        client,
        name,
        startedAt,
        remainingWait(waitMs, startedAt)
      );
      if (bought) {
        return { status: 'completed', orderId };
      }
      return {
        status: 'pending',
        orderId,
        lastStatus: poll.lastStatus,
        readError: poll.readError,
      };
    }
    // The order can lag the domain record; trust a finished purchase.
    if (await ownedSince(startedAt)) {
      return { status: 'completed', orderId };
    }
    return { status: 'pending', orderId, lastStatus: poll.lastStatus };
  }

  const outcome = getOrderOutcome(poll.order, name);
  switch (outcome) {
    case 'completed':
      return { status: 'completed', orderId };
    case 'payment_failed':
      return new ERRORS.DomainPaymentError();
    case 'payment_authentication_required':
      return new ERRORS.DomainPaymentAuthenticationRequired(name, team?.slug);
    case 'refund_failed':
      return new ERRORS.DomainPurchaseRefundFailed(name);
    case 'refunded':
    case 'failed':
      // A second buy sent while the first order was still processing is
      // accepted and then fails. When the team owns the domain anyway, the
      // earlier order bought it: report that instead of a failed purchase.
      if (await ownedSince(0)) {
        return { status: 'already_owned', orderId, orderOutcome: outcome };
      }
      return outcome === 'refunded'
        ? new ERRORS.DomainPurchaseRefunded(name)
        : new ERRORS.UnexpectedDomainPurchaseError(name);
    case 'unknown':
      // A finished order whose item isn't clearly done or failed.
      if (await ownedSince(startedAt)) {
        return { status: 'completed', orderId };
      }
      return new ERRORS.DomainChargeOutcomeUnknown(
        name,
        'buy',
        orderOutcomeCause(poll.order, name),
        orderId
      );
  }
}
