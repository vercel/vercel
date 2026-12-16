import type Client from '../../client';
import { isAPIError } from '../../errors-ts';
import { outputAgentError } from '../../agent-output';
import { AGENT_STATUS, AGENT_REASON } from '../../agent-output-constants';
import { UNSUPPORTED_AGENTS } from './agents';
import {
  buildSetupPlan,
  applyPlan,
  applySessionMigrations,
  enforcePlanModes,
  type SetupPlan,
} from './apply';
import { buildAgentPrompt } from './render';
import { storeKeyInKeychain } from './keychain';
import type { KeySource } from './key-source';
import type { CodingAgent, CodingAgentsSetupResult } from './types';
import type { TopModel } from './top-models';
import type { Model } from '../models';

export async function runMachine(args: {
  client: Client;
  selected: CodingAgent[];
  tokenPass?: boolean;
  unsupported: string[];
  warnings: Array<{ agent: string; code: string; message: string }>;
  consentSkipped: Array<{ target: string; reason: string; message: string }>;
  previewPlan: SetupPlan;
  dryRun: boolean;
  backup: boolean;
  keySource: KeySource | null;
  createKey: () => Promise<string>;
  useKeychain: boolean;
  overrides?: Record<string, string>;
  shellRcOverride?: string;
  baseUrlOverride?: string;
  topModels?: TopModel[];
  home: string;
  alreadyConfigured: boolean;
  reconfigure: boolean;
  gatewayModels?: Model[];
  promptMode?: boolean;
}): Promise<CodingAgentsSetupResult> {
  const { client, selected, previewPlan, dryRun, backup, home } = args;

  const errored = previewPlan.changes.filter(c => c.status === 'error');
  const skipped: Array<{ target: string; reason: string; message?: string }> =
    errored.map(c => ({
      target: c.path,
      reason: 'unparseable_config',
      message: c.error,
    }));
  for (const id of args.unsupported) {
    skipped.push({
      target: id,
      reason: 'not_automatable',
      message: UNSUPPORTED_AGENTS[id],
    });
  }
  skipped.push(...args.consentSkipped);

  if (dryRun) {
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.OK,
          reason: 'dry_run',
          message:
            'Previewing AI Gateway coding-agent setup. No changes applied.',
          changes: previewPlan.changes.map(c => ({
            agent: c.owners.join(', '),
            file: c.path,
            action:
              c.status === 'create'
                ? 'would_create'
                : c.status === 'update'
                  ? 'would_update'
                  : c.status,
            ...(c.symlink ? { symlink: true } : {}),
          })),
          migrations: previewPlan.migrations.map(m => ({
            agent: m.agentId,
            label: m.label,
            action: 'would_copy',
            sessions: m.itemCount,
            bytes: m.totalBytes,
            sourceRoots: m.sourceRoots,
            destinationRoots: m.destinationRoots,
          })),
          skipped,
          warnings: args.warnings,
        },
        null,
        2
      )}\n`
    );
    return { exitCode: 0, outcome: 'dry_run' };
  }

  // Idempotent by default: if nothing needs writing and we weren't asked to
  // reconfigure, report the no-op without minting a fresh key.
  if (args.alreadyConfigured && !args.reconfigure) {
    if (!args.promptMode) {
      await enforcePlanModes(previewPlan);
    }
    const consentSkips = args.consentSkipped.length > 0;
    // '--reconfigure' is dead advice for a consent-skipped agent (skipped[]
    // carries the '--agent <id>' hint), so only name the agents this run
    // actually verified.
    let message =
      selected.length > 0
        ? `${consentSkips ? 'The remaining' : 'All selected'} agents are already configured for the AI Gateway. Pass --reconfigure to rotate the key.`
        : 'Every selected agent needs explicit consent (see skipped); the existing configuration already uses the AI Gateway.';
    // A provided key on a Keychain setup: refresh the stored secret in place,
    // mirroring the interactive flow (the config files never carry the key).
    if (args.useKeychain && args.keySource) {
      if (!storeKeyInKeychain(args.keySource.key)) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'keychain_error',
              message:
                'Failed to update the key in the macOS Keychain. Re-run with --no-keychain to write it to the config files instead.',
              skipped,
              warnings: args.warnings,
            },
            null,
            2
          )}\n`
        );
        return { exitCode: 1, outcome: 'failed' };
      }
      message =
        selected.length > 0
          ? `${consentSkips ? 'The remaining' : 'All selected'} agents are already configured; updated the macOS Keychain with the provided key.`
          : 'The existing configuration already uses the AI Gateway; updated the macOS Keychain with the provided key.';
    }
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.OK,
          reason: 'already_configured',
          message,
          configured: [],
          skipped,
          warnings: args.warnings,
        },
        null,
        2
      )}\n`
    );
    return { exitCode: 0, outcome: 'already_configured' };
  }

  const sessionOnly =
    !args.keySource &&
    !args.reconfigure &&
    previewPlan.changes.every(c => c.status === 'unchanged') &&
    previewPlan.migrations.length > 0;
  if (sessionOnly) {
    if (args.promptMode) {
      writeJson(client, {
        status: AGENT_STATUS.OK,
        reason: 'agent_prompt',
        message:
          'Generated a Codex Desktop session migration prompt. No changes were applied.',
        prompt: buildAgentPrompt(previewPlan, ''),
        configured: [],
        skipped,
        warnings: args.warnings,
      });
      return { exitCode: 0, outcome: 'agent_prompt' };
    }

    await enforcePlanModes(previewPlan);
    const migrated = await applySessionMigrations(previewPlan);
    writeJson(client, {
      status: migrated.errors.length > 0 ? AGENT_STATUS.ERROR : AGENT_STATUS.OK,
      reason:
        migrated.errors.length > 0
          ? 'session_migration_failed'
          : 'sessions_migrated',
      message:
        migrated.errors.length > 0
          ? 'One or more Codex Desktop session copies failed. Original sessions were left unchanged.'
          : 'Copied existing Codex Desktop sessions into the AI Gateway provider. Original sessions remain unchanged.',
      configured: [],
      migrated: migrated.results,
      skipped: [...skipped, ...migrationSkips(migrated.errors)],
      warnings: args.warnings,
    });
    return migrated.errors.length > 0
      ? { exitCode: 1, outcome: 'failed' }
      : { exitCode: 0, outcome: 'configured' };
  }

  const applicable = previewPlan.changes.filter(
    c =>
      (c.status === 'create' || c.status === 'update') && c.format !== 'shell'
  );
  if (
    applicable.length === 0 &&
    errored.length > 0 &&
    (args.promptMode || previewPlan.migrations.length === 0)
  ) {
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.ERROR,
          reason: 'unparseable_config',
          message: "Couldn't write any agent configurations.",
          skipped,
          warnings: args.warnings,
        },
        null,
        2
      )}\n`
    );
    return { exitCode: 1, outcome: 'failed' };
  }

  const migrated = args.promptMode
    ? { results: [], errors: [] }
    : await applySessionMigrations(previewPlan);
  if (migrated.errors.length > 0) {
    writeJson(client, {
      status: AGENT_STATUS.ERROR,
      reason: 'session_migration_failed',
      message:
        'No agent configuration was changed because one or more Codex Desktop session copies failed. Original sessions were left unchanged.',
      configured: [],
      migrated: migrated.results,
      skipped: [...skipped, ...migrationSkips(migrated.errors)],
      warnings: args.warnings,
    });
    return { exitCode: 1, outcome: 'failed' };
  }
  if (applicable.length === 0 && errored.length > 0) {
    writeJson(client, {
      status: AGENT_STATUS.ERROR,
      reason: 'unparseable_config',
      message:
        "Copied the eligible sessions, but couldn't write any agent configurations.",
      configured: [],
      migrated: migrated.results,
      skipped,
      warnings: args.warnings,
    });
    return { exitCode: 1, outcome: 'failed' };
  }

  let key: string;
  try {
    key = args.keySource ? args.keySource.key : await args.createKey();
  } catch (err) {
    if (isAPIError(err)) {
      outputAgentError(client, {
        status: AGENT_STATUS.ERROR,
        reason: err.status === 403 ? 'forbidden' : AGENT_REASON.API_ERROR,
        message: err.message,
        hint: `Session migrations: ${JSON.stringify(migrated.results)}`,
      });
    }
    throw err;
  }

  const useKeychain = args.useKeychain && storeKeyInKeychain(key);

  const finalPlan = await buildSetupPlan(
    selected,
    {
      apiKey: key,
      tokenPass: args.tokenPass,
      home,
      useKeychain,
      overrides: args.overrides,
      shellRcOverride: args.shellRcOverride,
      baseUrlOverride: args.baseUrlOverride,
      topModels: args.topModels,
      gatewayModels: args.gatewayModels,
    },
    previewPlan.migrations
  );

  if (args.promptMode) {
    if (!useKeychain) {
      client.stdout.write(
        `${JSON.stringify(
          {
            status: AGENT_STATUS.ERROR,
            reason: 'keychain_error',
            message:
              'The `--apply prompt` mode needs the key in the macOS Keychain, but storing it failed, so no prompt was produced.',
            skipped,
            warnings: args.warnings,
          },
          null,
          2
        )}\n`
      );
      return { exitCode: 1, outcome: 'failed' };
    }
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.OK,
          reason: 'agent_prompt',
          message:
            'Created the AI Gateway key and generated an agent prompt. No files were written.',
          prompt: buildAgentPrompt(finalPlan, key),
          configured: [],
          skipped,
          warnings: args.warnings,
          notes: finalPlan.notes.flatMap(n =>
            n.notes.map(line => `${n.displayName}: ${line}`)
          ),
        },
        null,
        2
      )}\n`
    );
    return { exitCode: 0, outcome: 'agent_prompt' };
  }

  const results = await applyPlan(finalPlan, { backup });

  client.stdout.write(
    `${JSON.stringify(
      {
        status: AGENT_STATUS.OK,
        reason: 'coding_agents_configured',
        message: `Configured ${results.length} ${
          results.length === 1 ? 'file' : 'files'
        } across ${selected.length} ${
          selected.length === 1 ? 'agent' : 'agents'
        } to use the AI Gateway.`,
        apiKeySuffix: key.slice(-4),
        // Nothing else stores a newly created key here, so this is its only copy.
        ...(!args.keySource &&
        !useKeychain &&
        finalPlan.envExports.length > 0 &&
        !finalPlan.shellRcPath &&
        !finalPlan.changes.some(change => change.next?.includes(key))
          ? { apiKey: key }
          : {}),
        configured: results.map(r => ({
          agent: r.owners.join(', '),
          file: r.path,
          action: r.action,
          backup: r.backupPath,
        })),
        migrated: migrated.results,
        skipped,
        warnings: args.warnings,
        notes: finalPlan.notes.flatMap(n =>
          n.notes.map(line => `${n.displayName}: ${line}`)
        ),
      },
      null,
      2
    )}\n`
  );
  return { exitCode: 0, outcome: 'configured' };
}

function migrationSkips(
  errors: Array<{ agentId: string; message: string }>
): Array<{ target: string; reason: string; message: string }> {
  return errors.map(error => ({
    target: error.agentId,
    reason: 'session_migration_failed',
    message: error.message,
  }));
}

function writeJson(client: Client, value: unknown): void {
  client.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
