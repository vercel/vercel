import type Client from '../../util/client';
import output from '../../output-manager';
import { filesRenameSubcommand } from './command';
import {
  changeFlags,
  checkDestination,
  finishChange,
  reportChangeError,
  sendChange,
  validateChangeOptions,
} from './files-changes';
import { validateDriveArguments } from './files-shared';
import { parse, resolveProject, usageError } from './shared';

export default async function filesRename(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesRenameSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentFrom(args[1]);
  telemetry.trackCliArgumentTo(args[2]);
  if (args.length !== 3) {
    return usageError(
      client,
      'Specify the drive name, the path to rename, and its new path.'
    );
  }
  const [drive, fromArg, toArg] = args;
  const source = validateDriveArguments(client, [drive, fromArg], {
    pathRequired: true,
  });
  if (typeof source === 'number') return source;
  const destination = validateDriveArguments(client, [drive, toArg], {
    pathRequired: true,
  });
  if (typeof destination === 'number') return destination;
  const from = source.path;
  const to = destination.path;
  if (from === '/' || to === '/') {
    return usageError(client, "Can't rename the root of the drive.");
  }
  if (from === to) {
    return usageError(client, 'The new path is the same as the old one.');
  }
  if (to.startsWith(`${from}/`)) {
    return usageError(client, "Can't move a directory into itself.");
  }
  const options = validateChangeOptions(client, flags);
  if (typeof options === 'number') return options;
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  const destinationCheck = await checkDestination(client, project, {
    action: 'rename to',
    drive,
    path: to,
    force: Boolean(flags['--force']),
    allowDirectory: true,
    retry: ['files', 'rename', drive, from, to, ...changeFlags(options)],
  });
  if (typeof destinationCheck === 'number') return destinationCheck;

  output.spinner('Renaming');
  try {
    await sendChange(client, project, drive, 'rename', {
      body: { from, to, ifRevision: options.ifRevision },
    });
  } catch (error) {
    return reportChangeError(client, error, {
      action: 'rename',
      drive,
      path: from,
      to,
      project,
    });
  }
  return finishChange(client, project, options, {
    drive,
    outcome: 'renamed',
    target: to,
    rows: [
      ['From', from],
      ...(destinationCheck.replaced
        ? [['Replaced', 'the existing file'] as [string, string]]
        : []),
    ],
    result: {
      file: { drive, from, to },
      replaced: destinationCheck.replaced,
      ...(destinationCheck.warnings.length && {
        warnings: destinationCheck.warnings,
      }),
    },
  });
}
