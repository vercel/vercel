/**
 * Error thrown when no authentication configuration is found.
 * This typically means the user needs to log in.
 */
export class AccessTokenMissingError extends Error {
  name = 'AccessTokenMissingError';
  constructor() {
    super(
      'No authentication found. Please log in with the Vercel CLI (vercel login).'
    );
  }
}

/**
 * Error thrown when attempting to refresh the authentication token fails.
 * This includes cases where no refresh token is available.
 */
export class RefreshAccessTokenFailedError extends Error {
  name = 'RefreshAccessTokenFailedError';
  constructor(cause?: unknown) {
    super('Failed to refresh authentication token.');
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

/**
 * Error thrown when the Vercel token endpoint does not return a Vercel App
 * token, or when the workload's OIDC token is empty.
 */
export class VercelAppTokenError extends Error {
  name = 'VercelAppTokenError';
  /**
   * The error code from the token endpoint: the OAuth `error` code, for example
   * `invalid_client`, or `rate_limited` after too many requests.
   */
  readonly code?: string;
  /** The HTTP status of the token endpoint response. */
  readonly status?: number;
  /** The `Retry-After` time of the token endpoint response, in milliseconds. */
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    options: { code?: string; status?: number; retryAfterMs?: number } = {}
  ) {
    super(message);
    this.code = options.code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}
