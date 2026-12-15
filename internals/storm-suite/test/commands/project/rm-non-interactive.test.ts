import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { projectStatus } from './setup.ts';

// `vercel project delete <name>` without a terminal
// (src/commands/project/rm.ts): its names, a failed delete, the refusals for
// `--non-interactive` and agents, and the piped confirmation scripts still
// use. `--confirm-name <NAME>` approves the delete; `--yes` still works for
// people, with a deprecation warning, and its team checks are in
// rm-yes.test.ts. Ports test/unit/commands/project/rm.test.ts.

const DEPRECATED =
  '`vercel project remove` is deprecated. Use `vercel project delete`.';

describe('project delete without a terminal', () => {
  test.for([
    ['rm', false],
    ['del', false],
    ['remove', true],
  ] as const)('runs as %s (deprecated: %s)', async ([alias, deprecated], {
    login,
    cli,
    api,
  }) => {
    const name = uniqueName(`delete-${alias}`);
    const { project } = await login({ project: { name } });

    // The default `--scope` names the team, so `--confirm-name` approves the
    // delete without a prompt.
    const r = await cli.run(['project', alias, name, '--confirm-name', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    if (deprecated) {
      expect(r.stderr).toContain(DEPRECATED);
    } else {
      expect(r.stderr).not.toContain('is deprecated');
    }
    expectApiWrites(r, [
      { method: 'DELETE', path: '/v2/projects/:name', params: { name } },
    ]);
    await expect.poll(() => projectStatus(api, project.id)).toBe(404);
  });

  test('reports a failed delete instead of a receipt', async ({
    login,
    cli,
    api,
    proxy,
  }) => {
    const name = uniqueName('delete-fails');
    const { project } = await login({ project: { name } });
    proxy.fault({
      method: 'DELETE',
      path: '/v2/projects/:name',
      times: 10,
      action: 'respond',
      response: {
        status: 500,
        body: { error: { code: 'internal', message: 'boom' } },
      },
    });

    const r = await cli.run(['project', 'delete', name, '--yes']);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('boom');
    expect(r.stderr).not.toContain('Deleted');
    // The client retries a 5xx 3 times (`Client.retry`), with backoff, so the
    // test takes about 7s.
    const failed = {
      method: 'DELETE',
      path: '/v2/projects/:name',
      params: { name },
      status: 500,
    } as const;
    expectApiWrites(r, [failed, failed, failed, failed]);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test.for([
    { label: '--non-interactive', args: ['--non-interactive'], env: {} },
    { label: 'an agent', args: [], env: { CLAUDECODE: '1' } },
  ])('refuses $label without approval instead of prompting', async ({
    args,
    env,
  }, { login, cli, api }) => {
    const name = uniqueName('refuse');
    const { project } = await login({ project: { name } });

    const r = await cli.run(['project', 'delete', name, ...args], { env });
    expect(r.exitCode, r.stderr).toBe(2);
    expect(JSON.parse(r.stdout)).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
    });
    expect(r.stderr).not.toContain('Are you sure?');
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('keeps the piped confirmation working, with a warning', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-piped');
    const { project } = await login({ project: { name } });

    const r = await cli.run(['project', 'delete', name], {
      stdin: { text: 'y\n' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      'Without a terminal, this will need --confirm-name and --scope in a future major version.'
    );
    expectApiWrites(r, [
      { method: 'DELETE', path: '/v2/projects/:name', params: { name } },
    ]);
    await expect.poll(() => projectStatus(api, project.id)).toBe(404);
  });
});
