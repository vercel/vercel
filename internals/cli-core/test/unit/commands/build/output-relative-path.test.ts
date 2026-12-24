import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import { mkdtemp, realpath } from 'fs/promises';
import build from '../../../../src/commands/build';
import { client } from '../../../mocks/client';

vi.setConfig({ testTimeout: 2 * 60 * 1000 });

// `vercel build --output out`, run from `<repo>/apps/web`. The build moves to
// the repository root for a repository link or a workspace member, but `out`
// stays relative to the folder the command started in.
describe('build --output with a relative path', () => {
  let repo: string;
  let appDir: string;
  let originalCwd: string;

  async function writeApp(settings: Record<string, unknown>, ids = true) {
    await fs.outputJSON(join(appDir, 'package.json'), {
      name: 'web',
      private: true,
    });
    await fs.outputFile(
      join(appDir, 'api', 'hello.js'),
      "module.exports = (_req, res) => res.end('hello');\n"
    );
    await fs.outputJSON(join(appDir, '.vercel', 'project.json'), {
      ...(ids ? { orgId: '.', projectId: '.' } : {}),
      settings: { framework: null, installCommand: '', ...settings },
    });
    await fs.outputFile(join(repo, 'out', 'keep.txt'), 'keep');
    await fs.outputFile(join(appDir, 'out', 'old.txt'), 'old');
  }

  const writeRepoJson = () =>
    fs.outputJSON(join(repo, '.vercel', 'repo.json'), {
      remoteName: 'origin',
      projects: [
        { id: 'prj_web', name: 'web', directory: 'apps/web', orgId: 'team_x' },
      ],
    });

  async function buildFromApp(output = 'out') {
    delete process.env.__VERCEL_BUILD_RUNNING;
    client.cwd = appDir;
    client.setArgv('build', '--yes', '--output', output);
    expect(await build(client)).toEqual(0);
  }

  async function expectOutputInApp() {
    expect(await fs.pathExists(join(appDir, 'out', 'config.json'))).toBe(true);
    expect(await fs.pathExists(join(appDir, 'out', 'old.txt'))).toBe(false);
    expect(await fs.pathExists(join(repo, 'out', 'keep.txt'))).toBe(true);
    expect(await fs.pathExists(join(repo, 'out', 'config.json'))).toBe(false);
  }

  beforeEach(async () => {
    originalCwd = process.cwd();
    repo = await realpath(await mkdtemp(join(tmpdir(), 'vc-build-output-')));
    appDir = join(repo, 'apps', 'web');
  });

  afterEach(async () => {
    // Windows refuses to remove the process cwd (EBUSY).
    client.cwd = originalCwd;
    await fs.remove(repo);
  });

  it('writes to the folder it ran from with a repository link', async () => {
    await writeRepoJson();
    // `vercel pull` writes the settings of a repository link without IDs.
    await writeApp({ rootDirectory: 'apps/web' }, false);
    await buildFromApp();
    await expectOutputInApp();
  });

  it('writes to the folder it ran from in a workspace member', async () => {
    await fs.outputFile(
      join(repo, 'pnpm-workspace.yaml'),
      'packages:\n  - apps/*\n'
    );
    await fs.outputJSON(join(repo, 'package.json'), {
      name: 'root',
      private: true,
    });
    await writeApp({ rootDirectory: null });
    await buildFromApp();
    await expectOutputInApp();
  });

  it('writes to the folder it ran from with a link in that folder', async () => {
    await writeApp({ rootDirectory: null });
    await buildFromApp();
    await expectOutputInApp();
  });

  it('writes to an absolute path as given', async () => {
    await writeRepoJson();
    await writeApp({ rootDirectory: 'apps/web' }, false);
    await buildFromApp(join(appDir, 'out'));
    await expectOutputInApp();
  });
});
