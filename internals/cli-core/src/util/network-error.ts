// Connection failures `fetch` reports, by the cause each one names.
const CAUSES: Record<string, string> = {
  ENOTFOUND: 'The hostname could not be resolved.',
  EAI_AGAIN: 'The hostname could not be resolved.',
  ECONNREFUSED: 'The connection was refused.',
  ECONNRESET: 'The connection was reset.',
  EPIPE: 'The connection was reset.',
  UND_ERR_SOCKET: 'The connection was reset.',
  ETIMEDOUT: 'The connection timed out.',
  UND_ERR_CONNECT_TIMEOUT: 'The connection timed out.',
  EHOSTUNREACH: 'The network is unreachable.',
  ENETUNREACH: 'The network is unreachable.',
  ENETDOWN: 'The network is unreachable.',
};

// Failures that come before the client sends the request: the hostname did
// not resolve, or no connection opened. `ETIMEDOUT` is not here, because it
// is also the code of a timeout on an open connection.
const NOT_SENT: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
]);

/**
 * `fetch` rejects with `TypeError: fetch failed` and puts the system error a
 * level or two down its `cause` chain.
 */
function getNetworkFailureCode(err: unknown): string | undefined {
  if (!(err instanceof TypeError)) return undefined;
  let current: unknown = err.cause;
  for (
    let depth = 0;
    current && typeof current === 'object' && depth < 5;
    depth++
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && Object.hasOwn(CAUSES, code)) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The cause of a request that never reached the server, as a sentence, or
 * `undefined` for any other error.
 */
export function getNetworkFailureCause(err: unknown): string | undefined {
  const code = getNetworkFailureCode(err);
  return code === undefined ? undefined : CAUSES[code];
}

/**
 * True when the cause shows that the client did not send the request. A reset
 * or a timeout on an open connection is not such a cause: the server can have
 * the request.
 */
export function isRequestNotSent(err: unknown): boolean {
  const code = getNetworkFailureCode(err);
  return code !== undefined && NOT_SENT.has(code);
}
