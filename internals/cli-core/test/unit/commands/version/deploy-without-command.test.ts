import { mkdir, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import version from '../../../../src/commands/version';
import { getConfigFilePath } from '../../../../src/util/config/files';
import { client } from '../../../mocks/client';

function savedAnswer() {
  return readGlobalConfigFile(getConfigFilePath()).deployWithoutCommand;
}

// Like startup: the saved file, loaded into the client.
function seed(config: Record<string, unknown>) {
  writeGlobalConfigFile(getConfigFilePath(), {
    telemetry: { enabled: false },
    ...config,
  });
  client.updateConfig(readGlobalConfigFile(getConfigFilePath()));
}

describe('version deploy-without-command', () => {
  beforeEach(() => {
    seed({});
  });

  afterEach(() => {
    client.reset();
  });

  describe('status', () => {
    it.each([
      [undefined, "asks once before it deploys a directory that isn't linked."],
      [true, 'deploys without asking.'],
      [false, 'shows help instead of deploying.'],
    ])('describes a saved %s on stdout', async (saved, sentence) => {
      seed(saved === undefined ? {} : { deployWithoutCommand: saved });
      client.setArgv('version', 'deploy-without-command', 'status');

      expect(await version(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        `\`vercel\` with no command ${sentence}\n`
      );
    });

    it('is the default', async () => {
      seed({ deployWithoutCommand: false });
      client.setArgv('version', 'deploy-without-command');

      expect(await version(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('shows help');
    });

    it.each([
      [undefined, null],
      [true, true],
      [false, false],
    ])('returns a saved %s as JSON', async (saved, value) => {
      seed(saved === undefined ? {} : { deployWithoutCommand: saved });
      client.setArgv('version', 'deploy-without-command', 'status', '--json');

      expect(await version(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        deployWithoutCommand: value,
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });
  });

  it.each([
    ['enable', true, 'deploys without asking.'],
    ['disable', false, 'shows help instead of deploying.'],
  ] as const)('%s saves the answer and keeps the other keys', async (action, saved, sentence) => {
    seed({ currentTeam: 'team_saved' });
    client.setArgv('version', 'deploy-without-command', action);

    expect(await version(client)).toBe(0);
    expect(readGlobalConfigFile(getConfigFilePath())).toEqual({
      currentTeam: 'team_saved',
      telemetry: { enabled: false },
      deployWithoutCommand: saved,
    });
    expect(client.stderr.getFullOutput()).toContain(
      `✓ \`vercel\` with no command now ${sentence}`
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('says how to deploy after disable', async () => {
    client.setArgv('version', 'deploy-without-command', 'disable');

    expect(await version(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'To deploy, run `vercel deploy`.'
    );
  });

  it('replaces a saved answer of the other kind', async () => {
    seed({ deployWithoutCommand: false });
    client.setArgv('version', 'deploy-without-command', 'enable');

    expect(await version(client)).toBe(0);
    expect(savedAnswer()).toBe(true);
  });

  it('reports an answer that is already saved as unchanged', async () => {
    seed({ deployWithoutCommand: true });
    client.setArgv('version', 'deploy-without-command', 'enable');

    expect(await version(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel` with no command already deploys without asking.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('✓');
  });

  it.each([
    ['enable', true, 'enabled'],
    ['disable', false, 'disabled'],
  ] as const)('%s returns the saved answer and outcome as JSON', async (action, saved, outcome) => {
    client.setArgv('version', 'deploy-without-command', action, '--json');

    expect(await version(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      deployWithoutCommand: saved,
      outcome,
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(savedAnswer()).toBe(saved);
  });

  it('returns unchanged as JSON when the answer is already saved', async () => {
    seed({ deployWithoutCommand: false });
    client.setArgv('version', 'deploy-without-command', 'disable', '--json');

    expect(await version(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      deployWithoutCommand: false,
      outcome: 'unchanged',
    });
  });

  it('fails with exit 1 when config.json cannot be written', async () => {
    // A directory where config.json should be fails the write on every
    // platform.
    const configPath = getConfigFilePath();
    await rm(configPath, { force: true });
    await mkdir(configPath);
    try {
      client.setArgv('version', 'deploy-without-command', 'enable');

      expect(await version(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Couldn't save the setting to");
      expect(stderr).not.toContain('EISDIR');
      expect(stderr).not.toContain('✓');
    } finally {
      await rm(configPath, { recursive: true, force: true });
    }
  });

  it('rejects an unknown action with exit 2', async () => {
    client.setArgv('version', 'deploy-without-command', 'maybe');

    expect(await version(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('Invalid argument "maybe"');
    expect(savedAnswer()).toBeUndefined();
  });

  it('rejects an unknown action with a JSON error', async () => {
    client.setArgv('version', 'deploy-without-command', 'maybe', '--json');

    expect(await version(client)).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'invalid_arguments',
    });
  });

  it.each([
    ['status', 'status'],
    ['enable', 'enable'],
    ['disable', 'disable'],
  ])('tracks the subcommand and the %s action', async (action, value) => {
    client.setArgv('version', 'deploy-without-command', action);

    await version(client);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:deploy-without-command',
        value: 'deploy-without-command',
      },
      { key: `subcommand:deploy-without-command:${action}`, value },
    ]);
  });

  it('tracks status as the default action', async () => {
    client.setArgv('version', 'deploy-without-command');

    await version(client);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:deploy-without-command',
        value: 'deploy-without-command',
      },
      { key: 'subcommand:deploy-without-command:status', value: 'default' },
    ]);
  });

  it('does not track an unknown action', async () => {
    client.setArgv('version', 'deploy-without-command', 'maybe');

    await version(client);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:deploy-without-command',
        value: 'deploy-without-command',
      },
    ]);
  });
});
