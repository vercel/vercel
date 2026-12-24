import type Client from '../../util/client';
import {
  canPromptForApproval,
  effectsDigest,
  requireApproval,
} from '../../util/approval';
import { isTeamExplicit } from '../../util/teams/is-team-explicit';
import { writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { deleteSubcommand } from './command';
import {
  drivePath,
  describeError,
  failure,
  getDrive,
  nextStep,
  parse,
  pinnedArgv,
  reportError,
  resolveProject,
  teamSlug,
  usageError,
  validNames,
  type DriveMetadata,
  type DriveProject,
} from './shared';

type DeleteFlags = ReturnType<typeof parse>['flags'];

export default async function deleteDrives(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    deleteSubcommand.options
  );
  telemetry.trackCliArgumentName(args);
  if (!args.length || !validNames(args)) {
    return usageError(client, 'Specify at least one non-empty drive name.');
  }
  const names = [...new Set(args.map(name => name.trim()))];
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  const lookups = await Promise.allSettled(
    names.map(name => getDrive(client, project, name))
  );
  const drives: DriveMetadata[] = [];
  for (const [index, lookup] of lookups.entries()) {
    if (lookup.status === 'rejected') {
      return reportError(client, lookup.reason, {
        action: 'inspect',
        name: names[index],
        projectTarget: project.target,
      });
    }
    drives.push(lookup.value);
  }
  const targets =
    names.length > 1 && canPromptForApproval(client) && !flags['--confirm-name']
      ? names
      : [names.length === 1 ? names[0] : names];
  // The approval's continuation repeats this command, so it names the
  // project: a project link that changes in between cannot redirect it.
  // It also repeats none of the command line's email scope, checkout paths,
  // or API URLs, and names the team.
  const originalArgv = client.argv;
  const teamExplicit = await isTeamExplicit(client);
  client.setArgv(pinnedArgv(client, project.project.id, teamExplicit));
  // drives[i] was fetched for names[i], whatever name the API returns.
  const driveIds = new Map(
    names.map((name, index) => [name, drives[index].id])
  );
  const projectTarget = `${remoteText(await teamSlug(client, project))}/${remoteText(project.project.name)}`;
  try {
    for (const target of targets) {
      const exitCode = await approve(
        client,
        project,
        projectTarget,
        target,
        driveIds,
        flags
      );
      if (exitCode !== undefined) return exitCode;
    }
  } finally {
    client.setArgv(originalArgv);
  }
  const results = await Promise.all(
    drives.map(async drive => {
      try {
        await client.fetch(drivePath(project, drive.id), {
          method: 'DELETE',
          accountId: project.org.id,
          retry: { retries: 0 },
          redactUrl: true,
        });
        return { name: drive.name, id: drive.id, outcome: 'deleted' as const };
      } catch (error) {
        const details = describeError(error, {
          action: 'delete',
          name: drive.name,
          projectTarget,
          mutation: true,
        });
        return {
          name: drive.name,
          id: drive.id,
          outcome:
            details.reason === 'unknown_outcome'
              ? ('unknown' as const)
              : ('failed' as const),
          error: details,
        };
      }
    })
  );
  const succeeded = results.filter(
    result => result.outcome === 'deleted'
  ).length;
  const failed = results.filter(result => result.outcome === 'failed').length;
  const unknown = results.filter(result => result.outcome === 'unknown').length;
  if (client.jsonMode) {
    writeJsonResult(client, {
      results,
      summary: { succeeded, failed, skipped: 0, unknown },
      next: [nextStep(client, ['list'], 'List remaining drives')],
    });
  } else {
    printAlignedLabel('Project', remoteText(project.target));
    // Names are the answer for a script; on a terminal the receipt shows them.
    const writeNames = !client.stdout.isTTY || client.nonInteractive;
    for (const result of results) {
      if (result.outcome === 'deleted') {
        printAlignedLabel('Deleted', remoteText(result.name), { gutter: '✓' });
        if (writeNames) client.stdout.write(`${remoteText(result.name)}\n`);
      } else {
        failure(
          client,
          result.error.reason,
          result.error.message,
          1,
          result.error.data
        );
      }
    }
  }
  return failed || unknown ? 1 : 0;
}

/** Asks to delete `target`; returns an exit code when it isn't approved. */
async function approve(
  client: Client,
  project: DriveProject,
  projectTarget: string,
  target: string | string[],
  driveIds: Map<string, string>,
  flags: DeleteFlags
): Promise<number | undefined> {
  const targetNames = typeof target === 'string' ? [target] : target;
  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: targetNames.length === 1 ? 'drive' : `${targetNames.length} drives`,
      target,
      team: projectTarget,
      // An agent's continuation must carry this, so it can't delete a drive
      // recreated under the same name, or one in another project.
      digest: effectsDigest({
        projectId: project.project.id,
        driveIds: targetNames.map(name => driveIds.get(name)),
      }),
      effects: [
        `Project: ${remoteText(project.target)}.`,
        ...targetNames.map(
          name => `Permanently deletes drive ${name} and all its data.`
        ),
      ],
    },
    flags
  );
  return approval.approved ? undefined : approval.exitCode;
}
