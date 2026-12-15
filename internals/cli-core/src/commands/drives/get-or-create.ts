import type Client from '../../util/client';
import output from '../../output-manager';
import { writeJsonResult } from '../../util/json-output';
import { getOrCreateSubcommand } from './command';
import {
  isValidDriveName,
  parse,
  parseDriveSize,
  printDrive,
  reportError,
  resolveProject,
  usageError,
  validNames,
  type DriveMetadata,
} from './shared';

// The Drives API's smallest drive.
const MIN_SIZE = 1024 ** 3;

export default async function getOrCreate(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    getOrCreateSubcommand.options
  );
  telemetry.trackCliArgumentName(args[0]);
  if (args.length !== 1 || !isValidDriveName(args[0])) {
    return usageError(
      client,
      'Specify one drive name with 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const [name] = args;
  const maxSize =
    flags['--max-size'] === undefined
      ? undefined
      : parseDriveSize(flags['--max-size']);
  if (flags['--max-size'] !== undefined && maxSize === undefined) {
    return usageError(
      client,
      '--max-size must be a positive size in bytes or binary units, such as 200GiB or 2TiB.'
    );
  }
  if (maxSize !== undefined && (maxSize < MIN_SIZE || maxSize % 4096 !== 0)) {
    return usageError(
      client,
      '--max-size must be at least 1GiB and a multiple of 4096 bytes.'
    );
  }
  const region = flags['--region']?.trim();
  if (region !== undefined && !validNames([region])) {
    return usageError(client, '--region must be a non-empty region.');
  }
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  output.spinner('Creating or retrieving drive');
  try {
    const { drive } = await client.fetch<{ drive: DriveMetadata }>(
      `/v1/drives/${encodeURIComponent(name)}`,
      {
        method: 'POST',
        accountId: project.org.id,
        body: { projectId: project.project.id, maxSizeBytes: maxSize, region },
        retry: { retries: 0 },
        redactUrl: true,
      }
    );
    output.stopSpinner();
    if (client.jsonMode)
      return writeJsonResult(client, { drive, outcome: 'ready' });
    printDrive(
      client,
      drive,
      project,
      'Ready',
      undefined,
      maxSize === undefined
    );
    return 0;
  } catch (error) {
    return reportError(client, error, {
      action: 'get or create',
      name,
      projectTarget: project.target,
      mutation: true,
    });
  }
}
