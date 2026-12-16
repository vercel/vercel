import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import { writeFile } from 'fs/promises';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { promptExperimentalServicesMigration } from '../../../../src/util/services/prompt-experimental-services-migration';

const { fullPrompt } = vi.hoisted(() => ({
  fullPrompt: vi.fn(async () => true),
}));
vi.mock('../../../../src/util/services/migrate-experimental-services', () => ({
  promptExperimentalServicesMigration: fullPrompt,
}));

describe('promptExperimentalServicesMigration (loader)', () => {
  let cwd: string;

  beforeEach(() => {
    fullPrompt.mockClear();
    cwd = setupTmpDir();
  });

  const run = (extra: { allowConfigExecution?: boolean } = {}) =>
    promptExperimentalServicesMigration({ client, cwd, ...extra });

  it('skips the migration code without a config file', async () => {
    await expect(run()).resolves.toBe(false);
    expect(fullPrompt).not.toHaveBeenCalled();
  });

  it('skips the migration code when vercel.json has no legacy services', async () => {
    await writeFile(join(cwd, 'vercel.json'), '{ "cleanUrls": true }');
    await expect(run()).resolves.toBe(false);
    expect(fullPrompt).not.toHaveBeenCalled();
  });

  it.each([
    'experimentalServices',
    'experimentalServicesV2',
  ])('runs the migration when vercel.json has %s', async key => {
    await writeFile(
      join(cwd, 'vercel.json'),
      JSON.stringify({ [key]: { web: { entrypoint: 'web' } } })
    );
    await expect(run()).resolves.toBe(true);
    expect(fullPrompt).toHaveBeenCalledWith(expect.objectContaining({ cwd }));
  });

  it.each([
    'vercel.ts',
    'vercel.toml',
  ])('leaves a %s config to the migration code, which compiles it', async file => {
    await writeFile(join(cwd, file), '');
    await expect(run()).resolves.toBe(true);
    expect(fullPrompt).toHaveBeenCalledTimes(1);
  });

  it('leaves the decision to the migration code when config execution is off', async () => {
    await expect(run({ allowConfigExecution: false })).resolves.toBe(true);
    expect(fullPrompt).toHaveBeenCalledTimes(1);
  });

  it('leaves a config it cannot read to the migration code', async () => {
    // A now.json makes reading the config fail; the migration code reports it.
    await writeFile(join(cwd, 'now.json'), '{}');
    await expect(run()).resolves.toBe(true);
    expect(fullPrompt).toHaveBeenCalledTimes(1);
  });
});
