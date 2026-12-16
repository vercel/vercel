import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { seedEnv } from '../env/setup.ts';

// `vercel pull` writes `.vercel/.env.<environment>.local`. The file name has
// only the environment, so a directory that is linked to a second project
// uses the file of the first project again. The pull records its project,
// environment and Git branch in the file. When the file is from a different
// pull, or has no record, the pull replaces its values
// (src/commands/env/pull.ts).

/** The env file that `pull` writes for the development environment. */
const ENV_FILE = '.vercel/.env.development.local';

describe('pull into the env file of an earlier pull', () => {
  test('removes the values of the project that the directory had before', async ({
    login,
    cli,
    api,
    seed,
    tmpDir,
  }) => {
    const { team, project: first } = await login({
      project: { name: uniqueName('pull-first') },
    });
    const second = await seed.project({
      team,
      name: uniqueName('pull-second'),
    });
    await seedEnv(api, first.id, {
      key: 'FIRST_ONLY',
      value: 'first-secret',
      target: ['development'],
    });
    await seedEnv(api, second.id, {
      key: 'SECOND_ONLY',
      value: 'second-value',
      target: ['development'],
    });
    const cwd = tmpDir();

    writeLink(cwd, { orgId: team.id, projectId: first.id });
    const firstPull = await cli.run(['pull', '--yes'], { cwd, scope: null });
    expect(firstPull.exitCode, firstPull.stderr).toBe(0);
    expect(readFileSync(join(cwd, ENV_FILE), 'utf8')).toContain(
      'FIRST_ONLY="first-secret"'
    );

    writeLink(cwd, { orgId: team.id, projectId: second.id });
    const secondPull = await cli.run(['pull', '--yes'], { cwd, scope: null });
    expect(secondPull.exitCode, secondPull.stderr).toBe(0);
    expect(secondPull.stderr).toMatch(
      /Removed [^\n]*FIRST_ONLY[^\n]* \(the file was pulled for a different project/
    );
    expectApiWrites(secondPull, []);

    const file = readFileSync(join(cwd, ENV_FILE), 'utf8');
    expect(file).toContain('SECOND_ONLY="second-value"');
    expect(file).not.toContain('FIRST_ONLY');
    expect(file).not.toContain('first-secret');
    // The record is a line of the env file. The pull writes no other file.
    expect(file).toContain(`"projectId":"${second.id}"`);
    expect(listFiles(cwd)).toEqual([ENV_FILE, '.vercel/project.json']);
  });

  test('replaces an env file that has no record of its pull', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('pull-no-record') },
    });
    await seedEnv(api, project.id, {
      key: 'FROM_SERVER',
      value: 'server-value',
      target: ['development'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });
    // The file as an earlier CLI version wrote it, for some project.
    mkdirSync(join(cwd, '.vercel'), { recursive: true });
    writeFileSync(
      join(cwd, ENV_FILE),
      '# Created by Vercel CLI\nOTHER_PROJECT="stale-secret"\n'
    );

    const r = await cli.run(['pull', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(
      /Removed [^\n]*OTHER_PROJECT[^\n]* \(the file has no record of the project it was pulled for\)/
    );

    const file = readFileSync(join(cwd, ENV_FILE), 'utf8');
    expect(file).toContain('FROM_SERVER="server-value"');
    expect(file).not.toContain('OTHER_PROJECT');
    expect(file).not.toContain('stale-secret');
  });
});
