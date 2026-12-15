import type { Span } from '@vercel/build-utils';

export interface TraceContext {
  span: Span;
  budget: { remaining: number; dropped: number };
}

/** One budget is shared by retries, HTTP reads and concurrent tasks. */
export function createTraceContext(span: Span): TraceContext {
  return { span, budget: { remaining: 1000, dropped: 0 } };
}

export function startTrace(
  parent: TraceContext | undefined,
  name: string,
  attrs?: Record<string, string | undefined>
): TraceContext | undefined {
  if (!parent) return;
  if (parent.budget.remaining <= 0) {
    parent.budget.dropped++;
    return;
  }
  parent.budget.remaining--;
  return { span: parent.span.child(name, attrs), budget: parent.budget };
}

function stopTrace(trace: TraceContext | undefined, droppedBefore: number) {
  if (!trace) return;
  const dropped = trace.budget.dropped - droppedBefore;
  if (dropped) trace.span.setAttributes({ dropped_spans: String(dropped) });
  trace.span.stop();
}

export async function traceOperation<T>(
  parent: TraceContext | undefined,
  name: string,
  operation: (trace?: TraceContext) => T | Promise<T>,
  attrs?: Record<string, string | undefined>
): Promise<T> {
  const droppedBefore = parent?.budget.dropped ?? 0;
  const trace = startTrace(parent, name, attrs);
  try {
    return await operation(trace);
  } catch (error) {
    trace?.span.setAttributes({ error: 'true' });
    throw error;
  } finally {
    stopTrace(trace, droppedBefore);
  }
}

type BodyResponse = Pick<
  Response,
  'json' | 'text' | 'arrayBuffer' | 'blob' | 'formData' | 'clone'
>;

const ROUTES = [
  ['files', '/v*/files'],
  ['(?:now/)?deployments/[^/]+/events', '/v*/deployments/:deployment/events'],
  ['env/pull/[^/]+', '/v*/env/pull/:deployment'],
  [
    'deployments/[^/]+/builds/function-descriptors',
    '/v*/deployments/:deployment/builds/function-descriptors',
  ],
  ['user', '/v*/user'],
  ['teams', '/v*/teams'],
  ['teams/[^/]+', '/v*/teams/:team'],
  ['projects', '/v*/projects'],
  ['projects/[^/]+', '/v*/projects/:project'],
  ['projects/[^/]+/env', '/v*/projects/:project/env'],
  ['projects/[^/]+/logs', '/v*/projects/:project/logs'],
  ['deployments', '/v*/deployments'],
  ['deployments/[^/]+', '/v*/deployments/:deployment'],
  ['deployments/[^/]+/builds', '/v*/deployments/:deployment/builds'],
].map(([pattern, route]) => ({
  pattern: new RegExp(`^/v[0-9]+/${pattern}/?$`),
  route,
}));

export function requestTraceAttributes(url: string | URL, method = 'GET') {
  const path = String(url)
    .split(/[?#]/, 1)[0]
    .replace(/^https?:\/\/[^/]+/i, '');
  const normalizedMethod = method.toUpperCase();
  return {
    http_method: [
      'GET',
      'HEAD',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ].includes(normalizedMethod)
      ? normalizedMethod
      : 'OTHER',
    http_route:
      ROUTES.find(route => route.pattern.test(path))?.route ?? 'other',
  };
}

/** Observe consumption without eagerly reading or replacing the response stream. */
export function traceResponseBody(
  response: BodyResponse,
  request?: Span,
  budget: TraceContext['budget'] = { remaining: 1000, dropped: 0 }
) {
  if (!request) return;
  for (const method of [
    'json',
    'text',
    'arrayBuffer',
    'blob',
    'formData',
  ] as const) {
    const original = response[method];
    if (typeof original !== 'function') continue;
    const read = original.bind(response);
    Object.defineProperty(response, method, {
      configurable: true,
      writable: true,
      value: async () => {
        const trace = startTrace({ span: request, budget }, 'vc.cli.api.body');
        const span = trace?.span;
        try {
          return await read();
        } catch (error) {
          span?.setAttributes({ error: 'true' });
          throw error;
        } finally {
          span?.stop();
        }
      },
    });
  }
  const clone = response.clone.bind(response);
  Object.defineProperty(response, 'clone', {
    configurable: true,
    writable: true,
    value: () => {
      const copy = clone();
      traceResponseBody(copy, request, budget);
      return copy;
    },
  });
}
