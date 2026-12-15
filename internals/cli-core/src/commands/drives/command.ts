import {
  confirmNameOption,
  effectsDigestOption,
  forceOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const contextOptions = [projectOption, jsonOption] as const;
const example = (name: string, args: string) => ({
  name,
  value: `${packageName} drives ${args}`,
});

const sortOrderOption = {
  name: 'sort-order',
  shorthand: null,
  type: String,
  argument: 'ORDER',
  deprecated: false,
  description: 'Sort order: asc or desc (default: desc)',
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List drives for a project',
  arguments: [],
  options: [
    ...contextOptions,
    {
      ...limitOption,
      description: 'Number of drives to return, up to 50 (default: 50)',
    },
    nextCursorOption,
    {
      name: 'name-prefix',
      shorthand: null,
      type: String,
      argument: 'PREFIX',
      deprecated: false,
      description: 'Filter by name prefix and sort by name',
    },
    sortOrderOption,
  ],
  examples: [
    example('List drives', 'list'),
    example('List drives as JSON', 'list --project my-project --json'),
    example(
      'Filter drives by name',
      'list --name-prefix cache --sort-order asc'
    ),
  ],
} as const;

export const getOrCreateSubcommand = {
  name: 'get-or-create',
  aliases: [],
  description: 'Create a drive if it does not exist, or retrieve it',
  arguments: [{ name: 'name', required: true }],
  options: [
    ...contextOptions,
    {
      name: 'max-size',
      shorthand: null,
      type: String,
      argument: 'SIZE',
      deprecated: false,
      description:
        'Maximum size in bytes or binary units, such as 200GiB or 2TiB. Fixed at creation (default: 1 TiB, or 1 GiB on Hobby)',
    },
    {
      name: 'region',
      shorthand: null,
      type: String,
      argument: 'REGION',
      deprecated: false,
      description: 'Region where the drive is created (default: iad1)',
    },
  ],
  examples: [
    example('Create or retrieve a drive', 'get-or-create cache'),
    example(
      'Set the size and region at creation',
      'get-or-create cache --max-size 200GiB --region iad1'
    ),
  ],
} as const;

export const forkSubcommand = {
  name: 'fork',
  aliases: [],
  description: 'Fork a drive with its data, maximum size, and region',
  arguments: [
    { name: 'drive', required: true },
    { name: 'name', required: true },
  ],
  options: contextOptions,
  examples: [example('Fork a drive', 'fork cache cache-copy')],
} as const;

export const deleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'remove', 'del'],
  description: 'Permanently delete one or more unattached drives',
  consequence: 'severe',
  arguments: [{ name: 'name', required: true, multiple: true }],
  options: [
    ...contextOptions,
    {
      ...confirmNameOption,
      type: [String],
      description:
        'Approve deletion by repeating this option for each drive name',
    },
    effectsDigestOption,
  ],
  examples: [
    example('Delete a drive', 'delete cache'),
    example(
      'Delete a drive without prompts',
      'delete cache --scope my-team --confirm-name cache'
    ),
    example(
      'Delete several drives without prompts',
      'delete cache cache-copy --scope my-team --confirm-name cache --confirm-name cache-copy'
    ),
  ],
} as const;

export const snapshotListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List snapshots for a drive',
  arguments: [{ name: 'drive', required: true }],
  options: [
    ...contextOptions,
    {
      ...limitOption,
      description: 'Number of snapshots to return, up to 50 (default: 50)',
    },
    nextCursorOption,
    {
      name: 'name-prefix',
      shorthand: null,
      type: String,
      argument: 'PREFIX',
      deprecated: false,
      description: 'Filter snapshots by name prefix',
    },
    {
      name: 'sort-by',
      shorthand: null,
      type: String,
      argument: 'FIELD',
      deprecated: false,
      description: 'Sort by name or createdAt (default: name)',
    },
    sortOrderOption,
  ],
  examples: [
    example('List snapshots', 'snapshots list cache'),
    example(
      'List recent snapshots as JSON',
      'snapshots list cache --sort-by createdAt --limit 5 --json'
    ),
  ],
} as const;

const sourceDriveOption = {
  name: 'drive',
  shorthand: null,
  type: String,
  argument: 'DRIVE',
  deprecated: false,
  description: 'Name of the drive that owns the snapshot (required)',
} as const;

export const snapshotForkSubcommand = {
  name: 'fork',
  aliases: [],
  description: 'Create a writable drive from a snapshot',
  arguments: [
    { name: 'snapshot', required: true },
    { name: 'name', required: true },
  ],
  options: [...contextOptions, sourceDriveOption],
  examples: [
    example(
      'Fork a drive snapshot',
      'snapshots fork backup cache-copy --drive cache'
    ),
  ],
} as const;

export const snapshotDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Permanently delete a drive snapshot',
  consequence: 'severe',
  arguments: [{ name: 'snapshot', required: true }],
  options: [
    ...contextOptions,
    sourceDriveOption,
    {
      ...confirmNameOption,
      type: [String],
      description:
        'Approve deletion by repeating the snapshot name. Requires an explicit project',
    },
    effectsDigestOption,
  ],
  examples: [
    example('Delete a drive snapshot', 'snapshots delete backup --drive cache'),
    example(
      'Delete a snapshot without prompts',
      'snapshots delete backup --drive cache --project my-project --scope my-team --confirm-name backup'
    ),
  ],
} as const;

const snapshotOption = {
  name: 'snapshot',
  shorthand: null,
  type: String,
  argument: 'SNAPSHOT',
  deprecated: false,
  description: 'Drive snapshot to read from (default: the live drive)',
} as const;

const driveArgument = {
  name: 'drive',
  required: true,
  description: 'Name of the drive',
} as const;

export const filesListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List files and directories in a drive',
  arguments: [
    driveArgument,
    {
      name: 'path',
      required: false,
      description: 'Directory to list (default: /)',
    },
  ],
  options: [
    ...contextOptions,
    {
      name: 'recursive',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'List everything below the directory',
    },
    snapshotOption,
    {
      ...limitOption,
      description: 'Number of entries to return, up to 10000 (default: 1000)',
    },
    nextCursorOption,
  ],
  examples: [
    example('List the root of a drive', 'files list cache'),
    example(
      'List a directory of a snapshot recursively',
      'files list cache /data --recursive --snapshot drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY'
    ),
  ],
} as const;

const filePathArgument = {
  name: 'path',
  required: true,
  description: 'Path of the file in the drive, such as /data/report.csv',
} as const;

export const filesInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show the type, size, mode, modification time, and link target of a file in a drive',
  arguments: [driveArgument, filePathArgument],
  options: [...contextOptions, snapshotOption],
  examples: [
    example('Inspect a file', 'files inspect cache /data/report.csv'),
    example(
      'Inspect a file in a snapshot as JSON',
      'files inspect cache /data/report.csv --snapshot drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY --json'
    ),
  ],
} as const;

const forceReplaceOption = {
  ...forceOption,
  description: 'Replace the --output file if it exists',
} as const;

export const filesDownloadSubcommand = {
  name: 'download',
  aliases: [],
  description: 'Download a file from a drive to stdout or a local file',
  arguments: [driveArgument, filePathArgument],
  options: [
    ...contextOptions,
    snapshotOption,
    {
      name: 'output',
      shorthand: 'o',
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'File or directory to save to, or - for raw bytes on stdout (default: stdout)',
    },
    forceReplaceOption,
  ],
  examples: [
    example('Print a file', 'files download cache /data/report.csv'),
    example(
      'Save a file from a snapshot',
      'files download cache /data/report.csv --snapshot drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY --output report.csv'
    ),
  ],
} as const;

const ifRevisionOption = {
  name: 'if-revision',
  shorthand: null,
  type: String,
  argument: 'REVISION',
  deprecated: false,
  description:
    "Change the drive only if it's at this revision, from an earlier flush, with no changes that aren't flushed",
} as const;

const noFlushOption = {
  name: 'no-flush',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    "Leave the change pending instead of flushing the drive. A flush commits every change that isn't flushed yet and prints the drive's revision",
} as const;

export const filesUploadSubcommand = {
  name: 'upload',
  aliases: [],
  description:
    'Upload a local file or stdin, up to 3.5 MiB, to a drive and flush the drive',
  arguments: [
    driveArgument,
    {
      name: 'path',
      required: true,
      description:
        'Path of the file in the drive, such as /data/report.csv. Missing directories are created',
    },
  ],
  options: [
    ...contextOptions,
    {
      name: 'file',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description: 'Local file to upload, or - for stdin',
    },
    {
      name: 'mode',
      shorthand: null,
      type: String,
      argument: 'MODE',
      deprecated: false,
      description:
        'Permission bits in octal, such as 644 or 0755 (default: 644 for a new file; a replaced file keeps its own)',
    },
    {
      ...forceOption,
      description:
        'Replace a file at the path. The check can miss a file written in the last minute, and without live reads for the drive the file is replaced without --force',
    },
    ifRevisionOption,
    noFlushOption,
  ],
  examples: [
    example(
      'Upload a file',
      'files upload cache /data/report.csv --file report.csv'
    ),
    {
      name: 'Upload from stdin as an executable',
      value: `cat run.sh | ${packageName} drives files upload cache /bin/run.sh --file - --mode 755`,
    },
    example(
      'Upload a file and leave it pending',
      'files upload cache /data/report.csv --file report.csv --no-flush'
    ),
  ],
} as const;

export const filesDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description:
    'Permanently delete a file, symbolic link, or directory from a drive and flush the drive',
  consequence: 'destructive',
  arguments: [
    driveArgument,
    {
      name: 'path',
      required: true,
      description:
        'Path to delete in the drive, such as /data/report.csv. A symbolic link is deleted, not what it points to',
    },
  ],
  options: [
    ...contextOptions,
    {
      name: 'recursive',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Delete a directory with everything in it',
    },
    {
      ...confirmNameOption,
      description:
        'Approve deletion by naming the path, such as /data/report.csv. Needs the project ID, or --project with --scope',
    },
    effectsDigestOption,
    ifRevisionOption,
    noFlushOption,
  ],
  examples: [
    example('Delete a file', 'files delete cache /data/report.csv'),
    example(
      'Delete a directory without prompts',
      'files delete cache /data --recursive --project my-project --scope my-team --confirm-name /data'
    ),
  ],
} as const;

export const filesRenameSubcommand = {
  name: 'rename',
  aliases: [],
  description:
    'Rename or move a file, symbolic link, or directory in a drive and flush the drive',
  arguments: [
    driveArgument,
    {
      name: 'from',
      required: true,
      description: 'Path to rename, such as /data/draft.csv',
    },
    {
      name: 'to',
      required: true,
      description:
        'New path, such as /data/report.csv. Missing directories are created',
    },
  ],
  options: [
    ...contextOptions,
    {
      ...forceOption,
      description:
        'Replace a file at the new path. The check can miss a file written in the last minute, and without live reads for the drive the file is replaced without --force',
    },
    ifRevisionOption,
    noFlushOption,
  ],
  examples: [
    example(
      'Rename a file',
      'files rename cache /data/draft.csv /data/report.csv'
    ),
    example(
      'Move a directory and leave the change pending',
      'files rename cache /tmp/build /data/build --no-flush'
    ),
  ],
} as const;

export const filesFlushSubcommand = {
  name: 'flush',
  aliases: [],
  description:
    "Commit the changes to a drive's files that aren't flushed yet and print the drive's revision",
  arguments: [driveArgument],
  options: contextOptions,
  examples: [
    example('Flush a drive', 'files flush cache'),
    example(
      'Flush a drive and get its revision as JSON',
      'files flush cache --json'
    ),
  ],
} as const;

export const exportSubcommand = {
  name: 'export',
  aliases: [],
  description:
    'Download a drive, or a directory in it, as a tar archive from a new snapshot',
  arguments: [
    driveArgument,
    {
      name: 'path',
      required: false,
      description: 'File or directory to export (default: /)',
    },
  ],
  options: [
    ...contextOptions,
    {
      name: 'since-snapshot',
      shorthand: null,
      type: String,
      argument: 'SNAPSHOT',
      deprecated: false,
      description:
        'Export only the changes since this snapshot from an earlier export',
    },
    {
      name: 'output',
      shorthand: 'o',
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'File or directory to save the archive to, or - for stdout (default: stdout when it is not a terminal)',
    },
    forceReplaceOption,
  ],
  examples: [
    example('Export a drive', 'export cache --output cache.tar'),
    example(
      'Export the changes since an earlier export',
      'export cache --since-snapshot drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY --output changes.tar'
    ),
    example('Extract a directory', 'export cache /data | tar -x'),
  ],
} as const;

export const importSubcommand = {
  name: 'import',
  aliases: [],
  description:
    'Unpack a tar archive into a directory of a drive and flush the drive. It merges with what is there, replacing files and symbolic links at the same paths. A large archive goes in pieces, each imported and flushed in turn',
  consequence: 'destructive',
  arguments: [
    driveArgument,
    {
      name: 'path',
      required: false,
      description:
        'Directory to unpack into, created when it is missing (default: /)',
    },
  ],
  options: [
    ...contextOptions,
    {
      name: 'file',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description: 'Local tar archive to import, or - for stdin',
    },
    {
      ...confirmNameOption,
      description:
        "Approve replacing what's in the directory by naming it, such as /data. Needs the project ID, or --project with --scope. Not needed when the directory is missing or empty",
    },
    effectsDigestOption,
    ifRevisionOption,
    {
      name: 'piece-size',
      shorthand: null,
      type: String,
      argument: 'SIZE',
      deprecated: false,
      description:
        'Largest piece of the archive to send in one request, such as 512MB (default: 1GB, at most 2GB)',
    },
    {
      name: 'from-piece',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description:
        'Piece of the archive file to start from, to finish an import that stopped. Pass the same --piece-size',
    },
  ],
  examples: [
    example('Import an archive', 'import cache --file cache.tar'),
    example(
      'Finish an import that stopped at its third piece',
      'import cache --file cache.tar --from-piece 3 --piece-size 1GB'
    ),
    example(
      'Import into a directory without prompts',
      'import cache /data --file data.tar --project my-project --scope my-team --confirm-name /data'
    ),
    {
      name: 'Copy a local directory into a drive',
      value: `tar -c -C ./data . | ${packageName} drives import cache /data --file -`,
    },
  ],
} as const;

export const snapshotSubcommand = {
  name: 'snapshot',
  aliases: [],
  description: 'Create a named, read-only snapshot of a drive',
  arguments: [
    { name: 'drive', required: true },
    { name: 'snapshot', required: true },
  ],
  options: contextOptions,
  examples: [example('Create a drive snapshot', 'snapshot cache backup')],
} as const;

export const snapshotsSubcommand = {
  name: 'snapshots',
  aliases: [],
  description: 'Manage drive snapshots',
  arguments: [],
  options: contextOptions,
  examples: [],
  subcommands: [
    snapshotListSubcommand,
    snapshotForkSubcommand,
    snapshotDeleteSubcommand,
  ],
} as const;

export const mountSubcommand = {
  name: 'mount',
  aliases: [],
  description: 'Mount a drive snapshot as a read-only folder',
  arguments: [
    driveArgument,
    { name: 'dir', required: true, description: 'Empty folder to mount it on' },
  ],
  options: [
    projectOption,
    { ...snapshotOption, description: 'Drive snapshot to mount' },
  ],
  examples: [
    example(
      'Mount a snapshot until Ctrl-C',
      'mount cache ./cache --snapshot drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY'
    ),
  ],
} as const;

export const filesSubcommand = {
  name: 'files',
  aliases: [],
  description: 'Read and change files in a drive',
  arguments: [],
  subcommands: [
    filesListSubcommand,
    filesInspectSubcommand,
    filesDownloadSubcommand,
    filesUploadSubcommand,
    filesDeleteSubcommand,
    filesRenameSubcommand,
    filesFlushSubcommand,
  ],
  options: [jsonOption],
  examples: [],
} as const;

export const drivesCommand = {
  name: 'drives',
  aliases: [],
  description: 'Manage persistent drives for a project',
  arguments: [],
  subcommands: [
    listSubcommand,
    getOrCreateSubcommand,
    forkSubcommand,
    deleteSubcommand,
    snapshotSubcommand,
    snapshotsSubcommand,
    filesSubcommand,
    exportSubcommand,
    importSubcommand,
    mountSubcommand,
  ],
  options: [jsonOption],
  examples: [],
} as const;
