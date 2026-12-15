import type Client from '../../util/client';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import {
  deleteOidcPolicy,
  findAppById,
  getOidcPolicy,
} from '../../util/oidc-policies/api';
import { deleteSubcommand } from './command';
import {
  handleApiError,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  readPolicyId,
  resolveTeamName,
  step,
} from './shared';

export default async function deleteCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(
    client,
    argv,
    deleteSubcommand.options,
    'delete'
  );
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const id = readPolicyId(client, json, args, 'delete');
  if (typeof id === 'number') return id;

  const team = await resolveTeamName(client);

  progress(client, json, 'Fetching OIDC policy…');
  let policy;
  try {
    policy = await getOidcPolicy(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `delete OIDC policy ${id}`,
      policyId: id,
    });
  }
  output.stopSpinner();

  const appName = findAppById(policy.appId)?.name ?? 'its app';
  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'OIDC policy',
      label: 'OIDC Policy',
      identifier: 'ID',
      target: policy.policyId,
      team,
      effects: [
        `Deletes OIDC policy ${policy.policyId}.`,
        `Workloads that match it can no longer exchange their OIDC tokens for ${appName} access tokens.`,
        'This cannot be undone.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  progress(client, json, 'Deleting OIDC policy…');
  try {
    await deleteOidcPolicy(client, policy.policyId);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `delete OIDC policy ${policy.policyId}`,
      policyId: policy.policyId,
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, {
      oidcPolicy: { policyId: policy.policyId, name: policy.name },
      outcome: 'deleted',
      next: [step(client, ['list'], 'List the remaining OIDC policies')],
    });
  }
  output.success(`Deleted OIDC policy ${policy.policyId}`);
  printStdoutIdentifier(client, policy.policyId);
  return 0;
}
