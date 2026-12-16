import type Client from '../../util/client';
import output from '../../output-manager';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { filesFlushSubcommand } from './command';
import { flushDrive, reportChangeError } from './files-changes';
import { isValidDriveName, parse, resolveProject, usageError } from './shared';

export default async function filesFlush(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesFlushSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  const [drive] = args;
  if (args.length !== 1 || drive === undefined) {
    return usageError(client, 'Specify the drive name.');
  }
  if (!isValidDriveName(drive)) {
    return usageError(
      client,
      'The drive name must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  output.spinner('Flushing drive');
  let revision: string | null;
  try {
    revision = await flushDrive(client, project, drive);
  } catch (error) {
    return reportChangeError(client, error, {
      action: 'flush',
      drive,
      project,
    });
  }
  output.stopSpinner();
  if (client.jsonMode) {
    return writeJsonResult(client, {
      flush: { drive, revision },
      outcome: 'flushed',
    });
  }
  printAlignedLabel('Flushed', `drive ${drive}`, { gutter: '✓' });
  if (revision) {
    printAlignedLabel('Revision', remoteText(revision));
    // The revision is the answer for a script; on a terminal the receipt shows it.
    if (!client.stdout.isTTY || client.nonInteractive) {
      client.stdout.write(`${revision}\n`);
    }
  } else {
    output.print('\n  The drive has no changes yet, so it has no revision.\n');
  }
  return 0;
}
