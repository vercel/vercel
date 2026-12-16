import { createHash } from 'node:crypto';
import chalk, { gray } from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputAgentError,
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
} from '../../util/agent-output';
import {
  buildApprovalCommand,
  effectsDigest,
  requireApproval,
  trackApprovalOutcome,
} from '../../util/approval';
import { getCommandName } from '../../util/pkg-name';
import { remoteText } from '../../util/output/remote-text';
import table from '../../util/output/table';
import { withWarnings } from '../../util/renamed-option';
import output from '../../output-manager';
import { GlobalConfigTokensTelemetryClient } from '../../util/telemetry/commands/global-config/tokens';
import { tokensSubcommand } from './command';
import {
  argvNamingGlobalConfigId,
  findGlobalConfig,
  globalConfigApprovalTarget,
  resolveGlobalConfigId,
  previewTeamName,
} from './resolve-global-config-id';
import { trackCreatedId } from '../../util/telemetry/created-id';

interface TokenRow {
  id?: string;
  label?: string;
  partialToken?: string;
  createdAt?: number;
}

export default async function tokensCmd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new GlobalConfigTokensTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(tokensSubcommand.options)
    );
  } catch (error) {
    if (client.nonInteractive) {
      exitWithNonInteractiveError(client, error, 2, {
        variant: 'global-config',
      });
    }
    printError(error);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const [idOrSlug] = args;
  const addLabel = flags['--add'];
  const removeValues = flags['--remove'];
  const removeCount = removeValues?.length ?? 0;

  telemetry.trackCliArgumentIdOrSlug(idOrSlug);
  telemetry.trackCliOptionAdd(addLabel);
  telemetry.trackCliOptionRemove(removeValues);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(flags['--effects-digest']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFormat(flags['--format']);

  if (!idOrSlug) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message:
            'Global Config id or slug is required. Usage: `vercel global-config tokens <id-or-slug>`',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'global-config list'
              ),
            },
          ],
        },
        2
      );
    }
    output.error(
      `Missing id or slug. Usage: ${chalk.cyan(getCommandName('global-config tokens <id-or-slug>'))}`
    );
    return 2;
  }

  if (addLabel && removeCount > 0) {
    output.error('Use either `--add` or `--remove`, not both.');
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  // `--remove` finds the store by its exact id first, so the approval names
  // the store the tokens are revoked on.
  let id: string | null;
  let approvalTarget: ReturnType<typeof globalConfigApprovalTarget> | undefined;
  let storeArgv: string[] | undefined;
  try {
    if (removeCount > 0) {
      const config = await findGlobalConfig(client, idOrSlug);
      id = config?.id ?? null;
      approvalTarget = config ? globalConfigApprovalTarget(config) : undefined;
      storeArgv = config
        ? argvNamingGlobalConfigId(
            client.argv,
            tokensSubcommand,
            idOrSlug,
            config
          )
        : undefined;
    } else {
      id = await resolveGlobalConfigId(client, idOrSlug);
    }
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }

  if (!id) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_found',
          message: `No Global Config matches "${idOrSlug}" in the current team.`,
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'global-config list'
              ),
            },
          ],
        },
        1
      );
    }
    output.error(`No Global Config matches "${idOrSlug}" in the current team.`);
    return 1;
  }

  const base = `/v1/global-config/${encodeURIComponent(id)}`;

  try {
    if (addLabel) {
      const created = await client.fetch<{ token: string; id: string }>(
        `${base}/token`,
        {
          method: 'POST',
          body: { label: addLabel },
        }
      );
      trackCreatedId(client, 'global-config-token', created.id);
      if (asJson) {
        client.stdout.write(`${JSON.stringify(created, null, 2)}\n`);
        return 0;
      }
      output.success('Token created.');
      output.print(
        `${chalk.bold('Token')} (copy now; it will not be shown again):\n${created.token}\n`
      );
      output.print(`${gray(`id: ${created.id}`)}\n`);
      return 0;
    }

    if (removeValues?.length && approvalTarget) {
      // Disambiguate ids from plaintext tokens by consulting the store's own
      // list. The DELETE endpoint accepts `tokens` and `ids` independently,
      // but both are opaque UUID-shaped strings with no reliable client-side
      // distinguishing feature, so we let the server's source of truth
      // classify each value.
      const rows = await client.fetch<TokenRow[]>(`${base}/tokens`);
      const knownIds = new Set(
        rows.map(r => r.id).filter((v): v is string => Boolean(v))
      );
      const ids: string[] = [];
      const tokens: string[] = [];
      for (const value of removeValues) {
        if (knownIds.has(value)) ids.push(value);
        else tokens.push(value);
      }

      // A value that isn't a token ID must still be one of the store's
      // tokens: the list shows each one's first characters, so a mistyped or
      // already revoked ID fails here instead of being revoked as a value.
      // With no tokens left nothing can match, so a value fails here too. The
      // check is only skipped when the list shows no token's first characters.
      const canMatchValues =
        rows.length === 0 || rows.some(row => tokenPrefix(row));
      const valueRows = tokens.map(token =>
        rows.filter(row => {
          const prefix = tokenPrefix(row);
          return prefix !== undefined && token.startsWith(prefix);
        })
      );
      const unmatched = canMatchValues
        ? valueRows.filter(matches => matches.length === 0).length
        : 0;
      if (unmatched > 0) {
        const message = `${
          unmatched === 1
            ? "A --remove value isn't"
            : `${unmatched} --remove values aren't`
        } a token ID or token on Global Config ${approvalTarget.target}. Nothing was revoked.`;
        if (shouldEmitNonInteractiveCommandError(client)) {
          writeAgentError(client, {
            status: 'error',
            reason: 'not_found',
            message,
            next: [
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  `global-config tokens ${approvalTarget.target}`
                ),
              },
            ],
          });
          return 1;
        }
        output.error(message);
        return 1;
      }

      // The digest of a by-value approval: a hash of each value, never the
      // value, so the approval stays tied to those tokens.
      const valueDigest = effectsDigest({
        id,
        ids: [...ids].sort(),
        tokens: tokens.map(hashToken).sort(),
      });
      // A token given by value is a secret, so the next step never repeats
      // it, and a store typed as other than one plain word is named by its ID.
      const approvalArgv =
        tokens.length > 0 || storeArgv
          ? withTokenPlaceholders(storeArgv ?? client.argv, new Set(tokens))
          : undefined;
      const tokenNote = 'Replace each <TOKEN> with the token you passed.';

      // A token is a secret, so a run that names one as the approval is
      // refused without repeating it, with the command to run instead.
      const confirmNames = [flags['--confirm-name'] ?? []].flat();
      if (confirmNames.some(name => tokens.includes(name))) {
        trackApprovalOutcome(client, tokensSubcommand.consequence, 'mismatch');
        const message = `--confirm-name takes the Global Config ${approvalTarget.identifier} "${approvalTarget.target}", not a token. Nothing was revoked.`;
        const command = buildApprovalCommand(
          approvalArgv ?? client.argv,
          [
            '--confirm-name',
            approvalTarget.target,
            '--effects-digest',
            valueDigest,
          ],
          undefined,
          ['<TOKEN>']
        );
        if (shouldEmitNonInteractiveCommandError(client)) {
          writeAgentError(client, {
            status: 'error',
            reason: 'invalid_arguments',
            message,
            next: [
              {
                command,
                when: `Only after a human approves. ${tokenNote}`,
              },
            ],
          });
          return 2;
        }
        output.error(message);
        output.print(
          `\n  Once a person approves, run:\n    ${command}\n  ${tokenNote}\n`
        );
        return 2;
      }

      const labels = new Map(rows.map(r => [r.id, r.label]));
      // The approval names the tokens it revokes, so approving one token
      // can't revoke another. A token given by value is a secret that can't
      // be named, so then it names the store, and the digest (from a hash of
      // each value, never the value) ties the approval to those tokens.
      const namesTokens =
        tokens.length === 0 && ids.every(tokenId => isPlainWord(tokenId));
      const approval = await requireApproval(
        client,
        tokensSubcommand.consequence,
        {
          ...(namesTokens
            ? {
                kind: 'revoke' as const,
                noun:
                  ids.length === 1
                    ? 'token'
                    : plural('token', ids.length, true),
                identifier: 'ID',
                target: ids.length === 1 ? ids[0] : ids,
              }
            : {
                kind: 'change' as const,
                action: `revoke ${plural('token', removeValues.length, true)}`,
                noun: 'Global Config',
                identifier: approvalTarget.identifier,
                target: approvalTarget.target,
                digest: valueDigest,
              }),
          team: () => previewTeamName(client),
          effects: [
            ...ids.map(
              tokenId =>
                `Revokes token ${tokenId}${
                  labels.get(tokenId)
                    ? ` (${remoteText(labels.get(tokenId) as string)})`
                    : ''
                } on Global Config ${approvalTarget.target}.`
            ),
            ...valueRows.map(matches =>
              matches.length === 1
                ? `Revokes token ${describeRow(matches[0])} on Global Config ${approvalTarget.target}.`
                : `Revokes a token given by value on Global Config ${approvalTarget.target}.`
            ),
            'Apps that read Global Config with them stop working.',
            'This cannot be undone.',
          ],
        },
        flags,
        {
          // What people and scripts got before: an `error` with exit 1 in
          // non-interactive mode, exit 0 when they answer no, and a piped
          // answer.
          legacy: {
            stopExitCode: 1,
            stopStatus: 'error',
            declineExitCode: 0,
            pipedAnswer: true,
          },
          ...(approvalArgv && { argv: approvalArgv }),
          ...(tokens.length > 0 && {
            placeholders: ['<TOKEN>'],
            note: tokenNote,
          }),
        }
      );
      if (!approval.approved) {
        return approval.exitCode;
      }

      const body: { tokens?: string[]; ids?: string[] } = {};
      if (tokens.length) body.tokens = tokens;
      if (ids.length) body.ids = ids;

      await client.fetch(`${base}/tokens`, {
        method: 'DELETE',
        body,
      });

      if (asJson) {
        client.stdout.write(
          `${JSON.stringify(
            withWarnings(
              { status: 'ok', revoked: removeValues.length },
              approval.warnings
            ),
            null,
            2
          )}\n`
        );
        return 0;
      }
      output.success(`Revoked ${plural('token', removeValues.length, true)}.`);
      return 0;
    }

    const rows = await client.fetch<TokenRow[]>(`${base}/tokens`);
    if (asJson) {
      // Pick an explicit allowlist of fields so we never forward a plaintext
      // `token` in `--json`, even if an older API deploy still returns
      // it during FLA-2777 rollout. `--add` output is unchanged and still
      // reveals the token once on creation.
      const sanitized = rows.map(row => ({
        id: row.id,
        label: row.label,
        partialToken: row.partialToken,
        createdAt: row.createdAt,
      }));
      client.stdout.write(`${JSON.stringify(sanitized, null, 2)}\n`);
      return 0;
    }

    if (!rows.length) {
      output.log('No tokens.');
      return 0;
    }

    const tableRows = [
      ['id', 'label', 'value', 'created'].map(h => gray(h)),
      ...rows.map(t => [
        t.id ?? '',
        t.label ?? '',
        t.partialToken ?? '',
        t.createdAt != null ? new Date(t.createdAt).toISOString() : '',
      ]),
    ];
    client.stderr.write(`${table(tableRows, { hsep: 2 })}\n`);
    return 0;
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }
}

/** The characters the list shows of a token, before its mask. */
function tokenPrefix(row: TokenRow): string | undefined {
  const prefix = row.partialToken?.split('*')[0];
  return prefix ? prefix : undefined;
}

/** A token row as a preview names it: its ID, label and masked value. */
function describeRow(row: TokenRow): string {
  const details = [row.label, row.partialToken]
    .filter((v): v is string => Boolean(v))
    .map(v => remoteText(v));
  return `${row.id ?? ''}${details.length ? ` (${details.join(', ')})` : ''}`;
}

function isPlainWord(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

/** A one-way hash of a token given by value, for the approval's digest. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * `argv` with each `--remove` value in `secrets` replaced by `<TOKEN>`. Only
 * the values of `--remove` change, so no other argument can be mistaken for
 * one.
 */
function withTokenPlaceholders(argv: string[], secrets: Set<string>): string[] {
  return argv.map((arg, index) => {
    if (arg.startsWith('--remove=') && secrets.has(arg.slice(9))) {
      return '--remove=<TOKEN>';
    }
    return argv[index - 1] === '--remove' && secrets.has(arg) ? '<TOKEN>' : arg;
  });
}
