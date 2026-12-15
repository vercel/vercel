import { z } from 'zod';
import { APIError } from './api-error.js';

export type DriveFsErrorCode =
  | 'ENOENT'
  | 'EEXIST'
  | 'ENOTDIR'
  | 'EISDIR'
  | 'ENOTEMPTY'
  | 'ENOSPC'
  | 'EACCES'
  | 'EROFS'
  | 'ENOTSUP'
  | 'EFBIG'
  | 'revision_conflict'
  | 'snapshot_deleted'
  | 'drive_busy'
  | 'not_ready'
  | 'unsupported_format'
  | 'range_not_satisfiable'
  | 'request_timeout'
  | 'not_found'
  | 'bad_request'
  | 'forbidden'
  | 'rate_limit_exceeded'
  | 'unknown';

const DriveFsErrorBody = z.object({
  error: z.object({
    code: z.string().optional(),
    message: z.string().optional(),
    pending: z.boolean().optional(),
    opIndex: z.number().int().nonnegative().optional(),
    appliedOps: z.number().int().nonnegative().optional(),
    entriesApplied: z.number().int().nonnegative().optional(),
    revision: z.string().nullable().optional(),
  }),
});

type DriveFsErrorBody = z.infer<typeof DriveFsErrorBody>;

export class DriveFsError extends APIError<DriveFsErrorBody> {
  public readonly code: DriveFsErrorCode | (string & {});
  public readonly status: number;
  /** Seconds to wait before trying again, when the server says. */
  public readonly retryAfter?: number;
  /**
   * Sent with a `revision_conflict` error. `true` when the drive has unflushed
   * writes, `false` when it is no longer at `ifRevision`.
   */
  public readonly pending?: boolean;
  /** Sent with a `batch()` error. The index of the op that failed. */
  public readonly opIndex?: number;
  /**
   * Sent once a `batch()` started changing the drive. The number of ops that
   * were applied, at least. They stay pending until the drive is flushed.
   */
  public readonly appliedOps?: number;
  /** Sent with an `import()` error. The number of entries that landed. */
  public readonly entriesApplied?: number;
  /**
   * Sent with a `batch()` error when the flush went through before the error.
   * `null` for a drive that was never flushed.
   */
  public readonly revision?: string | null;

  constructor(response: Response, text?: string) {
    const body = parseBody(text);
    const serverMessage = body?.error.message;
    super(response, {
      message: serverMessage
        ? `Status code ${response.status} is not ok: ${serverMessage}`
        : `Status code ${response.status} is not ok`,
      json: body,
      text,
    });
    this.name = 'DriveFsError';
    this.status = response.status;
    this.code = body?.error.code ?? 'unknown';
    this.retryAfter = parseRetryAfter(response.headers.get('retry-after'));
    if (this.code === 'revision_conflict') this.pending = body?.error.pending;
    this.opIndex = body?.error.opIndex;
    this.appliedOps = body?.error.appliedOps;
    this.entriesApplied = body?.error.entriesApplied;
    this.revision = body?.error.revision;
  }
}

function parseBody(text: string | undefined): DriveFsErrorBody | undefined {
  if (!text) return undefined;
  try {
    const parsed = DriveFsErrorBody.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || !/^\d+$/.test(header.trim())) return undefined;
  return Number(header);
}

export async function toDriveFsError(
  response: Response
): Promise<DriveFsError> {
  const text = await response.text().catch(() => undefined);
  return new DriveFsError(response, text);
}

/**
 * A 503 with `Retry-After` means the drive is not ready yet. The caller
 * decides when to try again.
 */
export function isRetryableDriveFsResponse(response: Response): boolean {
  return !(response.status === 503 && response.headers.has('retry-after'));
}

/**
 * A change may have been made before any error, even a 429 from a throttle
 * partway through, so retrying it could fail with `ENOENT` or
 * `revision_conflict`. An export takes a new snapshot of the drive before it
 * sends anything, so resending it could leave an extra snapshot behind. The
 * caller decides when to try again.
 */
export function isRetryableDriveFsChange(): boolean {
  return false;
}
