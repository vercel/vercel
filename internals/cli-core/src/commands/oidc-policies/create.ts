import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import {
  type CreateOidcPolicyBody,
  createOidcPolicy,
  findAppBySlug,
} from '../../util/oidc-policies/api';
import { createSubcommand } from './command';
import { formatPolicyReceipt } from './format';
import {
  isExit,
  readAccess,
  readApp,
  readClaims,
  readIssuer,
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
  resolveTeamName,
  step,
  usageError,
} from './shared';

export default async function create(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(
    client,
    argv,
    createSubcommand.options,
    'create'
  );
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel oidc-policies create takes no arguments. Name the policy with --name.',
      'create'
    );
  }

  const app =
    readApp(client, json, flags['--app'], 'create') ??
    findAppBySlug('vercel-cli');
  if (isExit(app)) return app.exitCode;
  if (!app) throw new Error('The vercel-cli app is missing');

  const issuerUrl = readIssuer(client, json, flags['--issuer'], 'create');
  if (isExit(issuerUrl)) return issuerUrl.exitCode;

  const claims = readClaims(client, json, flags['--claim'] ?? [], 'create');
  if (isExit(claims)) return claims.exitCode;

  const projects = splitList(flags['--project']);
  if (flags['--project'] !== undefined && projects.length === 0) {
    return usageError(
      client,
      json,
      '--project is empty. Pass project names or IDs, or omit --project to apply the policy to all projects.',
      'create'
    );
  }
  const access = readAccess(
    client,
    json,
    app,
    { commands: flags['--command'], access: flags['--access'], projects },
    { required: true, subcommand: 'create' }
  );
  if (isExit(access)) return access.exitCode;

  const body: CreateOidcPolicyBody = {
    appId: app.appId,
    issuerUrl,
    claims,
    ...access,
    ...(flags['--name'] ? { name: flags['--name'] } : {}),
  };

  await resolveTeamName(client);

  // Like the dashboard, always send the scope: `*` is every project, current
  // and future, which is also what Turborepo CLI policies get.
  body.resources = { projectIds: ['*'] };
  if (projects.length > 0) {
    progress(client, json, 'Resolving projects…');
    const projectIds = await resolveProjectIds(client, json, projects);
    if (isExit(projectIds)) return projectIds.exitCode;
    body.resources = { projectIds };
  }

  progress(client, json, 'Creating OIDC policy…');
  let policy;
  try {
    policy = await createOidcPolicy(client, body);
  } catch (err) {
    if (isAPIError(err) && err.status >= 500) {
      // The policy may have been created before the response was lost.
      return fail(client, json, {
        reason: AGENT_REASON.UNKNOWN_OUTCOME,
        message: `Can't confirm whether the ${app.name} OIDC policy was created.`,
        next: [step(client, ['list'], 'Check whether it exists')],
      });
    }
    return handleApiError(client, json, err, {
      action: `create the ${app.name} OIDC policy`,
    });
  }
  output.stopSpinner();

  const inspect = step(
    client,
    ['inspect', policy.policyId],
    'Inspect the OIDC policy'
  );
  if (json) {
    return printJson(client, {
      oidcPolicy: policy,
      outcome: 'created',
      next: [inspect],
    });
  }
  output.success(`Created OIDC policy ${policy.policyId}`);
  output.print(`${formatPolicyReceipt(client, policy)}\n`);
  printStdoutIdentifier(client, policy.policyId);
  return 0;
}
