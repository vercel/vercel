import { BaseClient, parseOrThrow, type RequestParams } from './base-client.js';
import {
  DriveFsCapabilitiesResponse,
  DriveFsChangeResponse,
  DriveFsFlushResponse,
  DriveFsListResponse,
  DriveFsStatResponse,
  DrivesResponse,
  DriveResponse,
  DriveSnapshotResponse,
  DriveSnapshotsResponse,
} from './validators.js';
import {
  isRetryableDriveFsChange,
  isRetryableDriveFsResponse,
  toDriveFsError,
} from './drive-fs-error.js';
import type { ZodType } from 'zod';
import { VERSION } from '../version.js';
import os from 'os';
import { detectAgentName } from '../utils/detect-agent.js';
import type { ResolvedCredentials } from '../utils/get-credentials.js';

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export interface WithFetchOptions {
  fetch?: typeof globalThis.fetch;
}

export type DriveFsWireOp =
  | { op: 'write'; path: string; content: string; mode?: string }
  | { op: 'rm'; path: string; recursive?: boolean }
  | { op: 'rename'; from: string; to: string }
  | { op: 'mkdir'; path: string; parents?: boolean; mode?: string };

export type DriveFsImportBody = ReadableStream<Uint8Array> | Uint8Array | Blob;

type DriveFsOperation =
  | 'capabilities'
  | 'stat'
  | 'list'
  | 'read'
  | 'export'
  | 'write'
  | 'rm'
  | 'rename'
  | 'flush'
  | 'batch'
  | 'import';

export class APIClient extends BaseClient {
  private readonly teamId: string;
  private readonly oidc: ResolvedCredentials['oidc'];
  private tokenExpiresAt: number | undefined;
  private tokenRefresh: Promise<void> | undefined;

  constructor(
    params: Pick<ResolvedCredentials, 'teamId' | 'token' | 'oidc'> &
      WithFetchOptions & { baseUrl?: string }
  ) {
    super({
      baseUrl: params.baseUrl ?? 'https://api.vercel.com',
      token: params.token,
      fetch: params.fetch,
    });

    this.teamId = params.teamId;
    this.oidc = params.oidc;
    this.tokenExpiresAt = params.oidc?.expiresAt;
  }

  private async ensureValidToken(): Promise<void> {
    if (!this.oidc) {
      return;
    }

    if (
      this.tokenExpiresAt !== undefined &&
      this.tokenExpiresAt - Date.now() > TOKEN_REFRESH_BUFFER_MS
    ) {
      return;
    }

    this.tokenRefresh ??= this.oidc
      .refresh(TOKEN_REFRESH_BUFFER_MS)
      .then(({ token, expiresAt }) => {
        this.token = token;
        this.tokenExpiresAt = expiresAt;
      })
      .catch(() => {})
      .finally(() => {
        this.tokenRefresh = undefined;
      });
    return this.tokenRefresh;
  }

  protected async request(path: string, params?: RequestParams) {
    await this.ensureValidToken();

    const aiAgent = await detectAgentName();
    const agentSuffix = aiAgent ? ` agent/${aiAgent}` : '';

    return super.request(path, {
      ...params,
      query: { teamId: this.teamId, ...params?.query },
      headers: {
        'content-type': 'application/json',
        'user-agent': `vercel/drives/${VERSION}${agentSuffix} (Node.js/${process.version}; ${os.platform()}/${os.arch()})`,
        ...params?.headers,
      },
    });
  }

  async listDrives(params: {
    projectId: string;
    limit?: number;
    cursor?: string;
    sortBy?: 'createdAt' | 'updatedAt' | 'name';
    sortOrder?: 'asc' | 'desc';
    namePrefix?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DrivesResponse,
      await this.request(`/v1/drives`, {
        query: {
          projectId: params.projectId,
          limit: params.limit,
          cursor: params.cursor,
          sortBy: params.sortBy,
          sortOrder: params.sortOrder,
          namePrefix: params.namePrefix,
        },
        method: 'GET',
        signal: params.signal,
      })
    );
  }

  async getDrive(params: {
    projectId: string;
    name: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveResponse,
      await this.request(`/v1/drives/${encodeURIComponent(params.name)}`, {
        method: 'GET',
        query: { projectId: params.projectId },
        signal: params.signal,
      })
    );
  }

  async getOrCreateDrive(params: {
    projectId: string;
    name: string;
    region?: string;
    maxSizeBytes?: number;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveResponse,
      await this.request(`/v1/drives/${encodeURIComponent(params.name)}`, {
        method: 'POST',
        body: JSON.stringify({
          projectId: params.projectId,
          region: params.region,
          maxSizeBytes: params.maxSizeBytes,
        }),
        signal: params.signal,
      })
    );
  }

  async forkDrive(params: {
    projectId: string;
    name: string;
    forkName: string;
    snapshotName?: string;
    signal?: AbortSignal;
  }) {
    const snapshotPath =
      params.snapshotName === undefined
        ? ''
        : `/snapshots/${encodeURIComponent(params.snapshotName)}`;
    return parseOrThrow(
      DriveResponse,
      await this.request(
        `/v1/drives/${encodeURIComponent(params.name)}${snapshotPath}/fork`,
        {
          method: 'POST',
          query: { projectId: params.projectId },
          body: JSON.stringify({ name: params.forkName }),
          signal: params.signal,
        }
      )
    );
  }

  async deleteDrive(params: {
    projectId: string;
    driveId: string;
    signal?: AbortSignal;
  }) {
    const url = `/v1/drives/${encodeURIComponent(params.driveId)}`;
    return parseOrThrow(
      DriveResponse,
      await this.request(url, {
        method: 'DELETE',
        query: {
          projectId: params.projectId,
        },
        signal: params.signal,
      })
    );
  }

  async createDriveSnapshot(params: {
    projectId: string;
    driveName: string;
    snapshotName: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveSnapshotResponse,
      await this.request(
        `/v1/drives/${encodeURIComponent(params.driveName)}/snapshots`,
        {
          method: 'POST',
          body: JSON.stringify({
            projectId: params.projectId,
            name: params.snapshotName,
          }),
          signal: params.signal,
        }
      )
    );
  }

  async getDriveSnapshot(params: {
    projectId: string;
    driveName: string;
    snapshotName: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveSnapshotResponse,
      await this.request(
        `/v1/drives/${encodeURIComponent(params.driveName)}/snapshots/${encodeURIComponent(params.snapshotName)}`,
        {
          method: 'GET',
          query: { projectId: params.projectId },
          signal: params.signal,
        }
      )
    );
  }

  async listDriveSnapshots(params: {
    projectId: string;
    driveName: string;
    limit?: number;
    cursor?: string;
    sortBy?: 'name' | 'createdAt';
    sortOrder?: 'asc' | 'desc';
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveSnapshotsResponse,
      await this.request(
        `/v1/drives/${encodeURIComponent(params.driveName)}/snapshots`,
        {
          method: 'GET',
          query: {
            projectId: params.projectId,
            limit: params.limit,
            cursor: params.cursor,
            sortBy: params.sortBy,
            sortOrder: params.sortOrder,
          },
          signal: params.signal,
        }
      )
    );
  }

  async deleteDriveSnapshot(params: {
    projectId: string;
    driveId: string;
    snapshotId: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveSnapshotResponse,
      await this.request(
        `/v1/drives/${encodeURIComponent(params.driveId)}/snapshots/${encodeURIComponent(params.snapshotId)}`,
        {
          method: 'DELETE',
          query: { projectId: params.projectId },
          signal: params.signal,
        }
      )
    );
  }

  private async fsRequest(
    operation: DriveFsOperation,
    params: {
      name: string;
      method?: 'GET' | 'POST';
      query: RequestParams['query'];
      headers?: Record<string, string>;
      body?: RequestParams['body'];
      isChange?: boolean;
      signal?: AbortSignal;
    }
  ) {
    const response = await this.request(
      `/v1/drives/${encodeURIComponent(params.name)}/fs/${operation}`,
      {
        method: params.method ?? 'GET',
        query: params.query,
        headers: params.headers,
        body: params.body,
        signal: params.signal,
        isRetryable: params.isChange
          ? isRetryableDriveFsChange
          : isRetryableDriveFsResponse,
        retryNetworkErrors: !params.isChange,
        ...(params.body instanceof ReadableStream && { duplex: 'half' }),
      }
    );
    if (!response.ok && response.status !== 304) {
      throw await toDriveFsError(response);
    }
    return response;
  }

  async getDriveFsCapabilities(params: {
    projectId: string;
    name: string;
    ref?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsCapabilitiesResponse,
      await this.fsRequest('capabilities', {
        name: params.name,
        query: { projectId: params.projectId, ref: params.ref },
        signal: params.signal,
      })
    );
  }

  async getDriveFsStat(params: {
    projectId: string;
    name: string;
    path: string;
    ref?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsStatResponse,
      await this.fsRequest('stat', {
        name: params.name,
        query: {
          projectId: params.projectId,
          path: params.path,
          ref: params.ref,
        },
        signal: params.signal,
      })
    );
  }

  async listDriveFsFiles(params: {
    projectId: string;
    name: string;
    path?: string;
    recursive?: boolean;
    limit?: number;
    cursor?: string;
    ref?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsListResponse,
      await this.fsRequest('list', {
        name: params.name,
        query: {
          projectId: params.projectId,
          path: params.path,
          recursive:
            params.recursive === undefined
              ? undefined
              : String(params.recursive),
          limit: params.limit,
          cursor: params.cursor,
          ref: params.ref,
        },
        signal: params.signal,
      })
    );
  }

  async readDriveFsFile(params: {
    projectId: string;
    name: string;
    path: string;
    ref?: string;
    range?: string;
    signal?: AbortSignal;
  }): Promise<Response> {
    return this.fsRequest('read', {
      name: params.name,
      query: {
        projectId: params.projectId,
        path: params.path,
        ref: params.ref,
      },
      headers: params.range === undefined ? undefined : { range: params.range },
      signal: params.signal,
    });
  }

  async exportDriveFs(params: {
    projectId: string;
    name: string;
    path?: string;
    since?: string;
    signal?: AbortSignal;
  }): Promise<Response> {
    return this.fsRequest('export', {
      name: params.name,
      query: {
        projectId: params.projectId,
        path: params.path,
        since: params.since,
        format: 'tar',
      },
      isChange: true,
      signal: params.signal,
    });
  }

  async writeDriveFsFile(params: {
    projectId: string;
    name: string;
    path: string;
    content: string | Uint8Array;
    mode?: string;
    ifRevision?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsChangeResponse,
      await this.fsRequest('write', {
        name: params.name,
        method: 'POST',
        query: {
          projectId: params.projectId,
          path: params.path,
          mode: params.mode,
          ifRevision: params.ifRevision,
        },
        headers: { 'content-type': 'application/octet-stream' },
        body: params.content as string | Uint8Array<ArrayBuffer>,
        isChange: true,
        signal: params.signal,
      })
    );
  }

  async removeDriveFsPath(params: {
    projectId: string;
    name: string;
    path: string;
    recursive?: boolean;
    ifRevision?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsChangeResponse,
      await this.fsRequest('rm', {
        name: params.name,
        method: 'POST',
        query: { projectId: params.projectId },
        body: JSON.stringify({
          path: params.path,
          recursive: params.recursive,
          ifRevision: params.ifRevision,
        }),
        isChange: true,
        signal: params.signal,
      })
    );
  }

  async renameDriveFsPath(params: {
    projectId: string;
    name: string;
    from: string;
    to: string;
    ifRevision?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsChangeResponse,
      await this.fsRequest('rename', {
        name: params.name,
        method: 'POST',
        query: { projectId: params.projectId },
        body: JSON.stringify({
          from: params.from,
          to: params.to,
          ifRevision: params.ifRevision,
        }),
        isChange: true,
        signal: params.signal,
      })
    );
  }

  async batchDriveFs(params: {
    projectId: string;
    name: string;
    ops: DriveFsWireOp[];
    ifRevision?: string;
    flush?: boolean;
    signal?: AbortSignal;
  }) {
    const validator: ZodType<{ revision?: string | null }> = params.flush
      ? DriveFsFlushResponse
      : DriveFsChangeResponse;
    return parseOrThrow(
      validator,
      await this.fsRequest('batch', {
        name: params.name,
        method: 'POST',
        query: { projectId: params.projectId },
        body: JSON.stringify({
          ops: params.ops,
          ifRevision: params.ifRevision,
          flush: params.flush,
        }),
        isChange: true,
        signal: params.signal,
      })
    );
  }

  async flushDriveFs(params: {
    projectId: string;
    name: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsFlushResponse,
      await this.fsRequest('flush', {
        name: params.name,
        method: 'POST',
        query: { projectId: params.projectId },
        signal: params.signal,
      })
    );
  }

  async importDriveFs(params: {
    projectId: string;
    name: string;
    archive: DriveFsImportBody;
    path?: string;
    ifRevision?: string;
    signal?: AbortSignal;
  }) {
    return parseOrThrow(
      DriveFsFlushResponse,
      await this.fsRequest('import', {
        name: params.name,
        method: 'POST',
        query: {
          projectId: params.projectId,
          path: params.path,
          ifRevision: params.ifRevision,
        },
        headers: { 'content-type': 'application/x-tar' },
        body: params.archive as BodyInit,
        isChange: true,
        signal: params.signal,
      })
    );
  }
}
