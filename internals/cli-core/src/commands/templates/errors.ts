import type { AGENT_REASON } from '../../util/agent-output-constants';

export class TemplateError extends Error {
  constructor(
    public reason: (typeof AGENT_REASON)[keyof typeof AGENT_REASON],
    message: string,
    public actionRequired = false,
    public data: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/** Classify failures without exposing provider messages, bodies, or credentials. */
export function safeDiagnostic(error: unknown): {
  category: string;
  status?: number;
} {
  const value = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
  } | null;
  const status =
    typeof value?.status === 'number' &&
    Number.isInteger(value.status) &&
    value.status >= 400 &&
    value.status <= 599
      ? value.status
      : undefined;
  if (status) return { category: 'http_error', status };
  const categories: Record<string, string> = {
    ZodError: 'invalid_response',
    TimeoutError: 'timeout',
    ETIMEDOUT: 'timeout',
    ECONNRESET: 'connection_error',
    ECONNREFUSED: 'connection_error',
    ENOTFOUND: 'connection_error',
    EAI_AGAIN: 'connection_error',
    ENOENT: 'file_not_found',
    EACCES: 'permission_denied',
    EPERM: 'permission_denied',
    TypeError: 'type_error',
    ReferenceError: 'reference_error',
  };
  for (const key of [value?.code, value?.name]) {
    if (typeof key === 'string' && Object.hasOwn(categories, key))
      return { category: categories[key] };
  }
  return { category: 'unexpected_error' };
}
