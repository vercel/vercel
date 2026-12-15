import { z } from 'zod';

const cursorContext = z.object({
  version: z.literal(1),
  cursor: z.string().min(1),
  projectId: z.string().min(1),
  teamId: z.string().min(1),
  namePrefix: z.string(),
  sortOrder: z.enum(['asc', 'desc']),
});

const cursorSchema = cursorContext.extend({
  command: z.literal('drives list'),
});
const snapshotCursorSchema = cursorContext.extend({
  command: z.literal('drives snapshots list'),
  driveName: z.string().min(1),
  sortBy: z.enum(['name', 'createdAt']),
});

type DriveListCursor = z.infer<typeof cursorSchema>;
type SnapshotListCursor = z.infer<typeof snapshotCursorSchema>;

export function encodeDriveListCursor(
  position: Omit<DriveListCursor, 'version' | 'command'>
): string {
  return Buffer.from(
    JSON.stringify({ version: 1, command: 'drives list', ...position })
  ).toString('base64url');
}

export function decodeDriveListCursor(
  value: string
): DriveListCursor | undefined {
  return cursorSchema.safeParse(decodeCursor(value)).data;
}

export function encodeSnapshotListCursor(
  position: Omit<SnapshotListCursor, 'version' | 'command'>
): string {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      command: 'drives snapshots list',
      ...position,
    })
  ).toString('base64url');
}

export function decodeSnapshotListCursor(
  value: string
): SnapshotListCursor | undefined {
  return snapshotCursorSchema.safeParse(decodeCursor(value)).data;
}

function decodeCursor(value: string): unknown {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString());
  } catch {
    return undefined;
  }
}
