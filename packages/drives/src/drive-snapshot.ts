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
import { APIClient, type DriveSnapshotMetadata } from './api-client/index.js';
import { Drive } from './drive.js';
import { getCredentials } from './utils/get-credentials.js';

export interface SerializedDriveSnapshot {
  snapshot: DriveSnapshotMetadata;
}

const snapshotClients = new WeakMap<DriveSnapshot, APIClient>();

export class DriveSnapshot {
  private readonly metadata: DriveSnapshotMetadata;

  constructor({
    client,
    snapshot,
  }: {
    client?: APIClient;
    snapshot: DriveSnapshotMetadata;
  }) {
    if (client) snapshotClients.set(this, client);
    this.metadata = snapshot;
  }

  static [WORKFLOW_SERIALIZE](
    instance: DriveSnapshot
  ): SerializedDriveSnapshot {
    return { snapshot: instance.metadata };
  }

  static [WORKFLOW_DESERIALIZE](data: SerializedDriveSnapshot): DriveSnapshot {
    return new DriveSnapshot(data);
  }

  private async ensureClient(): Promise<APIClient> {
    'use step';
    const existingClient = snapshotClients.get(this);
    if (existingClient) return existingClient;
    const client = new APIClient(await getCredentials());
    snapshotClients.set(this, client);
    return client;
  }

  get snapshotId(): string {
    return this.metadata.id;
  }

  get name(): string {
    return this.metadata.name;
  }

  get driveId(): string {
    return this.metadata.driveId;
  }

  get driveName(): string {
    return this.metadata.driveName;
  }

  get projectId(): string {
    return this.metadata.projectId;
  }

  get region(): string {
    return this.metadata.region;
  }

  get maxSize(): number {
    return this.metadata.maxSizeBytes;
  }

  get sizeBytes(): number {
    return this.metadata.sizeBytes;
  }

  get createdAt(): Date {
    return new Date(this.metadata.createdAt);
  }

  get drive(): string {
    return this.driveName;
  }

  get snapshot(): string {
    return this.name;
  }

  get mode(): 'snapshot' {
    return 'snapshot';
  }

  async fork(params: { name: string; signal?: AbortSignal }): Promise<Drive> {
    'use step';
    const client = await this.ensureClient();
    const response = await client.forkDrive({
      projectId: this.projectId,
      name: this.driveName,
      snapshotName: this.name,
      forkName: params.name,
      signal: params.signal,
    });
    return new Drive({
      client,
      drive: response.json.drive,
      projectId: this.projectId,
    });
  }

  async delete(params?: { signal?: AbortSignal }): Promise<void> {
    'use step';
    const client = await this.ensureClient();
    await client.deleteDriveSnapshot({
      projectId: this.projectId,
      driveId: this.driveId,
      snapshotId: this.snapshotId,
      signal: params?.signal,
    });
  }
}
