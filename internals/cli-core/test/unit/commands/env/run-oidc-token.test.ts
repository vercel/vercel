import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import env from '../../../../src/commands/env';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('execa', () => ({
  default: vi.fn().mockResolvedValue({ exitCode: 0 }),
}));

// The values of the local env files for one test.
const localEnvFile = vi.hoisted(() => ({
  values: {} as Record<string, string>,
}));

// The real loader reads the files one time for each process. This one has the
// same effect for each test: a file value goes into `process.env` when the
// caller did not set the variable, and `process.env` is the result.
// `run-oidc-token-env-file.test.ts` runs the real loader.
vi.mock('@next/env', () => ({
  loadEnvConfig: () => {
    for (const [key, value] of Object.entries(localEnvFile.values)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
    return { combinedEnv: process.env, loadedEnvFiles: [] };
  },
}));

import execa from 'execa';

const KEYS = ['VERCEL_OIDC_TOKEN', 'ENV_RUN_OIDC_TEST_OTHER'];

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

async function runAndGetChildEnv(
  pulled: Record<string, string>
): Promise<Record<string, string | undefined>> {
  useUser();
  useTeams('team_dummy');
  useProject(
    {
      ...defaultProject,
      id: 'env-run-oidc-token',
      name: 'env-run-oidc-token',
      accountId: 'team_dummy',
    },
    Object.entries(pulled).map(([key, value]) =>
      developmentVariable(key, value)
    )
  );
  client.cwd = setupTmpDir();
  client.config.currentTeam = 'team_dummy';
  client.setArgv(
    'env',
    'run',
    '--project',
    'env-run-oidc-token',
    '--',
    'echo',
    'hello'
  );

  await expect(env(client)).resolves.toBe(0);
  expect(execa).toHaveBeenCalledTimes(1);
  const options = (vi.mocked(execa).mock.calls[0] as unknown[])[2] as {
    env: Record<string, string | undefined>;
  };
  return options.env;
}

describe('env run: VERCEL_OIDC_TOKEN from a local env file', () => {
  const original: Record<string, string | undefined> = {};

  beforeEach(() => {
    vi.clearAllMocks();
    localEnvFile.values = {};
    for (const key of KEYS) {
      original[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (original[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original[key];
      }
    }
  });

  it('passes the token from Vercel, not the older copy in the file', async () => {
    localEnvFile.values = { VERCEL_OIDC_TOKEN: 'token-from-file' };

    const childEnv = await runAndGetChildEnv({
      VERCEL_OIDC_TOKEN: 'token-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-vercel');
  });

  it('keeps a token from the process environment', async () => {
    process.env.VERCEL_OIDC_TOKEN = 'token-from-process-env';
    localEnvFile.values = { VERCEL_OIDC_TOKEN: 'token-from-file' };

    const childEnv = await runAndGetChildEnv({
      VERCEL_OIDC_TOKEN: 'token-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-process-env');
  });

  it('keeps an empty token from the process environment', async () => {
    process.env.VERCEL_OIDC_TOKEN = '';
    localEnvFile.values = { VERCEL_OIDC_TOKEN: 'token-from-file' };

    const childEnv = await runAndGetChildEnv({
      VERCEL_OIDC_TOKEN: 'token-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('');
  });

  it('keeps the token from the file when Vercel returns no token', async () => {
    localEnvFile.values = { VERCEL_OIDC_TOKEN: 'token-from-file' };

    const childEnv = await runAndGetChildEnv({
      ENV_RUN_OIDC_TEST_OTHER: 'value-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-file');
  });

  it('passes the token from Vercel when no file has a token', async () => {
    const childEnv = await runAndGetChildEnv({
      VERCEL_OIDC_TOKEN: 'token-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-vercel');
  });

  it('passes no token when there is none', async () => {
    const childEnv = await runAndGetChildEnv({
      ENV_RUN_OIDC_TEST_OTHER: 'value-from-vercel',
    });

    expect(childEnv.VERCEL_OIDC_TOKEN).toBeUndefined();
  });

  it('does not change the order for other variables', async () => {
    localEnvFile.values = {
      VERCEL_OIDC_TOKEN: 'token-from-file',
      ENV_RUN_OIDC_TEST_OTHER: 'value-from-file',
    };

    const childEnv = await runAndGetChildEnv({
      VERCEL_OIDC_TOKEN: 'token-from-vercel',
      ENV_RUN_OIDC_TEST_OTHER: 'value-from-vercel',
    });

    expect(childEnv.ENV_RUN_OIDC_TEST_OTHER).toBe('value-from-file');
    expect(childEnv.VERCEL_OIDC_TOKEN).toBe('token-from-vercel');
  });
});
