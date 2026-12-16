import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileFsRef,
  getWriteableDirectory,
  Lambda,
  type BuilderV2,
} from '@vercel/build-utils';
import fs from 'fs-extra';
import { join } from 'node:path';
import * as builders from '../../../../src/builders/import-builders';
import build from '../../../../src/commands/build';
import { client } from '../../../mocks/client';

describe('build output analysis', () => {
  let cwd: string;
  let source: string;

  beforeEach(async () => {
    vi.stubEnv('__VERCEL_BUILD_RUNNING', undefined);
    vi.stubEnv('VERCEL_ANALYZE_BUILD_OUTPUT', '1');
    cwd = client.cwd = await getWriteableDirectory();
    client.setArgv('build');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      builds: [{ src: 'index.js', use: '@vercel/node' }],
    });
    source = join(cwd, 'index.js');
    await fs.writeFile(source, '');
    const builder: BuilderV2 = {
      version: 2,
      build: async () => ({
        output: {
          index: new Lambda({
            files: { 'index.js': new FileFsRef({ fsPath: source }) },
            handler: 'index.js',
            runtime: 'nodejs22.x',
          }),
        },
      }),
    };
    const imported = {
      path: '',
      pkgPath: '',
      builder,
      dynamicallyInstalled: false,
      pkg: { name: '@vercel/node', version: '1.0.0' },
    };
    vi.spyOn(builders, 'importBuilders').mockResolvedValue(
      new Map([['@vercel/node', imported]])
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    { mode: 'TTY', nonInteractive: false },
    { mode: 'non-interactive', nonInteractive: true },
  ])('warns for an oversized function in $mode mode', async ({
    nonInteractive,
  }) => {
    client.nonInteractive = nonInteractive;
    await fs.truncate(source, 256 * 1024 * 1024);

    expect(await build(client)).toBe(0);
    const report = client.stderr.getFullOutput();
    expect(report).toContain(
      'Function reached the standard uncompressed size limit of 250 MB.'
    );
    expect(report).not.toContain('Function is approaching');
    expect(report).toContain('Large dependencies:');
    expect(report).toContain('index.js: 256.00 MB');
    expect(report).not.toContain('NOW_SANDBOX_WORKER_MAX_LAMBDA_SIZE');
    expect(
      await fs.readJSON(join(cwd, '.vercel/output/builds.json'))
    ).not.toHaveProperty('error');
    if (nonInteractive) {
      expect(JSON.parse(client.stdout.getFullOutput()).status).toBe('ok');
    } else {
      expect(client.stdout.getFullOutput()).toBe('');
    }
  });

  it('warns when a function approaches the standard size limit', async () => {
    await fs.truncate(source, 245 * 1024 * 1024);

    expect(await build(client)).toBe(0);
    const report = client.stderr.getFullOutput();
    expect(report).toContain(
      'Function is approaching the standard uncompressed size limit of 250 MB.'
    );
    expect(report).not.toContain('Function reached');
    expect(report).toContain('Large dependencies:');
    expect(report).toContain('index.js: 245.00 MB');
    expect(
      await fs.readJSON(join(cwd, '.vercel/output/builds.json'))
    ).not.toHaveProperty('error');
  });
});
