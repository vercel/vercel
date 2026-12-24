import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel ci ls` (src/commands/ci/ls.ts) on runs the `vercelCi/invocations`
// factory seeds, read from the v3 invocations list. The command finds the
// repository from the `origin` remote of the Git checkout it runs in.

describe('ci ls', () => {
  test('lists the runs of a branch, newest first, and filters them by status', async ({
    login,
    factories,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const owner = uniqueName('gh-org');
    const repository = uniqueName('repo');
    const dir = join(tmpDir(), repository);
    mkdirSync(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync(
      'git',
      [
        'remote',
        'add',
        'origin',
        `https://github.com/${owner}/${repository}.git`,
      ],
      { cwd: dir }
    );
    const seedRun = async (
      conclusion: 'failed' | 'succeeded',
      createdAt: number
    ) => {
      const { invocationId } = await factories.vercelCi.invocations.build({
        teamId: team.id,
        owner,
        repository,
        branch: 'main',
        sha: randomBytes(20).toString('hex'),
        conclusion,
        createdAt,
      });
      return invocationId.replace(/^invo1_/, '');
    };
    const failed = await seedRun('failed', Date.now() - 60_000);
    const succeeded = await seedRun('succeeded', Date.now() - 30_000);
    const list = (...args: string[]) =>
      cli.run(
        ['ci', 'ls', '--git-branch', 'main', '--format', 'json', ...args],
        {
          cwd: dir,
        }
      );

    const all = await list();
    expect(all.exitCode, all.stderr).toBe(0);
    expect(
      JSON.parse(all.stdout).runs.map((run: { id: string; status: string }) => [
        run.id,
        run.status,
      ])
    ).toEqual([
      [succeeded, 'succeeded'],
      [failed, 'failed'],
    ]);
    expect(
      requestLines(all.requests).filter(line => line.includes('/vercel-ci/'))
    ).toEqual(['GET /v3/vercel-ci/invocations 200']);
    expectApiWrites(all, []);

    const onlyFailed = await list('--status', 'failed');
    expect(onlyFailed.exitCode, onlyFailed.stderr).toBe(0);
    expect(
      JSON.parse(onlyFailed.stdout).runs.map((run: { id: string }) => run.id)
    ).toEqual([failed]);

    const legacy = await cli.run(['ci', 'ls', '--branch', 'main', '--json'], {
      cwd: dir,
    });
    expect(legacy.exitCode, legacy.stderr).toBe(0);
    expect(legacy.stderr).toBe('');
    expect(JSON.parse(legacy.stdout)).toMatchObject({
      runs: [{ id: succeeded }, { id: failed }],
      warnings: [
        {
          reason: 'deprecated',
          message: '--branch is deprecated. Use --git-branch.',
        },
      ],
    });
    expectApiWrites(legacy, []);
  });
});
