import { getPlatformEnv } from '@vercel/build-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { effectsDigest, requireApproval } from '../../util/approval';
import { isTeamExplicit } from '../../util/teams/is-team-explicit';
import { remoteText } from '../../util/output/remote-text';
import { getCommandNamePlain } from '../../util/pkg-name';
import { filesDeleteSubcommand } from './command';
import {
  finishChange,
  reportChangeError,
  sendChange,
  validateChangeOptions,
} from './files-changes';
import { validateDriveArguments } from './files-shared';
import {
  getDrive,
  parse,
  pinnedArgv,
  reportError,
  resolveProject,
  teamSlug,
  usageError,
} from './shared';

export default async function filesDelete(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesDeleteSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: true });
  if (typeof target === 'number') return target;
  if (target.path === '/') {
    return usageError(
      client,
      `Can't delete the root of the drive. To delete the whole drive, use ${getCommandNamePlain('drives delete')}.`
    );
  }
  const options = validateChangeOptions(client, flags);
  if (typeof options === 'number') return options;
  const recursive = Boolean(flags['--recursive']);
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  output.spinner('Fetching drive');
  let driveId: string;
  try {
    driveId = (await getDrive(client, project, target.drive)).id;
  } catch (error) {
    return reportError(client, error, {
      action: 'inspect',
      name: target.drive,
      projectTarget: project.target,
    });
  }
  output.stopSpinner();

  // --confirm-name names only the path. Link files in the checkout can pick
  // the project, or the team of a project name, and point it at another
  // project with the same drive and path, so the person still has to see it.
  const teamExplicit = await isTeamExplicit(client);
  const projectPinned =
    flags['--project'] === project.project.id ||
    (flags['--project'] !== undefined && teamExplicit) ||
    flags['--effects-digest'] !== undefined ||
    Boolean(getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID'));
  const team = await teamSlug(client, project);
  // The approval's continuation repeats this command, so it names the
  // project: a project link that changes in between can't redirect it.
  const originalArgv = client.argv;
  client.setArgv(pinnedArgv(client, project.project.id, teamExplicit));
  let approval: Awaited<ReturnType<typeof requireApproval>>;
  try {
    approval = await requireApproval(
      client,
      filesDeleteSubcommand.consequence,
      {
        kind: 'delete',
        noun: recursive ? 'directory' : 'file',
        identifier: 'path',
        target: target.path,
        // An agent's continuation must carry this, so it can't delete from a
        // drive recreated under the same name, or one in another project, or
        // flush when the approval left the deletion pending.
        digest: effectsDigest({
          projectId: project.project.id,
          driveId,
          path: target.path,
          recursive,
          flush: options.flush,
          ifRevision: options.ifRevision,
        }),
        effects: [
          team === project.org.id
            ? `Team: ${remoteText(team)}.`
            : `Team: ${remoteText(team)} (${remoteText(project.org.id)}).`,
          `Project: ${remoteText(project.project.name)} (${remoteText(project.project.id)}).`,
          recursive
            ? `Permanently deletes ${target.path} and everything in it from drive ${target.drive}.`
            : `Permanently deletes ${target.path} from drive ${target.drive}.`,
          options.flush
            ? "Flushes the drive, which commits every change that isn't flushed yet."
            : 'Leaves the deletion pending until the drive is flushed.',
          'This cannot be undone.',
        ],
      },
      projectPinned ? flags : { ...flags, '--confirm-name': undefined }
    );
  } finally {
    client.setArgv(originalArgv);
  }
  if (!approval.approved) return approval.exitCode;

  output.spinner('Deleting');
  try {
    await sendChange(client, project, target.drive, 'rm', {
      body: {
        path: target.path,
        recursive: recursive || undefined,
        ifRevision: options.ifRevision,
      },
    });
  } catch (error) {
    return reportChangeError(client, error, {
      action: 'delete',
      drive: target.drive,
      path: target.path,
      project,
      options,
    });
  }
  return finishChange(client, project, options, {
    drive: target.drive,
    outcome: 'deleted',
    target: target.path,
    rows: [],
    result: {
      file: { drive: target.drive, path: target.path, recursive },
    },
  });
}
