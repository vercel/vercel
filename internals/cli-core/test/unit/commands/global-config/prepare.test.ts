import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import globalConfig from '../../../../src/commands/global-config';
import {
  globalConfigCommand,
  prepareSubcommand,
} from '../../../../src/commands/global-config/command';
import { help } from '../../../../src/commands/help';

const config = {
  digest: 'digest_1',
  updatedAt: 1_700_000_000_000,
  items: { greeting: 'hello' },
};

describe('global-config prepare', () => {
  let cwd: string;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    client.reset();
    cwd = await realpath(
      await mkdtemp(join(tmpdir(), 'global-config-prepare-'))
    );
    client.cwd = cwd;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    client.reset();
    await rm(cwd, { recursive: true, force: true });
  });

  it('writes snapshots of the connected Global Configs without logging in', async () => {
    vi.stubEnv(
      'EDGE_CONFIG',
      'https://edge-config.vercel.com/ecfg_prepare?token=tok_1'
    );
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(config), { status: 200 })
    );

    client.setArgv('global-config', 'prepare', '--json');
    const exitCode = await globalConfig(client);

    expect(exitCode).toBe(0);
    const snapshotsDir = join(
      cwd,
      '.vercel',
      'output',
      'snapshots',
      'global-config'
    );
    expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
      snapshotsDir,
      globalConfigs: [{ id: 'ecfg_prepare', outcome: 'written' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://global-config.vercel.com/ecfg_prepare'
    );
    await expect(
      readFile(join(snapshotsDir, 'ecfg_prepare.json'), 'utf8').then(JSON.parse)
    ).resolves.toEqual({ version: 1, ...config });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:prepare', value: 'prepare' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('writes to the --output directory and warns about skipped configs', async () => {
    vi.stubEnv('EDGE_CONFIG', 'edge-config:id=ecfg_ok&token=tok_1');
    vi.stubEnv('REVOKED', 'edge-config:id=ecfg_revoked&token=tok_2');
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('ecfg_ok')
        ? new Response(JSON.stringify(config), { status: 200 })
        : new Response('{}', { status: 401 })
    );

    client.setArgv('global-config', 'prepare', '--output', 'snapshots');
    const exitCode = await globalConfig(client);

    expect(exitCode).toBe(0);
    await expect(readdir(join(cwd, 'snapshots'))).resolves.toEqual([
      'ecfg_ok.json',
    ]);
    await expect(client.stderr).toOutput('Wrote 1 Global Config snapshot to');
    await expect(client.stderr).toOutput('Skipped ecfg_revoked');
  });

  it.skipIf(process.platform === 'win32')(
    'does not follow a symlink in the checkout above a custom --output',
    async () => {
      const outside = await realpath(
        await mkdtemp(join(tmpdir(), 'global-config-outside-'))
      );
      try {
        await mkdir(join(outside, 'b'));
        await writeFile(join(outside, 'b', 'ecfg_victim.json'), '{}');
        await symlink(outside, join(cwd, 'a'));

        client.setArgv('global-config', 'prepare', '--output', 'a/b');
        const exitCode = await globalConfig(client);

        expect(exitCode).toBe(0);
        await expect(readdir(join(outside, 'b'))).resolves.toEqual([
          'ecfg_victim.json',
        ]);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    }
  );

  it('does not write snapshots into or prune the project directory itself', async () => {
    vi.stubEnv('EDGE_CONFIG', 'edge-config:id=ecfg_ok&token=tok_1');
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(config), { status: 200 })
    );
    await writeFile(join(cwd, 'package.json'), '{}');
    await writeFile(join(cwd, 'tsconfig.json'), '{}');

    client.setArgv('global-config', 'prepare', '--output', '.', '--json');
    const exitCode = await globalConfig(client);

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
      globalConfigs: [{ id: 'ecfg_ok', outcome: 'skipped' }],
    });
    expect((await readdir(cwd)).sort()).toEqual([
      'package.json',
      'tsconfig.json',
    ]);
  });

  it('writes nothing when no connection strings are set', async () => {
    client.setArgv('global-config', 'prepare');
    const exitCode = await globalConfig(client);

    expect(exitCode).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(client.stderr).toOutput(
      'No Global Config connection strings found in the environment'
    );
  });

  it('is hidden from the global-config help but has its own help', () => {
    const options = { stream: { isTTY: false }, columns: 120 } as const;
    const parentHelp = help(globalConfigCommand, options);
    const ownHelp = help(prepareSubcommand, {
      ...options,
      parent: globalConfigCommand,
    });

    expect(parentHelp).toContain('backups');
    expect(parentHelp).not.toContain('prepare');
    expect(ownHelp).toContain('--output');
  });

  it('rejects positional arguments', async () => {
    client.setArgv('global-config', 'prepare', 'extra');
    const exitCode = await globalConfig(client);

    expect(exitCode).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
