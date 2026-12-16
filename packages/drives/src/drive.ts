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
import type { WithFetchOptions } from './api-client/api-client.js';
import type { DriveMetadata } from './api-client/index.js';
import { APIClient } from './api-client/index.js';
import { type Credentials, getCredentials } from './utils/get-credentials.js';
import { attachPaginator } from './utils/paginator.js';
import { DEFAULT_DRIVE_REGION, type DriveRegion } from './constants.js';
import { DriveSnapshot } from './drive-snapshot.js';

export interface SerializedDrive {
  drive: DriveMetadata;
  projectId?: string;
}

interface GetDriveParams {
  name: string;
  signal?: AbortSignal;
}

interface GetOrCreateDriveParams {
  name: string;
  region?: DriveRegion;
  maxSize?: number;
  signal?: AbortSignal;
}

type ListDrivesParams = Partial<Parameters<APIClient['listDrives']>[0]> &
  Partial<Credentials> &
  WithFetchOptions;

type ListDriveSnapshotsParams = Omit<
  Parameters<APIClient['listDriveSnapshots']>[0],
  'projectId' | 'driveName'
>;

interface DriveSnapshotParams {
  name: string;
  signal?: AbortSignal;
}

const driveClients = new WeakMap<Drive, APIClient>();

export class Drive {
  private drive: DriveMetadata;
  private readonly _projectId: string;

  private async ensureClient(): Promise<APIClient> {
    'use step';
    const existingClient = driveClients.get(this);
    if (existingClient) return existingClient;
    const client = new APIClient(await getCredentials());
    driveClients.set(this, client);
    return client;
  }

  public get driveId(): string {
    return this.drive.id;
  }

  public get parentDriveId(): string | undefined {
    return this.drive.parentDriveId;
  }

  public get rootDriveId(): string | undefined {
    return this.drive.rootDriveId;
  }

  public get name(): string {
    return this.drive.name;
  }

  public get projectId(): string {
    return this._projectId;
  }

  public get region(): string {
    return this.drive.region ?? DEFAULT_DRIVE_REGION;
  }

  public get maxSize(): number {
    return this.drive.maxSizeBytes;
  }

  public get currentSessionId(): string | undefined {
    return this.drive.currentSessionId;
  }

  public get currentSandboxName(): string | undefined {
    return this.drive.currentSandboxName;
  }

  public get createdAt(): Date {
    return new Date(this.drive.createdAt);
  }

  public get updatedAt(): Date {
    return new Date(this.drive.updatedAt);
  }

  static [WORKFLOW_SERIALIZE](instance: Drive): SerializedDrive {
    return {
      drive: instance.drive,
      projectId: instance._projectId,
    };
  }

  static [WORKFLOW_DESERIALIZE](data: SerializedDrive): Drive {
    return new Drive({
      drive: data.drive,
      projectId: data.projectId,
    });
  }

  constructor({
    client,
    drive,
    projectId,
  }: {
    client?: APIClient;
    drive: DriveMetadata;
    projectId?: string;
  }) {
    if (client) driveClients.set(this, client);
    this.drive = drive;
    this._projectId = projectId ?? drive.projectId;
  }

  /**
   * Creates an ephemeral, read-only snapshot. It gets discarded when unmounted.
   * Pass in the `{ name }` parameter to create a named, long-lived snapshot instead.
   */
  public snapshot(): { drive: string; mode: 'snapshot' };
  /**
   * Creates a named, long-lived read-only snapshot. Remove the `{ name }` parameter
   * to create an ephemeral, read-only snapshot that gets discarded on unmount.
   */
  public snapshot(params: DriveSnapshotParams): Promise<DriveSnapshot>;
  public snapshot(params?: DriveSnapshotParams) {
    if (params !== undefined) {
      return this.createSnapshot(params);
    }

    return { drive: this.name, mode: 'snapshot' as const };
  }

  private async createSnapshot(
    params: DriveSnapshotParams
  ): Promise<DriveSnapshot> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.createDriveSnapshot({
      projectId: this._projectId,
      driveName: this.name,
      snapshotName: params.name,
      signal: params.signal,
    });
    return new DriveSnapshot({ client, snapshot: response.json.snapshot });
  }

  async getSnapshot(params: DriveSnapshotParams): Promise<DriveSnapshot> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.getDriveSnapshot({
      projectId: this._projectId,
      driveName: this.name,
      snapshotName: params.name,
      signal: params.signal,
    });
    return new DriveSnapshot({ client, snapshot: response.json.snapshot });
  }

  async listSnapshots(params?: ListDriveSnapshotsParams) {
    const firstPage = await this.listSnapshotsPage(params);
    return attachPaginator(firstPage, {
      itemsKey: 'snapshots',
      fetchNext: cursor => this.listSnapshotsPage({ ...params, cursor }),
      signal: params?.signal,
    });
  }

  private async listSnapshotsPage(params?: ListDriveSnapshotsParams) {
    'use step';
    const client = await this.ensureClient();
    const response = await client.listDriveSnapshots({
      ...params,
      projectId: this._projectId,
      driveName: this.name,
    });
    return {
      ...response.json,
      snapshots: response.json.snapshots.map(
        snapshot => new DriveSnapshot({ client, snapshot })
      ),
    };
  }

  static async list(params?: ListDrivesParams) {
    const fetchPage = (cursor?: string) =>
      Drive.listPage({
        ...params,
        ...(cursor !== undefined && { cursor }),
      });
    const firstPage = await fetchPage(params?.cursor);
    return attachPaginator(firstPage, {
      itemsKey: 'drives',
      fetchNext: fetchPage,
      signal: params?.signal,
    });
  }

  private static async listPage(params?: ListDrivesParams) {
    'use step';
    const credentials = await getCredentials(params);
    const client = new APIClient({
      ...credentials,
      fetch: params?.fetch,
    });
    const response = await client.listDrives({
      ...params,
      projectId: params?.projectId ?? credentials.projectId,
    });
    return {
      ...response.json,
      drives: response.json.drives.map(
        drive =>
          new Drive({
            client,
            drive,
            projectId: credentials.projectId,
          })
      ),
    };
  }

  static async get(
    params: (GetDriveParams | (GetDriveParams & Credentials)) & WithFetchOptions
  ): Promise<Drive> {
    'use step';
    const credentials = await getCredentials(params);
    const client = new APIClient({
      ...credentials,
      fetch: params.fetch,
    });

    const response = await client.getDrive({
      projectId: credentials.projectId,
      name: params.name,
      signal: params.signal,
    });

    return new Drive({
      client,
      drive: response.json.drive,
      projectId: credentials.projectId,
    });
  }

  static async getOrCreate(
    params: (GetOrCreateDriveParams | (GetOrCreateDriveParams & Credentials)) &
      WithFetchOptions
  ): Promise<Drive> {
    'use step';
    const credentials = await getCredentials(params);
    const client = new APIClient({
      ...credentials,
      fetch: params.fetch,
    });

    const response = await client.getOrCreateDrive({
      projectId: credentials.projectId,
      name: params.name,
      region: params.region,
      maxSizeBytes: params.maxSize,
      signal: params.signal,
    });

    return new Drive({
      client,
      drive: response.json.drive,
      projectId: credentials.projectId,
    });
  }

  async fork(params: { name: string; signal?: AbortSignal }): Promise<Drive> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.forkDrive({
      projectId: this._projectId,
      name: this.drive.name,
      forkName: params.name,
      signal: params.signal,
    });

    return new Drive({
      client,
      drive: response.json.drive,
      projectId: this._projectId,
    });
  }

  async delete(opts?: { signal?: AbortSignal }): Promise<void> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.deleteDrive({
      projectId: this._projectId,
      driveId: this.drive.id,
      signal: opts?.signal,
    });

    this.drive = response.json.drive;
  }
}
