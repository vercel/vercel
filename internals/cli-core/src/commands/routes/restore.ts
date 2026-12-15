import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import { printNextSteps } from '../../util/output/next-steps';
import { restoreSubcommand } from './command';
import plural from 'pluralize';
import {
  parseSubcommandArgs,
  printDiffSummary,
  findVersionById,
  projectApprovalTarget,
  STAGING_LEGACY,
  validateRouteIdsForApproval,
  withGlobalFlags,
} from './shared';
import { validateRequiredArguments } from '../../util/command-arguments';
import getRouteVersions from '../../util/routes/get-route-versions';
import updateRouteVersion from '../../util/routes/update-route-version';
import getRoutes from '../../util/routes/get-routes';
import stamp from '../../util/output/stamp';
import { outputAgentError } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';

export default async function restore(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, restoreSubcommand, client);
  if (typeof parsed === 'number') return parsed;

  const error = validateRequiredArguments(parsed.args, ['version-id']);
  if (error) {
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'missing_arguments',
        message: error,
        next: [
          {
            command: withGlobalFlags(client, 'routes restore <version-id>'),
          },
          { command: withGlobalFlags(client, 'routes list-versions') },
        ],
      });
      process.exit(1);
      return 2;
    }
    output.error(error);
    return 2;
  }

  const link = await requireProjectContext(
    client,
    'routes',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  const [versionIdentifier] = parsed.args;

  output.spinner(`Fetching route versions for ${chalk.bold(project.name)}`);

  const { versions } = await getRouteVersions(client, project.id, { teamId });

  const result = findVersionById(client, versions, versionIdentifier);
  if (result.error) {
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'invalid_arguments',
        message: result.error,
        next: [{ command: withGlobalFlags(client, 'routes list-versions') }],
      });
      process.exit(1);
      return 2;
    }
    output.error(result.error);
    return 2;
  }
  const version = result.version;
  if (!version) {
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'not_found',
        message: 'Version not found.',
        next: [{ command: withGlobalFlags(client, 'routes list-versions') }],
      });
      process.exit(1);
      return 1;
    }
    output.error('Version not found.');
    return 1;
  }

  if (version.isLive) {
    const liveMsg = `Version ${version.id.slice(0, 12)} is currently live. You cannot restore the live version. Run ${withGlobalFlags(client, 'routes list-versions')} to see previous versions you can restore.`;
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'invalid_arguments',
        message: liveMsg,
        next: [{ command: withGlobalFlags(client, 'routes list-versions') }],
      });
      process.exit(1);
      return 2;
    }
    output.error(
      `Version ${chalk.bold(
        version.id.slice(0, 12)
      )} is currently live. You cannot restore the live version.\nRun ${chalk.cyan(
        withGlobalFlags(client, 'routes list-versions')
      )} to see previous versions you can restore.`
    );
    return 2;
  }

  if (version.isStaging) {
    const stagingMsg = `Version ${version.id.slice(0, 12)} is staged. Use ${withGlobalFlags(client, 'routes publish')} to publish it instead.`;
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'invalid_arguments',
        message: stagingMsg,
        next: [{ command: withGlobalFlags(client, 'routes publish --yes') }],
      });
      process.exit(1);
      return 2;
    }
    output.error(
      `Version ${chalk.bold(
        version.id.slice(0, 12)
      )} is staged. Use ${chalk.cyan(
        withGlobalFlags(client, 'routes publish')
      )} to publish it instead.`
    );
    return 2;
  }

  // The retry and receipt name the version by the ID the API returned, so an
  // ID that isn't safe to put in a command is refused before anyone is asked.
  if (
    !validateRouteIdsForApproval(
      client,
      [version.id],
      'restored',
      'routing version'
    )
  ) {
    return 1;
  }

  output.spinner('Fetching changes');
  const { changedRoutes, digest } = await readRestore(
    client,
    project.id,
    teamId,
    version.id,
    versions
  );

  if (changedRoutes.length > 0) {
    output.print(`\n${chalk.bold('Changes to be restored:')}\n\n`);
    printDiffSummary(changedRoutes);
    output.print('\n');
  } else {
    output.print(
      `\n${chalk.gray('No changes detected from current production version.')}\n\n`
    );
  }

  const approval = await requireApproval(
    client,
    restoreSubcommand.consequence,
    {
      kind: 'change',
      action: `restore routing version ${version.id}`,
      ...projectApprovalTarget(project),
      effects: [
        `Replaces the live routing rules of project ${project.name} with version ${version.id}, immediately.`,
        ...(changedRoutes.length > 0
          ? [
              `Makes ${plural('change', changedRoutes.length, true)} to the live routing rules.`,
            ]
          : []),
      ],
      // An approval covers the version, the live version it replaces, and
      // the changes the preview showed. Publishing first makes it stale.
      digest,
    },
    parsed.flags,
    { legacy: STAGING_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // A person may leave the prompt open while someone publishes, so what they
  // approved is read again before anything is restored.
  if (approval.prompted) {
    const { versions: currentVersions } = await getRouteVersions(
      client,
      project.id,
      { teamId }
    );
    const current = await readRestore(
      client,
      project.id,
      teamId,
      version.id,
      currentVersions
    );
    if (current.digest !== digest) {
      return liveChanged(client, project.name, version.id);
    }
  }

  const updateStamp = stamp();
  output.spinner(`Restoring version ${chalk.bold(version.id.slice(0, 12))}`);

  try {
    const { version: newVersion } = await updateRouteVersion(
      client,
      project.id,
      version.id,
      'restore',
      { teamId }
    );

    output.log(
      `${chalk.cyan('Success!')} Version ${chalk.bold(
        newVersion.id.slice(0, 12)
      )} restored to production ${chalk.gray(updateStamp())}`
    );

    if (newVersion.ruleCount !== undefined) {
      output.print(
        `  ${chalk.bold('Active routes:')} ${newVersion.ruleCount}\n`
      );
    }

    return 0;
  } catch (e: unknown) {
    const error = e as { message?: string };
    const msg = error.message || 'Failed to restore version';
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'api_error',
        message: msg,
        next: [
          {
            command: withGlobalFlags(client, `routes restore ${version.id}`),
          },
        ],
      });
      process.exit(1);
      return 1;
    }
    output.error(msg);
    return 1;
  }
}

/**
 * The changes restoring `versionId` makes and their digest. The digest also
 * covers the live version, since the diff only carries the restored side of
 * each route: a publish to a route already in the diff would not change it.
 */
async function readRestore(
  client: Client,
  projectId: string,
  teamId: string | undefined,
  versionId: string,
  versions: Awaited<ReturnType<typeof getRouteVersions>>['versions']
) {
  const { routes: diffRoutes } = await getRoutes(client, projectId, {
    teamId,
    versionId,
    diff: true,
  });
  const changedRoutes = diffRoutes.filter(r => r.action !== undefined);
  const live = versions.find(v => v.isLive);
  output.stopSpinner();
  return {
    changedRoutes,
    digest: effectsDigest({
      versionId,
      live: live ? { id: live.id, lastModified: live.lastModified } : null,
      changes: changedRoutes,
    }),
  };
}

function liveChanged(
  client: Client,
  projectName: string,
  versionId: string
): number {
  const message = `Can't restore routing version ${versionId} for project ${projectName}. The live routing rules changed while you decided. Nothing was restored.`;
  const command = withGlobalFlags(client, `routes restore ${versionId}`);
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.EFFECTS_CHANGED,
        message,
        next: [{ command }],
      },
      1
    );
  }
  output.error(message);
  printNextSteps([{ label: 'To see the changes again, run', command }]);
  return 1;
}
