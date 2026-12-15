import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import blob from '../../../../src/commands/blob';
import * as envDiffModule from '../../../../src/util/env/diff-env-files';

vi.mock('@vercel/blob');
vi.mock('../../../../src/util/env/diff-env-files');

const mockedCreateEnvObject = vi.mocked(envDiffModule.createEnvObject);

// Without credentials, a command that reads or writes blobs stops before it
// runs. Its error shows where the credentials go on the command that was run.
describe('blob without credentials', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    process.env = { ...originalEnv };
    process.env.BLOB_READ_WRITE_TOKEN = undefined;
    process.env.VERCEL_OIDC_TOKEN = undefined;
    process.env.BLOB_STORE_ID = undefined;
    mockedCreateEnvObject.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it.each([
    [['empty-store', '--confirm-name', 'store_abc'], 'empty-store'],
    [['list'], 'list'],
    // An alias is shown under the command's own name.
    [['cp', 'a.txt', 'b.txt'], 'copy'],
  ])('names the command in the error for %j', async (args, name) => {
    client.setArgv('blob', ...args);

    const exitCode = await blob(client);

    expect(exitCode).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('No Vercel Blob credentials found.');
    expect(stderr).toContain(
      `vercel blob ${name} --rw-token BLOB_READ_WRITE_TOKEN`
    );
    if (name !== 'list') {
      expect(stderr).not.toContain('blob list');
    }
  });
});
