import type {
  WORKFLOW_DESERIALIZE as WorkflowDeserializeSymbol,
  WORKFLOW_SERIALIZE as WorkflowSerializeSymbol,
} from '@workflow/serde';

// Use Symbol.for() directly instead of a runtime import from ESM-only
// `@workflow/serde` so CommonJS loading works under `--no-experimental-require-module`.
const WORKFLOW_SERIALIZE = Symbol.for(
  'workflow-serialize'
) as typeof WorkflowSerializeSymbol;
const WORKFLOW_DESERIALIZE = Symbol.for(
  'workflow-deserialize'
) as typeof WorkflowDeserializeSymbol;
import {
  APIClient,
  type DriveFsImportBody,
  type DriveFsWireOp,
} from './api-client/api-client.js';
import type {
  DriveFsCapabilities,
  DriveFsFlushResult,
  DriveFsStat,
} from './api-client/validators.js';
import { disableStepRetries } from './utils/disable-step-retries.js';
import { encodeBase64 } from './utils/encode-base64.js';
import { getCredentials } from './utils/get-credentials.js';
import { attachPaginator } from './utils/paginator.js';

export interface SerializedDriveFs {
  projectId: string;
  driveName: string;
}

export interface DriveFsRefOptions {
  /** `head`, the default, or a drive snapshot ID. */
  ref?: string;
  signal?: AbortSignal;
}

export interface DriveFsReaddirOptions extends DriveFsRefOptions {
  /** Whether to list the contents of subdirectories too. */
  recursive?: boolean;
  /** Entries per page, at most 1000. */
  limit?: number;
  cursor?: string;
}

export interface DriveFsReadFileOptions extends DriveFsRefOptions {
  encoding?: 'utf8' | 'utf-8' | null;
}

export interface DriveFsCreateReadStreamOptions extends DriveFsRefOptions {
  /** The first byte to read. */
  start?: number;
  /** The last byte to read, inclusive. */
  end?: number;
}

export interface DriveFsChangeOptions {
  /**
   * The revision from `flush()`. The change is made only if the drive is still
   * at it and has no unflushed writes.
   */
  ifRevision?: string;
  signal?: AbortSignal;
}

export interface DriveFsWriteFileOptions extends DriveFsChangeOptions {
  /**
   * Permission bits, such as `0o644`. A new file gets `0o644` without it, and
   * a replaced file keeps its own.
   */
  mode?: number;
}

export interface DriveFsMkdirOptions extends DriveFsChangeOptions {
  /** Whether to create missing parents and keep a directory already at the path. */
  recursive?: boolean;
  /** Permission bits, such as `0o755`, the default. */
  mode?: number;
}

export interface DriveFsRmOptions extends DriveFsChangeOptions {
  /** Whether to remove a directory with its contents. */
  recursive?: boolean;
}

export type DriveFsBatchOp =
  | {
      op: 'writeFile';
      path: string;
      data: string | Uint8Array;
      mode?: number;
    }
  | { op: 'mkdir'; path: string; recursive?: boolean; mode?: number }
  | { op: 'rm'; path: string; recursive?: boolean }
  | { op: 'rename'; oldPath: string; newPath: string };

export interface DriveFsBatchOptions extends DriveFsChangeOptions {
  /** Whether to flush the drive after the last op and resolve with its revision. */
  flush?: boolean;
}

export interface DriveFsExportOptions {
  /** The file or directory to export. Defaults to the root of the drive. */
  path?: string;
  /**
   * The `snapshotId` of an earlier export. The archive then has only the
   * changes since that export.
   */
  since?: string;
  signal?: AbortSignal;
}

export interface DriveFsExportResult {
  /** A tar archive of `head`. */
  stream: ReadableStream<Uint8Array>;
  /** The snapshot the archive was taken from. Pass it as `since` next time. */
  snapshotId: string;
}

export interface DriveFsImportOptions extends DriveFsChangeOptions {
  /** The directory to unpack into. Defaults to the root of the drive. */
  path?: string;
}

const driveFsClients = new WeakMap<DriveFs, APIClient>();

/**
 * The files of a drive. Paths are absolute from the root of the drive.
 * Changes stay pending on `head` until the drive is flushed.
 */
export class DriveFs {
  private readonly projectId: string;
  private readonly driveName: string;

  constructor({
    client,
    projectId,
    driveName,
  }: {
    client?: APIClient;
    projectId: string;
    driveName: string;
  }) {
    if (client) driveFsClients.set(this, client);
    this.projectId = projectId;
    this.driveName = driveName;
  }

  static [WORKFLOW_SERIALIZE](instance: DriveFs): SerializedDriveFs {
    return { projectId: instance.projectId, driveName: instance.driveName };
  }

  static [WORKFLOW_DESERIALIZE](data: SerializedDriveFs): DriveFs {
    return new DriveFs(data);
  }

  private async ensureClient(): Promise<APIClient> {
    'use step';
    const existingClient = driveFsClients.get(this);
    if (existingClient) return existingClient;
    const client = new APIClient(await getCredentials());
    driveFsClients.set(this, client);
    return client;
  }

  async capabilities(
    options?: DriveFsRefOptions
  ): Promise<DriveFsCapabilities> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.getDriveFsCapabilities({
      projectId: this.projectId,
      name: this.driveName,
      ref: options?.ref,
      signal: options?.signal,
    });
    return response.json.capabilities;
  }

  /** Describes a path. A symlink is described itself, not its target. */
  async stat(path: string, options?: DriveFsRefOptions): Promise<DriveFsStat> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.getDriveFsStat({
      projectId: this.projectId,
      name: this.driveName,
      path,
      ref: options?.ref,
      signal: options?.signal,
    });
    return response.json.stat;
  }

  /**
   * Lists a directory, the root by default, a page at a time. Each entry is a
   * stat with its absolute path. A directory comes right before its contents.
   */
  async readdir(path?: string, options?: DriveFsReaddirOptions) {
    const fetchPage = (cursor?: string) =>
      this.readdirPage(path, cursor, options);
    const firstPage = await fetchPage(options?.cursor);
    return attachPaginator(firstPage, {
      itemsKey: 'entries',
      fetchNext: fetchPage,
      signal: options?.signal,
    });
  }

  private async readdirPage(
    path: string | undefined,
    cursor: string | undefined,
    options: DriveFsReaddirOptions | undefined
  ) {
    'use step';
    const client = await this.ensureClient();
    const response = await client.listDriveFsFiles({
      projectId: this.projectId,
      name: this.driveName,
      path,
      recursive: options?.recursive,
      limit: options?.limit,
      cursor,
      ref: options?.ref,
      signal: options?.signal,
    });
    return response.json;
  }

  /** Reads a whole file. Symlinks that stay inside the drive are followed. */
  async readFile(
    path: string,
    options: DriveFsReadFileOptions & { encoding: 'utf8' | 'utf-8' }
  ): Promise<string>;
  async readFile(
    path: string,
    options?: DriveFsReadFileOptions & { encoding?: null }
  ): Promise<Uint8Array>;
  async readFile(
    path: string,
    options?: DriveFsReadFileOptions
  ): Promise<string | Uint8Array>;
  async readFile(
    path: string,
    options?: DriveFsReadFileOptions
  ): Promise<string | Uint8Array> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.readDriveFsFile({
      projectId: this.projectId,
      name: this.driveName,
      path,
      ref: options?.ref,
      signal: options?.signal,
    });
    if (options?.encoding) return response.text();
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * Streams a file, or the bytes from `start` to `end` of it. Unlike
   * `node:fs`, it resolves once the drive answers, so a missing file rejects
   * the call instead of erroring the stream. In a workflow, call it from a
   * step.
   */
  async createReadStream(
    path: string,
    options?: DriveFsCreateReadStreamOptions
  ): Promise<ReadableStream<Uint8Array>> {
    const range = formatRange(options?.start, options?.end);
    const client = await this.ensureClient();
    const response = await client.readDriveFsFile({
      projectId: this.projectId,
      name: this.driveName,
      path,
      ref: options?.ref,
      range,
      signal: options?.signal,
    });
    return response.body ?? emptyStream();
  }

  /**
   * Writes a file on `head`, up to 3.5 MiB, replacing a file or symlink at the
   * path and creating missing parents.
   */
  async writeFile(
    path: string,
    data: string | Uint8Array,
    options?: DriveFsWriteFileOptions
  ): Promise<void> {
    'use step';
    const mode = formatMode(options?.mode);
    const client = await this.ensureClient();
    await client.writeDriveFsFile({
      projectId: this.projectId,
      name: this.driveName,
      path,
      content: data,
      mode,
      ifRevision: options?.ifRevision,
      signal: options?.signal,
    });
  }

  /** Creates a directory on `head`. */
  async mkdir(path: string, options?: DriveFsMkdirOptions): Promise<void> {
    await this.batch(
      [
        {
          op: 'mkdir',
          path,
          recursive: options?.recursive,
          mode: options?.mode,
        },
      ],
      { ifRevision: options?.ifRevision, signal: options?.signal }
    );
  }

  /**
   * Removes a file, symlink or directory from `head`, never what a symlink
   * points to. A directory that is not empty needs `recursive`.
   */
  async rm(path: string, options?: DriveFsRmOptions): Promise<void> {
    'use step';
    const client = await this.ensureClient();
    await client.removeDriveFsPath({
      projectId: this.projectId,
      name: this.driveName,
      path,
      recursive: options?.recursive,
      ifRevision: options?.ifRevision,
      signal: options?.signal,
    });
  }

  /** Renames a path on `head` and creates missing parents of `newPath`. */
  async rename(
    oldPath: string,
    newPath: string,
    options?: DriveFsChangeOptions
  ): Promise<void> {
    'use step';
    const client = await this.ensureClient();
    await client.renameDriveFsPath({
      projectId: this.projectId,
      name: this.driveName,
      from: oldPath,
      to: newPath,
      ifRevision: options?.ifRevision,
      signal: options?.signal,
    });
  }

  /**
   * Runs up to 50 changes on `head` in order, in one request. A batch is not
   * atomic: it stops at the first op that fails, and the ops before it stay
   * pending. With `flush`, it flushes the drive after the last op and
   * resolves with its revision.
   */
  async batch(
    ops: DriveFsBatchOp[],
    options: DriveFsBatchOptions & { flush: true }
  ): Promise<DriveFsFlushResult>;
  async batch(
    ops: DriveFsBatchOp[],
    options?: DriveFsBatchOptions & { flush?: false }
  ): Promise<void>;
  async batch(
    ops: DriveFsBatchOp[],
    options?: DriveFsBatchOptions
  ): Promise<DriveFsFlushResult | void>;
  async batch(
    ops: DriveFsBatchOp[],
    options?: DriveFsBatchOptions
  ): Promise<DriveFsFlushResult | void> {
    'use step';
    const wireOps = ops.map(encodeBatchOp);
    const client = await this.ensureClient();
    const response = await client.batchDriveFs({
      projectId: this.projectId,
      name: this.driveName,
      ops: wireOps,
      ifRevision: options?.ifRevision,
      flush: options?.flush,
      signal: options?.signal,
    });
    const { revision } = response.json;
    if (revision !== undefined) return { revision };
  }

  /**
   * Commits the pending writes and resolves with the drive's revision, which
   * is `null` for a drive that has none.
   */
  async flush(options?: { signal?: AbortSignal }): Promise<DriveFsFlushResult> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.flushDriveFs({
      projectId: this.projectId,
      name: this.driveName,
      signal: options?.signal,
    });
    return response.json;
  }

  /**
   * Streams a tar archive of `head`, or of one path in it. In a workflow, call
   * it from a step.
   */
  async export(options?: DriveFsExportOptions): Promise<DriveFsExportResult> {
    const client = await this.ensureClient();
    const response = await client.exportDriveFs({
      projectId: this.projectId,
      name: this.driveName,
      path: options?.path,
      since: options?.since,
      signal: options?.signal,
    });
    const snapshotId = response.headers.get('drive-snapshot');
    if (!snapshotId) {
      await response.body?.cancel();
      throw new Error('The export response has no Drive-Snapshot header');
    }
    return { stream: response.body ?? emptyStream(), snapshotId };
  }

  /**
   * Unpacks a tar archive into a directory on `head`, merging into what is
   * there, then flushes the drive and resolves with its revision. A failed
   * import can leave part of the archive in the drive. In a workflow, call it
   * from a step.
   */
  async import(
    archive: DriveFsImportBody,
    options?: DriveFsImportOptions
  ): Promise<DriveFsFlushResult> {
    const client = await this.ensureClient();
    const response = await client.importDriveFs({
      projectId: this.projectId,
      name: this.driveName,
      archive,
      path: options?.path,
      ifRevision: options?.ifRevision,
      signal: options?.signal,
    });
    return response.json;
  }
}

// A retried workflow step would resend a change that may have been applied.
disableStepRetries([
  DriveFs.prototype.writeFile,
  DriveFs.prototype.rm,
  DriveFs.prototype.rename,
  DriveFs.prototype.batch,
]);

function encodeBatchOp(op: DriveFsBatchOp): DriveFsWireOp {
  switch (op.op) {
    case 'writeFile':
      return {
        op: 'write',
        path: op.path,
        content: encodeBase64(op.data),
        mode: formatMode(op.mode),
      };
    case 'mkdir':
      return {
        op: 'mkdir',
        path: op.path,
        parents: op.recursive,
        mode: formatMode(op.mode),
      };
    case 'rm':
      return { op: 'rm', path: op.path, recursive: op.recursive };
    case 'rename':
      return { op: 'rename', from: op.oldPath, to: op.newPath };
  }
}

function formatMode(mode: number | undefined): string | undefined {
  if (mode === undefined) return undefined;
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    throw new RangeError('mode must be an integer from 0 to 0o777');
  }
  return mode.toString(8);
}

function formatRange(
  start: number | undefined,
  end: number | undefined
): string | undefined {
  const first = start ?? 0;
  assertByteOffset(first, 'start');
  if (end === undefined) return first === 0 ? undefined : `bytes=${first}-`;
  assertByteOffset(end, 'end');
  if (end < first) {
    throw new RangeError('end must not be less than start');
  }
  return `bytes=${first}-${end}`;
}

function assertByteOffset(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}

function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({ start: controller => controller.close() });
}
