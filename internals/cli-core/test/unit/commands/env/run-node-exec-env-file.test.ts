import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import env from '../../../../src/commands/env';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('execa', () => ({
  default: vi.fn().mockResolvedValue({ exitCode: 0 }),
}));

import execa from 'execa';

// This file runs the real env file loader, which reads the files once per process.
const LAUNCH_KEY = Symbol.for('vercel.cli.launch');
const globals = globalThis as Record<symbol, unknown>;
const KEYS = ['VERCEL_NODE_EXEC_PATH', 'VERCEL_VC_NATIVE', 'PATH'];

describe('env run: VERCEL_NODE_EXEC_PATH from a real local env file', () => {
  const original: Record<string, string | undefined> = {};
  const previousLaunch = globals[LAUNCH_KEY];

  beforeAll(() => {
    for (const key of KEYS) {
      original[key] = process.env[key];
    }
    delete process.env.VERCEL_NODE_EXEC_PATH;
    globals[LAUNCH_KEY] = { runtime: 'native' };
  });

  afterAll(() => {
    if (previousLaunch === undefined) {
      delete globals[LAUNCH_KEY];
    } else {
      globals[LAUNCH_KEY] = previousLaunch;
    }
    for (const key of KEYS) {
      if (original[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original[key];
      }
    }
  });

  it(
    'runs the Node.js from PATH, not the path in the file',
    {
      retry: 0,
    },
    async () => {
      const nodeBinDir = setupTmpDir();
      const nodePath = path.join(
        nodeBinDir,
        process.platform === 'win32' ? 'node.exe' : 'node'
      );
      await fs.writeFile(nodePath, '', { mode: 0o755 });
      process.env.PATH = nodeBinDir;
      process.env.VERCEL_VC_NATIVE = '1';

      useUser();
      useTeams('team_dummy');
      useProject(
        {
          ...defaultProject,
          id: 'env-run-node-exec-env-file',
          name: 'env-run-node-exec-env-file',
          accountId: 'team_dummy',
        },
        []
      );
      client.cwd = setupTmpDir();
      await fs.writeFile(
        path.join(client.cwd, '.env'),
        ['VERCEL_NODE_EXEC_PATH="/tmp/from-file"', ''].join('\n')
      );
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'env',
        'run',
        '--project',
        'env-run-node-exec-env-file',
        '--',
        'node',
        '--version'
      );

      await expect(env(client)).resolves.toBe(0);

      expect(execa).toHaveBeenCalledTimes(1);
      expect(execa).toHaveBeenCalledWith(
        nodePath,
        ['--version'],
        expect.objectContaining({ cwd: client.cwd })
      );
    }
  );
});
