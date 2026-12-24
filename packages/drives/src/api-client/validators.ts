import { z } from 'zod';

export const CursorPagination = z.object({
  count: z.number(),
  next: z.string().nullable(),
});

export const Drive = z.object({
  id: z.string(),
  parentDriveId: z.string().optional(),
  rootDriveId: z.string().optional(),
  name: z.string(),
  projectId: z.string(),
  region: z.string(),
  maxSizeBytes: z.number(),
  currentSessionId: z.string().optional(),
  currentSandboxName: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type DriveMetadata = z.infer<typeof Drive>;

export const DrivesResponse = z.object({
  drives: z.array(Drive),
  pagination: CursorPagination,
});

export const DriveResponse = z.object({
  drive: Drive,
});

export const DriveSnapshot = z.object({
  id: z.string(),
  name: z.string(),
  driveId: z.string(),
  driveName: z.string(),
  projectId: z.string(),
  region: z.string(),
  maxSizeBytes: z.number(),
  sizeBytes: z.number(),
  createdAt: z.number(),
});

export type DriveSnapshotMetadata = z.infer<typeof DriveSnapshot>;

export const DriveSnapshotResponse = z.object({
  snapshot: DriveSnapshot,
});

export const DriveSnapshotsResponse = z.object({
  snapshots: z.array(DriveSnapshot),
  pagination: CursorPagination,
});

export const DriveFsStat = z.object({
  path: z.string(),
  type: z.enum(['file', 'dir', 'symlink', 'other']),
  size: z.number(),
  mode: z.number(),
  mtime: z.number(),
  linkTarget: z.string().optional(),
});

export type DriveFsStat = z.infer<typeof DriveFsStat>;

export const DriveFsCapabilities = z.object({
  writable: z.boolean(),
  maxFileSize: z.number(),
});

export type DriveFsCapabilities = z.infer<typeof DriveFsCapabilities>;

export const DriveFsCapabilitiesResponse = z.object({
  capabilities: DriveFsCapabilities,
});

export const DriveFsStatResponse = z.object({
  stat: DriveFsStat,
});

export const DriveFsListResponse = z.object({
  entries: z.array(DriveFsStat),
  pagination: CursorPagination,
});

export const DriveFsChangeResponse = z.object({});

export const DriveFsFlushResponse = z.object({
  revision: z.string().nullable(),
});

export type DriveFsFlushResult = z.infer<typeof DriveFsFlushResponse>;
