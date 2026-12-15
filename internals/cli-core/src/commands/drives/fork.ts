import type Client from '../../util/client';
import output from '../../output-manager';
import { writeJsonResult } from '../../util/json-output';
import { forkSubcommand } from './command';
import {
  drivePath,
  getDrive,
  isValidDriveName,
  parse,
  printDrive,
  reportError,
  resolveProject,
  usageError,
  validNames,
  type DriveMetadata,
} from './shared';

export default async function fork(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    forkSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentName(args[1]);
  if (args.length !== 2 || !validNames(args)) {
    return usageError(
      client,
      'Specify the parent drive name and the new drive name.'
    );
  }
  if (!isValidDriveName(args[0])) {
    return usageError(
      client,
      'The parent drive name must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  if (!isValidDriveName(args[1])) {
    return usageError(
      client,
      'The new drive name must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const [parent, name] = args;
  if (parent === name)
    return usageError(
      client,
      'The new drive name must differ from the parent name.'
    );
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  try {
    await getDrive(client, project, parent);
  } catch (error) {
    return reportError(client, error, {
      action: 'inspect',
      name: parent,
      projectTarget: project.target,
    });
  }
  output.spinner('Forking drive');
  try {
    const { drive } = await client.fetch<{ drive: DriveMetadata }>(
      drivePath(project, parent, '/fork'),
      {
        method: 'POST',
        accountId: project.org.id,
        body: { name },
        retry: { retries: 0 },
        redactUrl: true,
      }
    );
    output.stopSpinner();
    if (client.jsonMode)
      return writeJsonResult(client, { drive, outcome: 'forked' });
    printDrive(client, drive, project, 'Forked', parent);
    return 0;
  } catch (error) {
    return reportError(client, error, {
      action: 'fork',
      name: parent,
      forkName: name,
      projectTarget: project.target,
      mutation: true,
    });
  }
}
