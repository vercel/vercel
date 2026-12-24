import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { validateJsonOutput } from '../../util/output-format';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { selectConnexTeam } from '../../util/connex/select-team';
import { connectorApprovalArgv } from '../../util/connex/approval-argv';
import { effectsDigest, requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import { revokeTokensSubcommand } from './command';
import type { ConnexClientIdentity } from './types';

interface RevokeTokensResult {
  tokensFound: number;
  deleted: number;
  providerRevoked: number;
  providerSkipped: number;
  providerFailed: number;
}

export async function revokeTokens(
  client: Client,
  args: string[],
  flags: {
    '--my-tokens'?: boolean;
    '--all-tokens'?: boolean;
    '--yes'?: boolean;
    '--confirm-name'?: string;
    '--effects-digest'?: string;
    '--format'?: string;
    '--json'?: boolean;
  }
): Promise<number> {
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  // What people and scripts got before this command took an approval: `--json`
  // without `--yes` stops here, before any request. Agents and a run that
  // passes the new `--confirm-name` go on to the approval below.
  if (
    asJson &&
    !flags['--yes'] &&
    flags['--confirm-name'] === undefined &&
    !client.isAgent
  ) {
    output.error('--json requires --yes to skip confirmation prompts');
    return 2;
  }

  const clientIdOrUid = args[0];
  if (!clientIdOrUid) {
    output.error(
      'Missing connector ID or UID. Usage: vercel connect revoke-tokens <connector>'
    );
    return 2;
  }

  const myTokens = !!flags['--my-tokens'];
  const allTokens = !!flags['--all-tokens'];

  if (myTokens && allTokens) {
    output.error('--my-tokens and --all-tokens are mutually exclusive.');
    return 2;
  }

  if (flags['--yes'] && !myTokens && !allTokens) {
    output.error(
      '--yes requires a scope option. Use --yes --my-tokens or --yes --all-tokens.'
    );
    return 1;
  }

  // These commands only talk to the API, and a run that stops for approval
  // reaches here too, so finding a repository link in an untrusted checkout
  // must not start a `git` process from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;
  await selectConnexTeam(client, 'Select the team for this connector');

  output.spinner('Retrieving connector…');
  let target: ConnexClientIdentity;
  try {
    target = await client.fetch<ConnexClientIdentity>(
      `/v1/connect/connectors/${encodeURIComponent(clientIdOrUid)}`
    );
  } catch (err: unknown) {
    output.stopSpinner();
    const status = (err as { status?: number }).status;
    if (status === 404) {
      output.error(`No connector found for ${chalk.bold(clientIdOrUid)}.`);
      return 1;
    }
    output.error(
      `Failed to look up ${chalk.bold(clientIdOrUid)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  const displayName = sanitizeForTerminal(
    target.name || target.uid || target.id
  );
  const supportsRevocation = target.supportsRevocation !== false;

  // Resolve subjectScope: flag → interactive TTY → error
  let subjectScope: 'mine' | 'all';
  if (myTokens) {
    subjectScope = 'mine';
  } else if (allTokens) {
    subjectScope = 'all';
  } else if (!asJson && client.stdin.isTTY) {
    const choice = await client.input.select({
      message: 'Which tokens do you want to revoke?',
      choices: [
        {
          name: `My tokens — revoke only your own tokens for ${displayName}`,
          value: 'mine',
        },
        {
          name: 'All tokens — revoke every token for all users and installations',
          value: 'all',
        },
      ],
    });
    subjectScope = choice as 'mine' | 'all';
  } else {
    output.error(
      'Scope required. Use --my-tokens to revoke your tokens or --all-tokens to revoke all tokens.'
    );
    return 1;
  }

  // `--json` never prompts: without an approval it stops, as it did before.
  if (asJson) {
    client.nonInteractive = true;
  }
  const connectorName = remoteText(target.name || target.uid || target.id);
  const approval = await requireApproval(
    client,
    revokeTokensSubcommand.consequence,
    {
      kind: 'revoke',
      // Whose tokens is in the effects, so the noun reads in every message.
      noun: 'tokens for connector',
      label: 'Connector',
      identifier: 'ID',
      target: target.id,
      // Revoking every token acts on everyone's, so an agent's continuation
      // must carry this. The CLI can't list the tokens, so it covers what the
      // preview states: the connector, the scope, and provider revocation.
      ...(subjectScope === 'all' && {
        digest: effectsDigest({
          connectorId: target.id,
          scope: subjectScope,
          supportsRevocation,
        }),
      }),
      effects: [
        subjectScope === 'mine'
          ? `Revokes the tokens issued from ${connectorName} for your account. You'll need to re-authorize to use it again.`
          : `Revokes every token issued from ${connectorName}, for all users and installations. Anyone using it will need to re-authorize.`,
        ...(supportsRevocation
          ? []
          : [
              `${connectorName} doesn't support revoking tokens at the provider, so they may stay valid there until they expire.`,
            ]),
        'This cannot be undone.',
      ],
    },
    flags,
    {
      // What people and scripts got before: an error and no JSON without a
      // terminal (exit 1; `--json` without approval already stopped above
      // with exit 2), and exit 0 when they answer no.
      legacy: {
        stopExitCode: 1,
        stopStatus: false,
        declineExitCode: 0,
      },
      argv: connectorApprovalArgv(
        client.argv,
        revokeTokensSubcommand,
        clientIdOrUid,
        target.id
      ),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const body: Record<string, unknown> =
    subjectScope === 'mine'
      ? { subject: { type: 'user', id: client.authConfig.userId } }
      : {};

  output.spinner('Revoking tokens…');
  let result: RevokeTokensResult;
  try {
    result = await client.fetch<RevokeTokensResult>(
      `/v1/connect/connectors/${encodeURIComponent(target.id)}/tokens`,
      {
        method: 'DELETE',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: unknown) {
    output.stopSpinner();
    const status = (err as { status?: number }).status;
    if (status === 403) {
      output.error(
        `You don't have permission to revoke tokens for ${chalk.bold(displayName)}.`
      );
      return 1;
    }
    output.error(
      `Failed to revoke tokens for ${chalk.bold(displayName)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            id: target.id,
            uid: target.uid,
            scope: subjectScope,
            supportsRevocation,
            tokensFound: result.tokensFound,
            deleted: result.deleted,
            providerRevoked: result.providerRevoked,
            providerSkipped: result.providerSkipped,
            providerFailed: result.providerFailed,
          },
          approval.warnings
        ),
        null,
        2
      )}\n`
    );
    return 0;
  }

  const plural = result.deleted === 1 ? 'token' : 'tokens';
  if (subjectScope === 'mine') {
    output.success(
      `Revoked your ${plural} from ${chalk.bold(displayName)} (${result.deleted} ${plural} deleted).`
    );
  } else {
    output.success(
      `Revoked all ${plural} from ${chalk.bold(displayName)} (${result.deleted} ${plural} deleted).`
    );
  }

  if (!supportsRevocation) {
    output.warn(
      `${chalk.bold(displayName)} does not support provider-side token revocation. Tokens were removed from Vercel Connect but may remain valid at the provider until they expire.`
    );
  } else if (result.providerFailed > 0) {
    output.warn(
      `${result.providerFailed} token(s) could not be revoked from the provider. They have been removed from Vercel Connect.`
    );
  }

  return 0;
}
