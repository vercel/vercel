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

// This file runs the real env file loader. The loader reads the files one time
// for each process, so this file has one run of the command.
// `run-oidc-token.test.ts` has the other cases.
const KEYS = [
  'VERCEL_OIDC_TOKEN',
  'ENV_RUN_ENV_FILE_TEST_LOCAL_ONLY',
  'ENV_RUN_ENV_FILE_TEST_BOTH',
  '__NEXT_PROCESSED_ENV',
];

function developmentVariable(key: string, value: string) {
  return {
    type: 'encrypted' as const,
    id: `${key}-id`,
    key,
    value,
    target: ['development' as const],
    gitBranch: undefined,
    configurationId: null,
    updatedAt: 1557241361455,
    createdAt: 1557241361455,
  };
}

describe('env run: VERCEL_OIDC_TOKEN from a real local env file', () => {
  const original: Record<string, string | undefined> = {};

  beforeAll(() => {
    for (const key of KEYS) {
      original[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterAll(() => {
    for (const key of KEYS) {
      if (original[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original[key];
      }
    }
  });

  // A second run in the same process does not read the files again, so a retry
  // cannot pass.
  it(
    'passes the token from Vercel, not the older copy in the file',
    {
      retry: 0,
    },
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject(
        {
          ...defaultProject,
          id: 'env-run-oidc-env-file',
          name: 'env-run-oidc-env-file',
          accountId: 'team_dummy',
        },
        [
          developmentVariable('VERCEL_OIDC_TOKEN', 'token-from-vercel'),
          developmentVariable(
            'ENV_RUN_ENV_FILE_TEST_BOTH',
            'value-from-vercel'
          ),
        ]
      );
      client.cwd = setupTmpDir();
      // The loader reads `.env` in each mode.
      await fs.writeFile(
        path.join(client.cwd, '.env'),
        [
          'VERCEL_OIDC_TOKEN="token-from-file"',
          'ENV_RUN_ENV_FILE_TEST_LOCAL_ONLY="value-from-file"',
          'ENV_RUN_ENV_FILE_TEST_BOTH="value-from-file"',
          '',
        ].join('\n')
      );
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'env',
        'run',
        '--project',
        'env-run-oidc-env-file',
        '--',
        'echo',
        'hello'
      );

      await expect(env(client)).resolves.toBe(0);

      expect(execa).toHaveBeenCalledTimes(1);
      const { env: childEnv } = (
        vi.mocked(execa).mock.calls[0] as unknown[]
      )[2] as {
        env: Record<string, string | undefined>;
      };
      // The loader read the file, and a file value still wins over a value from
      // Vercel.
      expect(childEnv.ENV_RUN_ENV_FILE_TEST_LOCAL_ONLY).toBe('value-from-file');
      expect(childEnv.ENV_RUN_ENV_FILE_TEST_BOTH).toBe('value-from-file');
      // The loader put the file's token into `process.env`.
      expect(process.env.VERCEL_OIDC_TOKEN).toBe('token-from-file');
      // The token is the exception.
      expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-vercel');
    }
  );
});
