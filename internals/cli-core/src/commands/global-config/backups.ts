import { URLSearchParams } from 'url';
import chalk, { gray } from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import getCommandFlags from '../../util/get-command-flags';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';
import type { ApprovalFlags } from '../../util/approval/types';
import { isAPIError } from '../../util/errors-ts';
import { printNextSteps } from '../../util/output/next-steps';
import { remoteText } from '../../util/output/remote-text';
import {
  type DeprecatedOptionWarning,
  withWarnings,
} from '../../util/renamed-option';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { printNextPageCommand } from '../../util/pagination';
import table from '../../util/output/table';
import output from '../../output-manager';
import { GlobalConfigBackupsTelemetryClient } from '../../util/telemetry/commands/global-config/backups';
import { backupsSubcommand } from './command';
import {
  argvNamingGlobalConfigId,
  findGlobalConfig,
  type GlobalConfigListEntry,
  globalConfigApprovalTarget,
  previewTeamName,
  resolveGlobalConfigId,
} from './resolve-global-config-id';

interface BackupRow {
  id: string;
  lastModified: number;
  metadata?: {
    itemsCount?: number;
    itemsBytes?: number;
  };
}

interface BackupListResponse {
  backups: BackupRow[];
  pagination?: {
    hasNext: boolean;
    next?: string;
  };
}

interface BackupResponse {
  id?: string;
  lastModified?: number;
  backup?: {
    digest?: string;
    items?: Record<string, unknown>;
  };
  metadata?: {
    itemsCount?: number;
  };
}

/** A store as `GET /v1/global-config` lists it. */
interface StoreEntry extends GlobalConfigListEntry {
  digest?: string;
  itemCount?: number;
}

interface RestoreBackupResponse {
  status: 'ok';
  restoredFrom: string;
  previousDigest: string;
  digest: string;
}

export default async function backupsCmd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new GlobalConfigBackupsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(backupsSubcommand.options)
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
  const backupVersion = flags['--backup-version'];
  const restoreVersion = flags['--restore'];
  const limit = flags['--limit'];
  const next = flags['--next'];

  telemetry.trackCliArgumentIdOrSlug(idOrSlug);
  telemetry.trackCliOptionBackupVersion(backupVersion);
  telemetry.trackCliOptionRestore(restoreVersion);
  telemetry.trackCliOptionLimit(limit);
  telemetry.trackCliOptionNext(next);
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
            'Global Config id or slug is required. Usage: `vercel global-config backups <id-or-slug>`',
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
    const usage = getCommandName('global-config backups <id-or-slug>');
    output.error(`Missing id or slug. Usage: ${chalk.cyan(usage)}`);
    return 2;
  }

  if (backupVersion && restoreVersion) {
    output.error('Use either `--backup-version` or `--restore`, not both.');
    return 2;
  }

  if (
    limit !== undefined &&
    (!Number.isFinite(limit) || limit < 0 || limit > 50)
  ) {
    output.error('The `--limit` value must be between 0 and 50.');
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  if (restoreVersion) {
    return restoreBackup(client, idOrSlug, restoreVersion, flags, asJson);
  }

  let id: string | null;
  try {
    id = await resolveGlobalConfigId(client, idOrSlug);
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

  const base = `/v1/global-config/${encodeURIComponent(id)}/backups`;

  try {
    if (backupVersion) {
      const backup = await client.fetch(
        `${base}/${encodeURIComponent(backupVersion)}`
      );
      if (asJson) {
        client.stdout.write(`${JSON.stringify(backup, null, 2)}\n`);
        return 0;
      }
      output.log(JSON.stringify(backup, null, 2));
      return 0;
    }

    const query = new URLSearchParams();
    if (limit !== undefined) {
      query.set('limit', String(limit));
    }
    if (next) {
      query.set('next', next);
    }
    query.set('metadata', 'true');

    const queryString = query.toString();
    const suffix = queryString ? `?${queryString}` : '';
    const response = await client.fetch<BackupListResponse>(`${base}${suffix}`);

    if (asJson) {
      client.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
      return 0;
    }

    if (!response.backups.length) {
      output.log('No backups.');
      return 0;
    }

    const tableRows = [
      ['id', 'last modified', 'items', 'bytes'].map(h => gray(h)),
      ...response.backups.map(backup => [
        backup.id,
        formatDate(backup.lastModified),
        formatNumber(backup.metadata?.itemsCount),
        formatNumber(backup.metadata?.itemsBytes),
      ]),
    ];
    client.stderr.write(`${table(tableRows, { hsep: 2 })}\n`);

    if (response.pagination?.hasNext && response.pagination.next) {
      const commandFlags = getCommandFlags(flags, [
        '--format',
        '--next',
        '--restore',
        '--yes',
      ]);
      output.print('\n');
      printNextPageCommand(
        getCommandNamePlain(
          `global-config backups ${idOrSlug}${commandFlags} --next ${response.pagination.next}`
        )
      );
    }
    return 0;
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }
}

function formatDate(value: number | string | undefined): string {
  if (value === undefined) {
    return '';
  }

  const timestamp = typeof value === 'number' ? value : Date.parse(value);
  if (Number.isFinite(timestamp)) {
    return new Date(timestamp).toISOString();
  }

  return String(value);
}

function formatNumber(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

/**
 * Restores a store from one of its backups, once it's approved. Agents get
 * the store and the backup read first, so the preview names both, a missing
 * one fails before the approval, and the approval is bound to both. People
 * and scripts keep today's flow: the store is found, then they're asked.
 */
async function restoreBackup(
  client: Client,
  idOrSlug: string,
  version: string,
  flags: ApprovalFlags,
  asJson: boolean
): Promise<number> {
  const agent = client.isAgent;
  let config: StoreEntry;
  let backup: BackupResponse | undefined;
  let digest: string | undefined;
  if (agent) {
    let read: RestoreRead;
    try {
      read = await readRestore(client, idOrSlug, version);
    } catch (err: unknown) {
      exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
      printError(err);
      return 1;
    }
    if (read.missing) {
      return notFound(client, read.missing);
    }
    if (read.unverifiable) {
      return cantVerify(client, read.unverifiable);
    }
    ({ config, backup, digest } = read);
  } else {
    let found: StoreEntry | null;
    try {
      found = (await findGlobalConfig(client, idOrSlug)) as StoreEntry | null;
    } catch (err: unknown) {
      exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
      printError(err);
      return 1;
    }
    if (!found) {
      return notFound(client, {
        message: `No Global Config matches "${remoteText(idOrSlug)}" in the current team.`,
      });
    }
    config = found;
  }
  // Restore exactly the backup that was asked for.
  const backupId = version;
  const { target, identifier } = globalConfigApprovalTarget(config);
  const name = remoteText(config.slug);
  const backupItems =
    backup &&
    (backup.metadata?.itemsCount ??
      Object.keys(backup.backup?.items ?? {}).length);
  const nextArgv = argvNamingGlobalConfigId(
    client.argv,
    backupsSubcommand,
    idOrSlug,
    config
  );

  const approval = await requireApproval(
    client,
    backupsSubcommand.consequence,
    {
      kind: 'change',
      action: `restore backup ${remoteText(backupId)}`,
      noun: 'Global Config',
      identifier,
      target,
      team: () => previewTeamName(client),
      effects: [
        `Replaces the items of Global Config ${name}${
          config.itemCount === undefined
            ? ''
            : ` (${plural('item', config.itemCount, true)} now)`
        } with the ${
          backupItems === undefined
            ? 'items'
            : plural('item', backupItems, true)
        } in backup ${remoteText(backupId)}${
          backup?.lastModified === undefined
            ? ''
            : `, saved ${formatDate(backup.lastModified)}`
        }.`,
        'Items not in the backup are deleted, and the change is live immediately.',
        "The current items stay in the store's latest backup.",
      ],
      // An agent's approval covers this store, its items now, and this
      // backup, so a change to the store after the preview makes it stale.
      ...(digest !== undefined && { digest }),
    },
    flags,
    {
      // What people and scripts got before: an `error` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'error',
        declineExitCode: 0,
        pipedAnswer: true,
      },
      // A store typed as other than one plain word is named by its ID.
      ...(nextArgv && { argv: nextArgv }),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // An agent that asked for a prompt may leave it open while someone changes
  // the store, so what was approved is read again before anything is restored.
  if (agent && approval.prompted) {
    let current: RestoreRead;
    try {
      current = await readRestore(client, config.id, version);
    } catch (err: unknown) {
      return restoreFailed(client, err, approval.warnings);
    }
    if (current.missing || current.unverifiable || current.digest !== digest) {
      return storeChanged(client, config, backupId);
    }
  }

  let restored: RestoreBackupResponse;
  try {
    restored = await client.fetch<RestoreBackupResponse>(
      `/v1/global-config/${encodeURIComponent(config.id)}/backups/${encodeURIComponent(backupId)}/restore`,
      { method: 'POST' }
    );
  } catch (err: unknown) {
    return restoreFailed(client, err, approval.warnings);
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(withWarnings(restored, approval.warnings), null, 2)}\n`
    );
    return 0;
  }
  output.success(
    `Restored Global Config ${chalk.bold(config.id)} from backup ${chalk.bold(
      backupId
    )}.`
  );
  output.print(`${gray(`digest: ${restored.digest}`)}\n`);
  return 0;
}

type RestoreRead =
  | {
      missing?: undefined;
      unverifiable?: undefined;
      config: StoreEntry;
      backup: BackupResponse;
      digest: string;
    }
  | {
      missing: { message: string; configId?: string };
      unverifiable?: undefined;
    }
  | { missing?: undefined; unverifiable: { message: string } };

/**
 * The store and backup a restore acts on, and the digest that covers them,
 * or what couldn't be found. The store is found by its exact ID before its
 * slug.
 */
async function readRestore(
  client: Client,
  idOrSlug: string,
  version: string
): Promise<RestoreRead> {
  const config = (await findGlobalConfig(
    client,
    idOrSlug
  )) as StoreEntry | null;
  if (!config) {
    return {
      missing: {
        message: `No Global Config matches "${remoteText(idOrSlug)}" in the current team.`,
      },
    };
  }
  let backup: BackupResponse;
  try {
    backup = await client.fetch<BackupResponse>(
      `/v1/global-config/${encodeURIComponent(config.id)}/backups/${encodeURIComponent(version)}`
    );
  } catch (err: unknown) {
    if (isAPIError(err) && err.status === 404) {
      return {
        missing: {
          message: `No backup "${remoteText(version)}" for Global Config ${remoteText(config.slug)}.`,
          configId: config.id,
        },
      };
    }
    throw err;
  }
  const name = remoteText(config.slug);
  const shown = remoteText(version);
  if (backup.id !== undefined && backup.id !== version) {
    return {
      unverifiable: {
        message: `Can't restore Global Config ${name} from backup ${shown}. Global Config returned a different backup. Nothing was restored.`,
      },
    };
  }
  // Without both digests a change to the store or the backup can't be told
  // apart, so nothing is restored rather than restoring something unchecked.
  if (!config.digest || !backup.backup?.digest) {
    return {
      unverifiable: {
        message: `Can't restore Global Config ${name} from backup ${shown}. Global Config didn't report the digest needed to check it. Nothing was restored.`,
      },
    };
  }
  return {
    config,
    backup,
    digest: effectsDigest({
      id: config.id,
      storeDigest: config.digest,
      backup: version,
      backupDigest: backup.backup.digest,
    }),
  };
}

function cantVerify(client: Client, { message }: { message: string }): number {
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.API_ERROR,
        message,
      },
      1
    );
  }
  output.error(message);
  return 1;
}

function notFound(
  client: Client,
  { message, configId }: { message: string; configId?: string }
): number {
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.NOT_FOUND,
        message,
        next: [
          {
            // A missing backup lists the store's backups; a missing store
            // lists the stores.
            command: buildCommandWithGlobalFlags(
              client.argv,
              configId
                ? `global-config backups ${configId}`
                : 'global-config list',
              undefined,
              { excludeFlags: ['--yes'] }
            ),
          },
        ],
      },
      1
    );
  }
  output.error(message);
  return 1;
}

function storeChanged(
  client: Client,
  config: StoreEntry,
  backupId: string
): number {
  const message = `Can't restore Global Config ${remoteText(config.slug)} from backup ${remoteText(backupId)}. The Global Config changed while you decided. Nothing was restored.`;
  const command = buildCommandWithGlobalFlags(
    client.argv,
    `global-config backups ${config.id} --restore ${backupId}`,
    undefined,
    { excludeFlags: ['--yes'] }
  );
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

/**
 * A request after the approval failed. A JSON error keeps its usual reason
 * (`forbidden`, `login_required`, `not_found`) and the `--yes` deprecation,
 * which isn't printed on stderr then.
 */
function restoreFailed(
  client: Client,
  err: unknown,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>
): number {
  exitWithNonInteractiveError(client, err, 1, {
    variant: 'global-config',
    warnings,
  });
  printError(err);
  return 1;
}
