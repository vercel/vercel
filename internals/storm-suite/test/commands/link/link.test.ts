import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { readLink } from '../../../src/project-link.ts';
import { expect, test } from '../../../src/test.ts';
import { seedEnv } from '../env/setup.ts';
import { expectLinked, projectDir, readText } from './setup.ts';

function readOidcPayload(cwd: string): {
  project: string;
  project_id: string;
} {
  const envLocal = readFileSync(join(cwd, '.env.local'), 'utf8');
  const token = envLocal.match(/VERCEL_OIDC_TOKEN="([^"]+)"/)?.[1];
  const payload = token?.split('.')[1];
  if (!payload) throw new Error(`no VERCEL_OIDC_TOKEN in .env.local`);
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function countUserRequests(
  requests: readonly { method: string; url: string }[]
) {
  return requests.filter(
    q =>
      q.method === 'GET' && new URL(q.url, 'http://x').pathname === '/v2/user'
  ).length;
}

describe('link', () => {
  // https://github.com/vercel/vercel/issues/15827
  test('link --project <id> to <base>-portal pulls the OIDC token for <base>-portal', async ({
    login,
    cli,
    seed,
    tmpDir,
  }) => {
    const { team } = await login();
    const base = uniqueName('cov');
    await seed.project({ team, name: base });
    const portal = await seed.project({ team, name: `${base}-portal` });
    const cwd = tmpDir();

    const r = await cli.run(['link', '--yes', '--project', portal.id], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`for ${portal.name}`);
    expect(r.stderr).not.toMatch(new RegExp(`for ${base}\\n`));

    const link = readLink(cwd);
    expect(link?.projectId).toBe(portal.id);
    expect(link?.projectName).toBe(portal.name);

    const oidc = readOidcPayload(cwd);
    expect(oidc.project).toBe(portal.name);
    expect(oidc.project_id).toBe(portal.id);
  });

  // https://github.com/vercel/vercel/issues/15827
  test('link --project <name> to <base>-portal pulls the OIDC token for <base>-portal', async ({
    login,
    cli,
    seed,
    tmpDir,
  }) => {
    const { team } = await login();
    const base = uniqueName('cov');
    await seed.project({ team, name: base });
    const portal = await seed.project({ team, name: `${base}-portal` });
    const cwd = tmpDir();

    const r = await cli.run(['link', '--yes', '--project', portal.name], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`for ${portal.name}`);
    expect(r.stderr).not.toMatch(new RegExp(`for ${base}\\n`));

    const link = readLink(cwd);
    expect(link?.projectId).toBe(portal.id);
    expect(link?.projectName).toBe(portal.name);

    const oidc = readOidcPayload(cwd);
    expect(oidc.project).toBe(portal.name);
    expect(oidc.project_id).toBe(portal.id);
  });

  // https://github.com/vercel/vercel/issues/15068
  test('link --yes --scope <team> under CLAUDECODE=1 links instead of asking for --scope', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('agent') },
    });
    const cwd = tmpDir();

    const r = await cli.run(
      ['link', '--yes', '--project', project.name, '--scope', team.slug],
      { cwd, scope: null, env: { CLAUDECODE: '1' } }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('missing_scope');

    const link = readLink(cwd);
    expect(link?.orgId).toBe(team.id);
    expect(link?.projectId).toBe(project.id);
  });

  // https://github.com/vercel/vercel/issues/15125
  test('link --non-interactive with --scope requests /v2/user once', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('req') },
    });
    const cwd = tmpDir();

    const r = await cli.run(
      ['link', '--yes', '--project', project.name, '--non-interactive'],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(countUserRequests(r.requests)).toBe(1);
  });

  // https://github.com/vercel/vercel/issues/15125
  test('link with --scope under CLAUDECODE=1 requests /v2/user once', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('req') },
    });
    const cwd = tmpDir();

    const r = await cli.run(['link', '--yes', '--project', project.name], {
      cwd,
      env: { CLAUDECODE: '1' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(countUserRequests(r.requests)).toBe(1);
  });

  // https://github.com/vercel/vercel/issues/15062
  test('link --scope <slug> targets the team when the username equals the team slug', async ({
    seed,
    cli,
    tmpDir,
  }) => {
    const slug = uniqueName('same');
    const user = await seed.user({ username: slug, team: { slug } });
    const team = user.defaultTeam;
    const project = await seed.project({ team, name: `proj-${slug}` });
    const token = await seed.token({ user, team });
    cli.actAs({ token, team });
    const cwd = tmpDir();

    const r = await cli.run(
      ['link', '--yes', '--project', project.name, '--scope', slug],
      { cwd, scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(0);

    const link = readLink(cwd);
    expect(link?.orgId).toBe(team.id);
    expect(link?.projectId).toBe(project.id);
  });
});

// After linking, `vercel link` refreshes `VERCEL_OIDC_TOKEN` in `.env.local`
// and nothing else (`refreshOidcTokenAfterLink` in src/commands/link/index.ts).
// Testserver issues a fake-signed token. The token for a project `link`
// creates is checked in create.test.ts.

describe('link refreshes the OIDC token', () => {
  test('writes only the OIDC token for an existing project', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const name = uniqueName('link-oidc');
    const { team, project } = await login({ project: { name } });
    await seedEnv(api, project.id, {
      key: 'NOT_PULLED',
      value: 'secret',
      target: ['development'],
    });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    // `.env.local` holds only the token, so NOT_PULLED isn't pulled.
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('keeps the other lines of an existing .env.local', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-oidc-keep');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name, {
      '.env.local':
        'LOCAL_ONLY=keep\nVERCEL_OIDC_TOKEN=stale-token\nTAIL=keep\n',
    });

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectLinked(
      cwd,
      { orgId: team.id, projectId: project.id, projectName: name },
      {
        envLocal: /^LOCAL_ONLY=keep\nVERCEL_OIDC_TOKEN="[^"\n]+"\nTAIL=keep\n$/,
      }
    );
    expect(readText(cwd, '.env.local')).not.toContain('stale-token');
  });

  test('still links when the refresh fails', async ({ login, cli, tmpDir }) => {
    const name = uniqueName('link-oidc-fail');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);
    // A directory where the file should be makes the write fail.
    mkdirSync(join(cwd, '.env.local'));

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('failed to refresh VERCEL_OIDC_TOKEN');
    // The failed write stops the refresh before it adds `.env*` to .gitignore.
    expect(listFiles(cwd)).toEqual([
      '.env.local/',
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
    ]);
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    expect(readText(cwd, '.gitignore')).toBe('.vercel\n');
  });
});
