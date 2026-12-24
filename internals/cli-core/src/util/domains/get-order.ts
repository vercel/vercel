import { isAPIError } from '../errors-ts';
import type Client from '../client';
import ms from 'ms';
import sleep from '../sleep';
import getScope from '../get-scope';

/**
 * How long `domains buy` and `domains renew` wait for an accepted order to
 * finish, unless `--timeout` or `--no-wait` says otherwise. Help states it.
 * It stays well under the two minutes many agent tools allow a command.
 */
export const DEFAULT_ORDER_WAIT = '1m';
export const DEFAULT_ORDER_WAIT_MS = ms(DEFAULT_ORDER_WAIT);

type Response = {
  orderId: string;
  domains: {
    domainName: string;
    status: 'pending' | 'completed' | 'failed' | 'refunded' | 'refund-failed';
  }[];
  status: 'draft' | 'purchasing' | 'completed' | 'failed';
  error?: {
    code:
      | 'payment-failed'
      | 'tld-outage'
      | 'price-mismatch'
      | 'claims-required'
      | 'domain-mismatch'
      | 'unexpected-error';
    details?: { reason?: 'authentication-required' };
  };
};

export type OrderStatus = Response['status'];

export type OrderOutcome =
  | 'completed'
  | 'payment_failed'
  | 'payment_authentication_required'
  | 'refunded'
  | 'refund_failed'
  | 'failed'
  | 'unknown';

/**
 * What the API sent back that left a charge's outcome unknown, for
 * telemetry: the API's own error code and HTTP status, or the order's shape.
 */
export type ChargeOutcomeCause = { code: string; status?: number };

/**
 * The cause of a charge request that failed with a 5xx or got no response:
 * the API's error code (such as `bad_gateway`) and status, or the network
 * error's code (such as `ECONNRESET`) when no response came back.
 */
export function chargeRequestCause(err: unknown): ChargeOutcomeCause {
  if (isAPIError(err)) {
    return {
      code: typeof err.code === 'string' ? err.code : String(err.status),
      status: err.status,
    };
  }
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return { code };
  return {
    code:
      err instanceof Error && err.name !== 'Error' ? err.name : 'no_response',
  };
}

/**
 * The cause of a finished order that didn't confirm the domain, from the
 * order as the API returned it: its status, its error code, and the domain's
 * item status, such as `order_failed:tld-outage:item_pending`.
 */
export function orderOutcomeCause(
  order: Response,
  domain: string
): ChargeOutcomeCause {
  const item = order.domains.find(d => d.domainName === domain);
  return {
    code: [
      `order_${order.status}`,
      order.error?.code,
      `item_${item?.status ?? 'missing'}`,
    ]
      .filter(Boolean)
      .join(':'),
  };
}

/**
 * What a finished order means for one domain, shared by buy and renew so they
 * report it the same way. Anything not clearly done or clearly failed (an
 * item still pending, or missing) is `unknown`: it may still go through, so
 * running the command again could charge twice.
 */
export function getOrderOutcome(order: Response, domain: string): OrderOutcome {
  const item = order.domains.find(d => d.domainName === domain);
  if (order.status === 'completed' && item?.status === 'completed') {
    return 'completed';
  }
  if (order.error?.code === 'payment-failed') {
    return order.error.details?.reason === 'authentication-required'
      ? 'payment_authentication_required'
      : 'payment_failed';
  }
  if (item?.status === 'refund-failed') return 'refund_failed';
  if (item?.status === 'refunded') return 'refunded';
  if (item?.status === 'failed') return 'failed';
  return 'unknown';
}

/**
 * Reads an order once. `pollForOrder` retries on its own schedule within its
 * deadline, so this doesn't retry or sleep out a 429's Retry-After: a 429
 * comes back as the error, with `retryAfterMs`.
 */
export default async function getOrder(
  client: Client,
  orderId: string,
  { signal }: { signal?: AbortSignal } = {}
) {
  const { team } = await getScope(client);
  const teamParam = team ? `?teamId=${team.slug}` : '';

  try {
    return await client.fetch<Response>(
      `/v1/registrar/orders/${orderId}${teamParam}`,
      { retry: { retries: 0 }, bailOn429: true, signal }
    );
  } catch (err: unknown) {
    if (isAPIError(err)) {
      // Any 404: a just-accepted order may not be readable yet.
      if (err.status === 404) {
        return null;
      }

      if (err.status < 500) {
        return err;
      }
    }

    throw err;
  }
}

/**
 * What's left of a `waitMs` wait that started at `sentAt`, when the order was
 * sent: the request counts toward it. Never negative; `pollForOrder` reads
 * the order once even when nothing is left.
 */
export function remainingWait(waitMs: number, sentAt: number): number {
  return Math.max(waitMs - (Date.now() - sentAt), 0);
}

export const ORDER_READ_TIMING = {
  /**
   * The least time one order read gets, even past the deadline, so the order
   * is really read at least once. A read can end the wait this much late.
   * Tests lower it.
   */
  minReadMs: 5 * 1000,
};

/** Why the order couldn't be read, from a response that won't change. */
export type OrderReadError = { status: number; code?: string };

/**
 * A poll that ended: the finished order, or the last status seen in time, and
 * `readError` when reading the order was refused.
 */
export type OrderPoll =
  | { order: Response }
  | {
      order: null;
      lastStatus: OrderStatus | null;
      readError?: OrderReadError;
    };

/**
 * Polls an order until it finishes (it failed, or it completed with no domain
 * still pending) or `timeoutMs` passes, reading it at least once and again at
 * the deadline. The interval starts at 500ms and backs off to 5s, or waits out
 * a 429's Retry-After, never past the deadline. Each read
 * is cut off at the deadline (but gets at least `minReadMs`), so a slow or
 * hanging request can't stretch the wait. Reading an order is safe to repeat,
 * so a read that may succeed later (a 404 before the order is readable, a
 * 429, a 5xx, a lost connection, a cut-off read) doesn't end the wait. Any
 * other 4xx, such as a 403, won't change, so it ends the wait at once with
 * `readError`. Without a finished order, the result has the last status read
 * (`null` when none succeeded).
 */
export const pollForOrder = async (
  client: Client,
  orderId: string,
  timeoutMs: number
): Promise<OrderPoll> => {
  let intervalMs = 500;
  let lastStatus: OrderStatus | null = null;
  const startTime = Date.now();

  for (;;) {
    let sleepMs = intervalMs;
    let order;
    try {
      const leftMs = timeoutMs - (Date.now() - startTime);
      order = await getOrder(client, orderId, {
        signal: AbortSignal.timeout(
          Math.max(leftMs, ORDER_READ_TIMING.minReadMs)
        ),
      });
    } catch {
      order = null;
    }

    if (order instanceof Error) {
      if (order.status === 429) {
        if (typeof order.retryAfterMs === 'number') {
          sleepMs = Math.max(sleepMs, order.retryAfterMs);
        }
      } else {
        return {
          order: null,
          lastStatus,
          readError: { status: order.status, code: order.code },
        };
      }
    } else if (order !== null) {
      // A completed order can still have a domain pending, which may yet go
      // through, so it isn't done until no domain is.
      const pending = order.domains.some(d => d.status === 'pending');
      if (
        order.status === 'failed' ||
        (order.status === 'completed' && !pending)
      ) {
        return { order };
      }
      // `completed` with a pending domain would read as done in a timeout.
      if (order.status !== 'completed') lastStatus = order.status;
    }

    const leftMs = timeoutMs - (Date.now() - startTime);
    if (leftMs <= 0) break;
    await sleep(Math.min(sleepMs, leftMs));
    intervalMs = Math.min(intervalMs * 2, 5000);
  }

  return { order: null, lastStatus };
};
