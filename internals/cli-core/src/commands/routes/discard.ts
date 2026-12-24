import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import { printNextSteps } from '../../util/output/next-steps';
import { discardSubcommand } from './command';
import plural from 'pluralize';
import {
  parseSubcommandArgs,
  printDiffSummary,
  projectApprovalTarget,
  STAGING_LEGACY,
  withGlobalFlags,
} from './shared';
import getRouteVersions from '../../util/routes/get-route-versions';
import updateRouteVersion from '../../util/routes/update-route-version';
import getRoutes from '../../util/routes/get-routes';
import stamp from '../../util/output/stamp';
import { outputAgentError } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';

export default async function discard(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, discardSubcommand, client);
  if (typeof parsed === 'number') return parsed;

  const link = await requireProjectContext(
    client,
    'routes',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  output.spinner(`Fetching route versions for ${chalk.bold(project.name)}`);

  const staged = await readStaged(client, project.id, teamId);

  if (!staged) {
    output.warn(
      `No staged changes to discard. Make changes first with ${chalk.cyan(
        withGlobalFlags(client, 'routes add')
      )}.`
    );
    return 0;
  }

  const { stagingVersion, changedRoutes, digest } = staged;

  if (changedRoutes.length > 0) {
    output.print(`\n${chalk.bold('Changes to be discarded:')}\n\n`);
    printDiffSummary(changedRoutes);
    output.print('\n');
  } else {
    output.print(
      `\n${chalk.gray('No changes detected in staging version.')}\n\n`
    );
  }

  const approval = await requireApproval(
    client,
    discardSubcommand.consequence,
    {
      kind: 'change',
      action: 'discard staged routing changes',
      ...projectApprovalTarget(project),
      effects: [
        changedRoutes.length > 0
          ? `Discards ${plural('staged change', changedRoutes.length, true)} to the routing rules of project ${project.name}.`
          : `Discards the staged routing version of project ${project.name}. It has no changes from the live routing rules.`,
        'This cannot be undone.',
      ],
      // An approval covers the staged changes the preview showed. Someone
      // staging more changes before the run makes it stale.
      digest,
    },
    parsed.flags,
    { legacy: STAGING_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // A person may leave the prompt open while someone stages more changes, so
  // what they approved is read again before anything is discarded.
  if (approval.prompted) {
    const current = await readStaged(client, project.id, teamId);
    if (current?.digest !== digest) {
      return stagedChanged(client, project.name);
    }
  }

  const updateStamp = stamp();
  output.spinner('Discarding staged changes');

  try {
    await updateRouteVersion(client, project.id, stagingVersion.id, 'discard', {
      teamId,
    });

    output.log(
      `${chalk.cyan('Success!')} Staged changes discarded ${chalk.gray(
        updateStamp()
      )}`
    );

    return 0;
  } catch (e: unknown) {
    const error = e as { message?: string };
    const msg = error.message || 'Failed to discard staged changes';
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'api_error',
        message: msg,
        next: [{ command: withGlobalFlags(client, 'routes discard-staging') }],
      });
      process.exit(1);
      return 1;
    }
    output.error(msg);
    return 1;
  }
}

/** The staged version, its changes from the live rules, and their digest. */
async function readStaged(
  client: Client,
  projectId: string,
  teamId: string | undefined
) {
  const { versions } = await getRouteVersions(client, projectId, { teamId });
  const stagingVersion = versions.find(v => v.isStaging);
  if (!stagingVersion) {
    return undefined;
  }

  output.spinner('Fetching staged changes');
  const { routes: diffRoutes } = await getRoutes(client, projectId, {
    teamId,
    versionId: stagingVersion.id,
    diff: true,
  });
  const changedRoutes = diffRoutes.filter(r => r.action !== undefined);
  output.stopSpinner();

  return {
    stagingVersion,
    changedRoutes,
    digest: effectsDigest({
      versionId: stagingVersion.id,
      changes: changedRoutes,
    }),
  };
}

function stagedChanged(client: Client, projectName: string): number {
  const message = `Can't discard staged routing changes for project ${projectName}. More changes were staged while you decided. Nothing was discarded.`;
  const command = withGlobalFlags(client, 'routes discard-staging');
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
  printNextSteps([
    { label: 'To see the current staged changes, run', command },
  ]);
  return 1;
}
