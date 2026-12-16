import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { parseActionRequired, projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { envRequests, seedEnv } from './setup.ts';

describe('env pull', () => {
  test('writes the chosen environment to a file', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-pull') },
    });
    await seedEnv(api, project.id, {
      key: 'GREETING',
      value: 'hello',
      target: ['production'],
    });
    await seedEnv(api, project.id, {
      key: 'PREVIEW_ONLY',
      value: 'b',
      target: ['preview'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      ['env', 'pull', '.env.test', '--environment', 'production', '--yes'],
      {
        cwd,
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);

    const file = readFileSync(join(cwd, '.env.test'), 'utf8');
    expect(file).toContain('GREETING="hello"');
    expect(file).not.toContain('PREVIEW_ONLY');
  });
  // https://github.com/vercel/vercel/issues/13365
  test('env pull into an existing .env keeps local-only keys', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-pull') },
    });
    await seedEnv(api, project.id, {
      key: 'FROM_SERVER',
      value: 'new',
      target: ['development'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    writeFileSync(join(cwd, '.env'), 'MY_LOCAL=keep\nFROM_SERVER=old\n');

    const r = await cli.run(['env', 'pull', '.env', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);

    const pulled = parseDotenv(readFileSync(join(cwd, '.env'), 'utf8'));
    expect(pulled).toMatchObject({ MY_LOCAL: 'keep', FROM_SERVER: 'new' });
  });

  // https://github.com/vercel/vercel/issues/17641
  test('env pull --environment production writes encrypted values', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-pull') },
    });
    await seedEnv(api, project.id, {
      key: 'PROD_ENC',
      value: 'readable',
      target: ['production'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      ['env', 'pull', '.env.prod', '--environment', 'production', '--yes'],
      {
        cwd,
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    const pulled = parseDotenv(readFileSync(join(cwd, '.env.prod'), 'utf8'));
    expect(pulled.PROD_ENC).toBe('readable');
  });

  // https://github.com/vercel/vercel/issues/11258
  test('env pull round-trips values containing double quotes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-pull') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const value = '{"a":"b \\"c\\"","d":"it\'s"}';

    const add = await cli.run(
      [
        'env',
        'add',
        'JSON_VAL',
        'production',
        '--value',
        value,
        '--type',
        'config',
        '--yes',
      ],
      { cwd }
    );
    expect(add.exitCode, add.stderr).toBe(0);

    const r = await cli.run(
      ['env', 'pull', '.env.json', '--environment', 'production', '--yes'],
      {
        cwd,
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    const pulled = parseDotenv(readFileSync(join(cwd, '.env.json'), 'utf8'));
    expect(pulled.JSON_VAL).toBe(value);
  });

  // A repository can ship `.env.local` as a symbolic link. The pull must not
  // read or write the target of the link, and it must not download a value.
  test('refuses a symbolic link at the env file path', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-pull-symlink') },
    });
    await seedEnv(api, project.id, {
      key: 'GREETING',
      value: 'hello',
      target: ['development'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const target = join(cwd, 'target.env');
    writeFileSync(target, 'ORIGINAL\n');
    symlinkSync(target, join(cwd, '.env.local'));
    const before = listFiles(cwd);

    const r = await cli.run(['env', 'pull', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain("Can't write .env.local. It's a symbolic link.");
    expect(r.stderr).toContain(
      'Replace the symbolic link with a regular file, then run:'
    );
    expect(r.stderr).not.toContain('unexpected error');
    expect(r.stderr).not.toContain('Downloading');
    expectApiWrites(r, []);

    const agent = await cli.run(['env', 'pull', '--yes', '--non-interactive'], {
      cwd,
    });
    expect(agent.exitCode, agent.stderr).toBe(1);
    expect(parseActionRequired(agent.stdout)).toMatchObject({
      status: 'action_required',
      reason: 'env_file_symlink',
      message: "Can't write .env.local. It's a symbolic link.",
      data: { path: join(cwd, '.env.local') },
    });

    // Nothing was written: the target and the directory are as they were.
    expect(readFileSync(target, 'utf8')).toBe('ORIGINAL\n');
    expect(listFiles(cwd)).toEqual(before);
  });
});

// How `vercel env pull` finds its project (src/commands/env/pull.ts). It
// reads the link with `resolveProjectContext` and calls `ensureLink` only
// with a TTY and without `--yes` or `--non-interactive`. Otherwise an
// unlinked folder is an error, and under `--non-interactive` a `not_linked`
// JSON payload.
//
// Ports the link tests of test/unit/commands/env/pull.test.ts. The
// project-scoped cases are in commands/pull/project-scoped-token.test.ts.

/**
 * A suggested command without the fixture's `--api` and `--global-config`,
 * which the CLI keeps from the original arguments.
 */
function withoutFixtureFlags(command: string): string {
  return command.replace(/ --(api|global-config) \S+/g, '');
}

const NOT_LINKED =
  'Your codebase isn’t linked to a project on Vercel. Run `vercel link` to begin.';

describe('env pull without a link', () => {
  test('pulls the project --project selects', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('env-pull-project') },
    });
    await seedEnv(api, project.id, {
      key: 'GREETING',
      value: 'hello',
      target: ['development'],
    });
    const cwd = tmpDir();

    const r = await cli.run(
      ['env', 'pull', '.env.test', '--yes', '--project', project.name],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    // `--project` doesn't link the folder.
    expect(listFiles(cwd)).toEqual(['.env.test']);
    expect(readFileSync(join(cwd, '.env.test'), 'utf8')).toContain(
      'GREETING="hello"'
    );
  });

  test('prints not_linked JSON under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();

    const r = await cli.run(['env', 'pull', '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'not_linked',
      message: expect.stringContaining("isn't linked"),
    });
    // The fixture's `--api` keeps its `--token`, as the placeholder.
    expect(payload.next.map(n => withoutFixtureFlags(n.command))).toEqual([
      'vercel link --scope <scope> --non-interactive --token VERCEL_TOKEN --yes',
      'vercel env pull --non-interactive --token VERCEL_TOKEN --yes',
    ]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('repeats --scope in the not_linked link suggestion', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // Suspected bug: the suggestion adds `--scope <scope>` and keeps the
    // user's own `--scope`.
    // https://github.com/vercel/vercel-internal/issues/2260
    const { team } = await login();
    const cwd = tmpDir();

    // The fixture adds `--scope <team slug>`.
    const r = await cli.run(['env', 'pull', '--non-interactive'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload.reason).toBe('not_linked');
    expect(payload.next.map(n => withoutFixtureFlags(n.command))[0]).toBe(
      `vercel link --scope <scope> --non-interactive --token VERCEL_TOKEN --scope ${team.slug} --yes`
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('suggests --deployment when --id was used', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();

    const r = await cli.run(
      ['env', 'pull', '--id', 'dpl_same', '--yes', '--non-interactive'],
      { cwd, scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload.reason).toBe('not_linked');
    const commands = payload.next.map(n => n.command);
    expect(commands).toContainEqual(
      expect.stringMatching(/^vercel env pull --deployment dpl_same /)
    );
    for (const command of commands) {
      expect(command).not.toMatch(/--id\b/);
    }
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('errors without prompting when there is no TTY', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('env-pull-no-tty');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['env', 'pull'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(NOT_LINKED);
    expect(r.stderr).not.toContain('Which project?');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('errors without prompting under --yes with a TTY', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('env-pull-yes');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['env', 'pull', '--yes'], { cwd, terminal: true });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(NOT_LINKED);
    expect(r.stderr).not.toContain('Which project?');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('links the folder inline with a TTY and pulls in the same run', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const name = uniqueName('env-pull-inline');
    const { team, project } = await login({ project: { name } });
    await seedEnv(api, project.id, {
      key: 'SPECIAL_FLAG',
      value: '1',
      target: ['development'],
    });
    const cwd = projectDir(tmpDir(), name);

    // A single team auto-selects, so the first prompt is the project picker.
    const r = await cli.interact(
      ['env', 'pull'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?', { timeoutMs: 30_000 });
        await session.waitFor(`${name} (folder name)`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Linked          ${team.slug}/${name}`);
    expect(r.stderr).toContain(
      'Downloading `development` environment variables for'
    );
    expect(r.stderr).toContain('Created         .env.local file');
    // `env pull` downloads the variables itself, so linking doesn't offer to.
    expect(r.stderr).not.toContain(
      'Pull development environment variables into .env.local?'
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([
      '.env.local',
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
    ]);
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    expect(readFileSync(join(cwd, '.env.local'), 'utf8')).toContain(
      'SPECIAL_FLAG="1"'
    );
  });
});

describe('env pull with a --scope that does not own the linked project', () => {
  test('stops and writes no file', async ({ login, cli, api, tmpDir }) => {
    const {
      team,
      project,
      teams: [other],
    } = await login({
      // A user-wide token, so the user can use both teams.
      token: 'user',
      teams: [{ prefix: 'other' }],
      project: { name: uniqueName('env-conflict') },
    });
    await seedEnv(api, project.id, {
      key: 'LINKED_ONLY',
      value: 'a',
      target: ['development'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['env', 'pull', '--scope', other.slug], { cwd });

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Can't run vercel env pull without a project. --scope selects ${other.slug}, and the project of this directory (${project.name} in ${team.slug}) is not in ${other.slug}. Add --project.`
    );
    expect(envRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).not.toContain('.env.local');
  });
});
