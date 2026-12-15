import type { DriveFsStat } from '../../util/drives/fs-stat';
import type Client from '../../util/client';
import output from '../../output-manager';
import { formatSize } from '../../util/drives/format-files';
import { writeJsonResult } from '../../util/json-output';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { filesInspectSubcommand } from './command';
import {
  driveFsPath,
  reportFsError,
  validateDriveArguments,
  validateSnapshot,
} from './files-shared';
import { parse, resolveProject } from './shared';

export default async function filesInspect(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesInspectSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: true });
  if (typeof target === 'number') return target;
  const snapshot = validateSnapshot(client, '--snapshot', flags['--snapshot']);
  if (typeof snapshot === 'number') return snapshot;
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  output.spinner('Fetching file');
  let stat: DriveFsStat;
  try {
    ({ stat } = await client.fetch<{ stat: DriveFsStat }>(
      driveFsPath(project, target.drive, 'stat', {
        path: target.path,
        ref: snapshot,
      }),
      { accountId: project.org.id, redactUrl: true }
    ));
  } catch (error) {
    return reportFsError(client, error, {
      action: 'inspect',
      drive: target.drive,
      path: target.path,
      project,
      snapshot,
    });
  }
  output.stopSpinner();
  if (client.jsonMode) return writeJsonResult(client, { file: stat });

  const rows: Array<[string, string | undefined]> = [
    ['Path', stat.path],
    ['Drive', target.drive],
    ['Snapshot', snapshot],
    ['Type', stat.type],
    [
      'Size',
      stat.type === 'dir'
        ? undefined
        : `${formatSize(stat)} (${stat.size} bytes)`,
    ],
    ['Mode', (stat.mode & 0o7777).toString(8).padStart(4, '0')],
    ['Modified', new Date(stat.mtime).toISOString()],
    ['Link target', stat.linkTarget],
  ];
  const lines = rows.flatMap(([label, value]) =>
    value === undefined ? [] : [formatAlignedLabel(label, remoteText(value))]
  );
  client.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}
