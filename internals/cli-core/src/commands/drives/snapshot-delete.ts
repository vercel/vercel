import { getPlatformEnv } from '@vercel/build-utils';
import type { DriveSnapshotMetadata } from '@vercel/drives';
import type Client from '../../util/client';
import {
  effectsDigest,
  requireApproval,
  type ApprovalResult,
} from '../../util/approval';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { isTeamExplicit } from '../../util/teams/is-team-explicit';
import { snapshotDeleteSubcommand } from './command';
import {
  failure,
  isValidDriveName,
  parse,
  pinnedArgv,
  reportError,
  resolveProject,
  snapshotRecoveryStep,
  teamSlug,
  usageError,
} from './shared';
import {
  getSnapshot,
  resolveSnapshot,
  snapshotTargetPath,
} from './snapshot-target';

export default async function deleteSnapshot(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    snapshotDeleteSubcommand.options
  );
  const [snapshotName] = args;
  const driveName = flags['--drive'];
  telemetry.trackCliArgumentSnapshot(snapshotName);
  if (args.length !== 1) {
    return usageError(client, 'Specify the snapshot name to delete.');
  }
  if (driveName === undefined) {
    return usageError(client, 'Specify the source drive with --drive <DRIVE>.');
  }
  if (!isValidDriveName(snapshotName) || !isValidDriveName(driveName)) {
    return usageError(
      client,
      'Drive and snapshot names must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const projectOption = flags['--project'];
  const hasExplicitProject =
    projectOption?.trim() ||
    (getPlatformEnv('ORG_ID')?.trim() && getPlatformEnv('PROJECT_ID')?.trim());
  if (flags['--confirm-name'] !== undefined && !hasExplicitProject) {
    return usageError(
      client,
      'With --confirm-name, pass --project <PROJECT> or set both VERCEL_ORG_ID and VERCEL_PROJECT_ID.'
    );
  }
  const project = await resolveProject(client, projectOption);
  if (typeof project === 'number') return project;
  const snapshot = await resolveSnapshot(
    client,
    project,
    driveName,
    snapshotName
  );
  if (typeof snapshot === 'number') return snapshot;

  const sourceDrive = snapshot.driveName;
  const recovery = snapshotRecoveryStep(
    client,
    project,
    sourceDrive,
    snapshot.name
  );
  const originalArgv = client.argv;
  const explicitTeam = await isTeamExplicit(client);
  const teamName = remoteText(await teamSlug(client, project));
  const projectName = remoteText(project.project.name);
  client.setArgv(pinnedArgv(client, project.project.id, explicitTeam));
  let approval: ApprovalResult;
  try {
    approval = await requireApproval(
      client,
      snapshotDeleteSubcommand.consequence,
      {
        kind: 'delete',
        noun: 'snapshot',
        target: snapshotName,
        team: `${teamName}/${projectName}/${sourceDrive}`,
        digest: effectsDigest({
          projectId: project.project.id,
          driveId: snapshot.driveId,
          snapshotId: snapshot.id,
        }),
        effects: [
          `Permanently deletes snapshot ${snapshot.name} from drive ${sourceDrive} in project ${projectName} (team ${teamName}).`,
        ],
      },
      flags
    );
  } finally {
    client.setArgv(originalArgv);
  }
  if (!approval.approved) return approval.exitCode;

  if (approval.prompted) {
    try {
      const current = await getSnapshot(
        client,
        project,
        sourceDrive,
        snapshot.name
      );
      if (current.id !== snapshot.id || current.driveId !== snapshot.driveId) {
        return failure(
          client,
          'effects_changed',
          'The snapshot changed during approval. Nothing was deleted.',
          1,
          undefined,
          [recovery]
        );
      }
    } catch (error) {
      return reportError(client, error, {
        action: 'find',
        name: sourceDrive,
        snapshotName: snapshot.name,
        projectTarget: project.target,
      });
    }
  }
  try {
    const { snapshot: deleted } = await client.fetch<{
      snapshot: DriveSnapshotMetadata;
    }>(snapshotTargetPath(project, snapshot.driveId, snapshot.id), {
      method: 'DELETE',
      accountId: project.org.id,
      retry: { retries: 0 },
      redactUrl: true,
    });
    if (client.jsonMode) {
      return writeJsonResult(client, { snapshot: deleted, outcome: 'deleted' });
    }
    printAlignedLabel('Deleted', remoteText(deleted.name), { gutter: '✓' });
    printAlignedLabel('Project', remoteText(project.target));
    printAlignedLabel('Drive', sourceDrive);
    if (!client.stdout.isTTY || client.nonInteractive) {
      client.stdout.write(`${remoteText(deleted.name)}\n`);
    }
    return 0;
  } catch (error) {
    return reportError(client, error, {
      action: 'delete',
      name: sourceDrive,
      snapshotName: snapshot.name,
      projectTarget: project.target,
      mutation: true,
      recovery,
    });
  }
}
