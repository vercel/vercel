import { remoteText } from '../output/remote-text';
import type Client from '../client';
import output from '../../output-manager';
import type { PluginSetupResult } from './auto-install-agentic';

import type {
  PluginVercelCLISdk,
  PluginVercelCLIInstallResult,
} from 'plugins/vercel-cli';

type PluginInstaller = PluginVercelCLISdk;

export const NATIVE_PLUGIN_AGENTS = ['claude-code', 'codex', 'opencode'];

// Only aliases belong to Vercel; supported client IDs and names come from plugins.
const AGENT_ALIASES: Record<string, string> = {
  'github-copilot-cli': 'copilot',
  'grok-build': 'grok',
  'kimi-code-cli': 'kimi',
};

export interface PluginTarget {
  agent: string;
  client: string;
  name: string;
}

export async function loadPluginInstaller(
  client: Client
): Promise<PluginInstaller> {
  const { createPluginVercelCLISdk } = await import('plugins/vercel-cli');
  return createPluginVercelCLISdk({
    cwd: client.cwd,
    env: process.env,
  });
}

export function getPluginTargets(installer: PluginInstaller): PluginTarget[] {
  return (
    installer
      .listSupportedClients()
      // Enable Cursor with plugins 2.0; 1.x writes to Claude's plugin registry.
      .filter(
        target =>
          target.id !== 'cursor' && !NATIVE_PLUGIN_AGENTS.includes(target.id)
      )
      .map(target => ({
        agent: AGENT_ALIASES[target.id] ?? target.id,
        client: target.id,
        name: target.name,
      }))
  );
}

export interface PluginClientSetupResult extends PluginSetupResult {
  agent: string;
  name: string;
  /** Proposed changes, including after partial failure. */
  changes?: PluginClientChange[];
  warnings?: string[];
  configuresLocalMcpServers?: boolean;
  error?: { message: string; details: string[] };
}

interface PluginClientChange {
  kind: 'skill' | 'mcp-server' | 'package';
  name: string;
  action: 'add' | 'update' | 'remove' | 'manage' | 'release' | 'configure';
  paths: string[];
}

interface SetupOptions {
  yes: boolean;
  dryRun: boolean;
  canPrompt: boolean;
  machine: boolean;
  agents?: string[];
}

export async function setupPluginClients(
  client: Client,
  opts: SetupOptions,
  installer: PluginInstaller,
  targets: PluginTarget[]
): Promise<PluginClientSetupResult[]> {
  const selected = targets.filter(
    target => !opts.agents || opts.agents.includes(target.agent)
  );
  if (!selected.length) return [];
  if (!opts.agents) {
    if (opts.machine) output.debug('Detecting coding agents...');
    else output.print('  Detecting coding agents...\n');
  }
  let failure: string | undefined;
  let detected: readonly { id: string }[];
  try {
    detected = await installer.listInstallableClients();
  } catch (error) {
    const message = sdkFailure(error);
    return [
      {
        agent: 'plugin-sdk',
        name: 'Additional coding agents',
        status: 'failed',
        message: `Failed to detect coding agents: ${message}`,
        error: { message, details: [] },
      },
    ];
  }
  const chosen = selected.filter(target =>
    detected.some(item => item.id === target.client)
  );
  const reported = opts.agents ? selected : chosen;
  if (!reported.length) return [];
  let status: PluginSetupResult['status'] | undefined;
  if (chosen.length > 0 && failure === undefined && !opts.dryRun && !opts.yes) {
    if (!opts.canPrompt) status = 'confirmation_required';
    else {
      if (!opts.machine)
        output.print(
          '  Configure the Vercel plugin in user scope. Local MCP servers may run commands with your user permissions.\n'
        );
      if (
        !(await client.input.confirm(
          `Configure the Vercel plugin for ${chosen.map(target => remoteText(target.name)).join(', ')}?`,
          false
        ))
      )
        status = 'declined';
    }
  }
  let result: PluginVercelCLIInstallResult | undefined;
  if (chosen.length > 0 && !status && failure === undefined) {
    const phase = `Configuring Vercel plugin for ${chosen.map(target => remoteText(target.name)).join(', ')}...`;
    if (opts.machine) output.debug(phase);
    else output.print(`  ${phase}\n`);
    try {
      result = await installer.install({
        clients: chosen.map(target => target.client),
        dryRun: opts.dryRun,
      });
    } catch (error) {
      failure = sdkFailure(error);
    }
  }
  const printedWarnings = new Set<string>();
  return reported.map(target => {
    if (!chosen.includes(target)) {
      const name = remoteText(target.name);
      return {
        agent: target.agent,
        name,
        status: 'not_detected' as const,
        message: `${name} was not detected. Skipping Vercel plugin setup.`,
      };
    }
    const receipt = result?.clients.find(
      item => item.clientId === target.client
    );
    const targetStatus =
      status ??
      (receipt?.status === 'succeeded'
        ? 'installed'
        : receipt?.status === 'unchanged'
          ? 'up_to_date'
          : receipt?.status === 'planned'
            ? 'dry_run'
            : 'failed');
    const name = remoteText(target.name);
    const message =
      targetStatus === 'confirmation_required'
        ? `Re-run with --yes to configure the Vercel plugin for ${name}.`
        : targetStatus === 'failed'
          ? `Failed to configure the Vercel plugin for ${name}.`
          : targetStatus === 'declined'
            ? `Skipped the Vercel plugin for ${name}.`
            : targetStatus === 'dry_run'
              ? `Setup would configure the Vercel plugin for ${name}.`
              : `Vercel plugin for ${name} is installed.`;
    const changes: PluginClientChange[] | undefined = receipt?.changes.map(
      change => ({
        kind: change.kind,
        name: remoteText(change.name),
        action: change.action,
        paths: change.paths.map(remoteText),
      })
    );
    const warnings = [
      ...(result?.warnings ?? []),
      ...(receipt?.warnings ?? []),
    ].map(remoteText);
    const error = receipt?.error
      ? {
          message: remoteText(receipt.error.message),
          details: receipt.error.details.map(remoteText),
        }
      : failure !== undefined
        ? { message: failure, details: [] }
        : undefined;
    if (!opts.machine) {
      for (const change of changes ?? [])
        output.debug(`${renderChange(change)}: ${change.paths.join(', ')}`);
      for (const warning of warnings) {
        if (!printedWarnings.has(warning)) output.warning(warning);
        printedWarnings.add(warning);
      }
      if (error)
        output.print(`  ${[error.message, ...error.details].join('\n  ')}\n`);
    }
    return {
      agent: target.agent,
      name,
      status: targetStatus,
      message,
      ...(targetStatus === 'dry_run' ? { action: 'install' as const } : {}),
      ...((receipt || failure !== undefined) && {
        changes,
        warnings,
        ...(receipt && {
          configuresLocalMcpServers: receipt.configuresLocalMcpServers,
        }),
        ...(error && { error }),
      }),
    };
  });
}

function sdkFailure(error: unknown): string {
  return error instanceof Error
    ? remoteText(error.message) || 'The plugin SDK failed.'
    : 'The plugin SDK failed.';
}

function renderChange(change: PluginClientChange): string {
  const verbs: Record<PluginClientChange['action'], string> = {
    add: 'Add',
    update: 'Update',
    remove: 'Remove',
    manage: 'Take ownership of',
    release: 'Release ownership of',
    configure: 'Configure',
  };
  const kinds: Record<PluginClientChange['kind'], string> = {
    skill: 'skill',
    'mcp-server': 'MCP server',
    package: 'plugin package',
  };
  return `${verbs[change.action]} ${kinds[change.kind]} ${change.name}`;
}
