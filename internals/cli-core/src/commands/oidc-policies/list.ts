import type Client from '../../util/client';
import output from '../../output-manager';
import { listOidcPolicies } from '../../util/oidc-policies/api';
import { listSubcommand } from './command';
import { formatPolicyTable } from './format';
import { isExit, readApp } from './input';
import {
  handleApiError,
  parseSubcommand,
  printJson,
  progress,
  resolveTeamName,
  step,
  usageError,
} from './shared';

export default async function list(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, listSubcommand.options, 'list');
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel oidc-policies list takes no arguments.',
      'list'
    );
  }
  const app = readApp(client, json, flags['--app'], 'list');
  if (isExit(app)) return app.exitCode;

  const contextName = await resolveTeamName(client);
  progress(client, json, `Fetching OIDC policies under ${contextName}…`);
  let policies;
  try {
    policies = await listOidcPolicies(client, { appId: app?.appId });
  } catch (err) {
    return handleApiError(client, json, err, {
      action: 'list OIDC policies',
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, {
      oidcPolicies: policies,
      pagination: { next: null },
    });
  }

  if (policies.length === 0) {
    output.log(`No OIDC policies under ${contextName}.`);
    const create = step(client, ['create', '--help'], 'Create one');
    output.print(`\n  ${create.when}:\n    ${create.command}\n`);
    return 0;
  }
  client.stdout.write(`${formatPolicyTable(client, policies)}\n`);
  return 0;
}
