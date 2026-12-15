import { randomBytes } from 'node:crypto';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel ci inspect` (src/commands/ci/inspect.ts) on a run the
// `vercelCi/invocations` factory seeds, read from the v3 invocations API.

describe('ci inspect', () => {
  test('shows a failed run and its tasks from one v3 request', async ({
    login,
    factories,
    cli,
  }) => {
    const { team } = await login();
    const repository = uniqueName('repo');
    const sha = randomBytes(20).toString('hex');
    const { invocationId } = await factories.vercelCi.invocations.build({
      teamId: team.id,
      owner: 'storm-org',
      repository,
      branch: 'main',
      sha,
      conclusion: 'failed',
      tasks: [{ name: 'web#build', status: 'failed' }, { name: 'web#test' }],
    });
    const runId = invocationId.replace(/^invo1_/, '');

    const r = await cli.run(['ci', 'inspect', runId, '--format', 'json']);

    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      run: {
        id: runId,
        attempt: 1,
        status: 'failed',
        repository: `storm-org/${repository}`,
        branch: 'main',
        commitSha: sha,
      },
      jobs: [
        {
          name: 'Turborepo',
          kind: 'turbo',
          status: 'failed',
          tasks: [
            { name: 'web#build', status: 'failed', reason: 'command_failed' },
            { name: 'web#test', status: 'succeeded' },
          ],
        },
      ],
    });
    expect(
      requestLines(r.requests).filter(line => line.includes('/vercel-ci/'))
    ).toEqual([`GET /v3/vercel-ci/invocations/${invocationId} 200`]);
    expectApiWrites(r, []);
  });

  test('reports a run the team does not have', async ({ login, cli }) => {
    await login();

    const r = await cli.run(['ci', 'inspect', 'doesnotexist']);

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      "Couldn't find that Vercel CI run for this team."
    );
    expectApiWrites(r, []);
  });
});
