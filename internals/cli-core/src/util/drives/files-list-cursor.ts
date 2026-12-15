import { z } from 'zod';

const cursorSchema = z.object({
  version: z.literal(1),
  command: z.literal('drives files list'),
  cursor: z.string().min(1),
  projectId: z.string().min(1),
  teamId: z.string().min(1),
  drive: z.string().min(1),
  path: z.string().min(1),
  recursive: z.boolean(),
  snapshot: z.string().nullable(),
});

type DriveFilesListCursor = z.infer<typeof cursorSchema>;

export function encodeDriveFilesListCursor(
  position: Omit<DriveFilesListCursor, 'version' | 'command'>
): string {
  return Buffer.from(
    JSON.stringify({ version: 1, command: 'drives files list', ...position })
  ).toString('base64url');
}

export function decodeDriveFilesListCursor(
  value: string
): DriveFilesListCursor | undefined {
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(value, 'base64url').toString())
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
