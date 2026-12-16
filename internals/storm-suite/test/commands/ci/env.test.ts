import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel ci env` (src/commands/ci/env/): the environment variables Vercel CI
// runs use for a repository. The commands find the repository from the `origin`
// remote of the Git checkout they run in.
//
// vercel/api accepts a repository only when the team has a project connected
// to it, and it reads that from an index the project link endpoint writes.
// `seed.project({ git })` doesn't write the index, and the link endpoint
// refuses a user without a GitHub login connection, which no factory in this
// suite seeds. So these tests cover the requests vercel/api answers without a
// connected repository. Adding, updating and removing a variable are covered
// by the unit tests (test/unit/commands/ci/env.test.ts) until the suite can
// seed that connection.

const VARIABLES = '/v1/env/ci/repository-variables';

/** A Git checkout whose `origin` is a GitHub repository no project connects to. */
function checkout(parent: string): { dir: string; name: string } {
  const org = uniqueName('gh-org');
  const repo = uniqueName('repo');
  const dir = join(parent, repo);
  mkdirSync(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync(
    'git',
    ['remote', 'add', 'origin', `https://github.com/${org}/${repo}.git`],
    { cwd: dir }
  );
  return { dir, name: `${org}/${repo}` };
}

describe('ci env', () => {
  test('reports a repository the team has not connected', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const { dir, name } = checkout(tmpDir());

    const added = await cli.run(
      ['ci', 'env', 'add', 'API_TOKEN', '--value', 'placeholder'],
      { cwd: dir }
    );
    expect(added.exitCode, added.stderr).toBe(1);
    expect(added.stderr).toContain(
      `Couldn't find ${name} connected to a project on this team.`
    );
    expect(added.stdout + added.stderr).not.toContain('placeholder');
    expectApiWrites(added, [{ method: 'POST', path: VARIABLES, status: 404 }]);

    const listed = await cli.run(['ci', 'env', 'list'], { cwd: dir });
    expect(listed.exitCode, listed.stderr).toBe(1);
    expect(listed.stderr).toContain(
      `Couldn't find ${name} connected to a project on this team.`
    );
    expect(listed.stdout).toBe('');
    expectApiWrites(listed, []);
  });

  test('add rejects a name that Vercel CI reserves', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const { dir } = checkout(tmpDir());

    const r = await cli.run(
      ['ci', 'env', 'add', 'CI', '--value', 'placeholder'],
      { cwd: dir }
    );
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain('Vercel CI reserves that name.');
    expect(r.stdout + r.stderr).not.toContain('placeholder');
    expectApiWrites(r, [{ method: 'POST', path: VARIABLES, status: 400 }]);
  });
});
