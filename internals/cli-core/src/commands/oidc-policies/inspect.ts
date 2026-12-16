import type Client from '../../util/client';
import output from '../../output-manager';
import { getOidcPolicy } from '../../util/oidc-policies/api';
import { inspectSubcommand } from './command';
import { formatPolicyDetails } from './format';
import {
  handleApiError,
  parseSubcommand,
  printJson,
  progress,
  readPolicyId,
  resolveTeamName,
} from './shared';

export default async function inspect(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(
    client,
    argv,
    inspectSubcommand.options,
    'inspect'
  );
  if (typeof parsed === 'number') return parsed;
  const { args, json } = parsed;

  const id = readPolicyId(client, json, args, 'inspect');
  if (typeof id === 'number') return id;

  await resolveTeamName(client);

  progress(client, json, 'Fetching OIDC policy…');
  let policy;
  try {
    policy = await getOidcPolicy(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `inspect OIDC policy ${id}`,
      policyId: id,
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, { oidcPolicy: policy });
  }
  client.stdout.write(`${formatPolicyDetails(client, policy)}\n`);
  return 0;
}
