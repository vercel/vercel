import type { ContainerProxy, ProxyRequestRecord } from '#storm/testserver-sdk';
import { jsonBody } from '../../../src/requests.ts';

// Setup for the `vercel logs` tests.
//
// Testserver doesn't serve the query `vercel logs` sends: it answers
// `POST /v1/observability/events` with a 404. So these tests answer that
// request with a fault rule, in vercel/api's response format, and check the
// CLI's request, output and exit code. The team and project lookups reach
// Testserver. Drop the rules once Testserver serves the endpoint.

export const EVENTS = '/v1/observability/events';

/** A page of `POST /v1/observability/events`. */
export interface EventsPage {
  events: Record<string, unknown>[];
  pagination: { hasMore: boolean; nextCursor: string | null };
}

export function eventsPage(
  events: Record<string, unknown>[],
  nextCursor: string | null = null
): EventsPage {
  return { events, pagination: { hasMore: nextCursor !== null, nextCursor } };
}

/** Answer the next `POST /v1/observability/events` with `page`. */
export function answerEvents(proxy: ContainerProxy, page: EventsPage): void {
  proxy.fault({
    method: 'POST',
    path: EVENTS,
    action: 'respond',
    response: { status: 200, body: page },
  });
}

/** Refuse the next `POST /v1/observability/events`, as vercel/api does. */
export function refuseEvents(proxy: ContainerProxy): void {
  proxy.fault({
    method: 'POST',
    path: EVENTS,
    action: 'respond',
    response: {
      status: 403,
      body: { error: { code: 'forbidden', message: 'Forbidden' } },
    },
  });
}

/** The run's events query request records, in order. */
export function eventsRequests(
  requests: readonly ProxyRequestRecord[]
): ProxyRequestRecord[] {
  return requests.filter(
    request => request.method === 'POST' && request.path === EVENTS
  );
}

/** The bodies of the run's events queries, in order. */
export function eventsQueries(
  requests: readonly ProxyRequestRecord[]
): Array<Record<string, any>> {
  return eventsRequests(requests).map(
    request => jsonBody(request.requestBody) as Record<string, any>
  );
}

/** The JSON Lines a `--json` run printed. */
export function jsonLines(stdout: string): Array<Record<string, any>> {
  return stdout
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line));
}
