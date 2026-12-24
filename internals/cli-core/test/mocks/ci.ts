import { execFileSync } from 'node:child_process';
import { setupTmpDir } from '../helpers/setup-unit-fixture';
import type { CiInvocation, CiTaskConclusion } from '../../src/util/ci/types';

export function createCiGitRepo(
  options: { remote?: string; branch?: string } = {}
): { cwd: string; sha: string } {
  const cwd = setupTmpDir();
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  git('init', '-q', '-b', options.branch ?? 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '-q', '--allow-empty', '-m', 'initial');
  if (options.remote !== '') {
    git(
      'remote',
      'add',
      'origin',
      options.remote ?? 'https://github.com/vercel/next.js.git'
    );
  }

  return { cwd, sha: git('rev-parse', 'HEAD') };
}

/** A run as the v3 list returns it, without jobs. */
export function createCiInvocation(
  overrides: Partial<CiInvocation> = {}
): CiInvocation {
  return {
    id: 'invo1_abc123',
    attempt: 1,
    teamId: 'team_dummy',
    createdAt: Date.now() - 4 * 60 * 1000,
    repository: { owner: 'vercel', name: 'next.js' },
    ref: 'refs/heads/main',
    commitSha: 'a'.repeat(40),
    status: 'succeeded',
    finishedAt: Date.now(),
    setup: { status: 'succeeded' },
    links: { logs: '/v1/vercel-ci/invocations/invo1_abc123/attempts/1/logs' },
    ...overrides,
  };
}

/** A run as the v3 detail returns it: one Turborepo job with one task. */
export function createCiInvocationDetail(
  overrides: {
    invocation?: Partial<CiInvocation>;
    taskConclusion?: CiTaskConclusion;
    running?: boolean;
  } = {}
): CiInvocation {
  const startedAt = Date.now() - 90_000;
  const running = overrides.running ?? false;
  const conclusion = overrides.taskConclusion ?? { result: 'succeeded' };
  return createCiInvocation({
    ...(running && { status: 'running', finishedAt: undefined }),
    jobs: [
      {
        id: 'jobd1_turbo',
        name: 'turbo run build test',
        kind: 'turbo',
        attempt: 1,
        status: 'running',
        startedAt,
        tasks: [
          {
            id: 'tskd1_webtest',
            name: 'web#test',
            jobId: 'jobd1_turbo',
            attempt: 1,
            startedAt,
            ...(running
              ? { status: 'running' }
              : {
                  status: conclusion.result,
                  ...('reason' in conclusion && { reason: conclusion.reason }),
                  finishedAt: startedAt + 62_000,
                  durationMs: 62_000,
                }),
          },
        ],
      },
    ],
    ...overrides.invocation,
  });
}
