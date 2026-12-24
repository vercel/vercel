import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  findAppById,
  getOidcPolicy,
  type UpdateOidcPolicyBody,
  updateOidcPolicy,
} from '../../util/oidc-policies/api';
import { updateSubcommand } from './command';
import { formatPolicyReceipt } from './format';
import {
  isExit,
  readAccess,
  keepWildcards,
  readClaims,
  resolveProjectIds,
  splitList,
} from './input';
import {
  fail,
  handleApiError,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  readPolicyId,
  resolveTeamName,
  step,
  usageError,
} from './shared';

export default async function update(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(
    client,
    argv,
    updateSubcommand.options,
    'update'
  );
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const id = readPolicyId(client, json, args, 'update');
  if (typeof id === 'number') return id;

  const name = flags['--name'];
  const rawClaims = flags['--claim'] ?? [];
  const commands = flags['--command'] ?? [];
  const access = flags['--access'];
  const projects = splitList(flags['--project']);
  const allProjects = Boolean(flags['--all-projects']);
  if (flags['--project'] !== undefined && projects.length === 0) {
    return usageError(
      client,
      json,
      '--project is empty. Pass project names or IDs, or use --all-projects to apply the policy to all projects.',
      'update'
    );
  }

  if (projects.length > 0 && allProjects) {
    return usageError(
      client,
      json,
      'Pass --project or --all-projects, not both.',
      'update'
    );
  }
  if (
    name === undefined &&
    rawClaims.length === 0 &&
    commands.length === 0 &&
    access === undefined &&
    projects.length === 0 &&
    !allProjects
  ) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: 'Nothing to update. Pass at least one option to change.',
      next: [step(client, ['update', '--help'], 'See all options')],
    });
  }

  const body: UpdateOidcPolicyBody = {};
  if (name !== undefined) body.name = name;
  if (rawClaims.length > 0) {
    const claims = readClaims(client, json, rawClaims, 'update');
    if (isExit(claims)) return claims.exitCode;
    body.claims = claims;
  }

  await resolveTeamName(client);

  progress(client, json, 'Fetching OIDC policy…');
  let current;
  try {
    current = await getOidcPolicy(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `update OIDC policy ${id}`,
      policyId: id,
    });
  }
  output.stopSpinner();

  if (body.claims) {
    body.claims = keepWildcards(body.claims, current.claims);
  }

  const app = findAppById(current.appId);
  if (!app) {
    return fail(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `OIDC policy ${id} is for an app this version of Vercel CLI can't update.`,
    });
  }
  const accessBody = readAccess(
    client,
    json,
    app,
    { commands, access, projects, allProjects },
    { required: false, subcommand: 'update' }
  );
  if (isExit(accessBody)) return accessBody.exitCode;
  Object.assign(body, accessBody);

  if (allProjects) {
    body.resources = { projectIds: ['*'] };
  } else if (projects.length > 0) {
    progress(client, json, 'Resolving projects…');
    const projectIds = await resolveProjectIds(client, json, projects);
    if (isExit(projectIds)) return projectIds.exitCode;
    body.resources = { projectIds };
  }

  progress(client, json, 'Updating OIDC policy…');
  let policy;
  try {
    policy = await updateOidcPolicy(client, id, body);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `update OIDC policy ${id}`,
      policyId: id,
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, {
      oidcPolicy: policy,
      outcome: 'updated',
      next: [
        step(client, ['inspect', policy.policyId], 'Inspect the OIDC policy'),
      ],
    });
  }
  output.success(`Updated OIDC policy ${policy.policyId}`);
  output.print(`${formatPolicyReceipt(client, policy)}\n`);
  printStdoutIdentifier(client, policy.policyId);
  return 0;
}
