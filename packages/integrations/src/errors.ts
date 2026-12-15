/**
 * Error thrown when an integration token can't be obtained. For API failures it
 * mirrors the error envelope `{ error: { code, message, ...meta } }`: `code` and
 * `message` come from the response body when present, and any remaining fields
 * are exposed on {@link IntegrationTokenError.metadata}.
 */
export class IntegrationTokenError extends Error {
  /** HTTP status code of the failed response. Absent when no request was made. */
  public readonly status?: number;
  /** Machine-readable error code (e.g. `not_found`, `invalid_role`). */
  public readonly code: string;
  /** Any additional fields the API attached to the error envelope. */
  public readonly metadata: Record<string, unknown>;

  constructor({
    status,
    code,
    message,
    metadata = {},
  }: {
    status?: number;
    code: string;
    message: string;
    metadata?: Record<string, unknown>;
  }) {
    super(message);
    this.name = 'IntegrationTokenError';
    this.status = status;
    this.code = code;
    this.metadata = metadata;
  }
}
