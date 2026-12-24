import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import {
  expectLinked,
  OIDC_ONLY_ENV_LOCAL,
  parseActionRequired,
  projectDir,
  readText,
} from './setup.ts';

// How `ensureLink` (src/util/link/ensure-link.ts) and `setupAndLink` decide
// whether `vercel link` may proceed without a TTY: `--yes`, the
// `VERCEL_ORG_ID`/`VERCEL_PROJECT_ID` pair, or an error. The lane's stdin is
// closed, so the CLI never sees a TTY here.

describe('link without a TTY', () => {
  test('requires --yes', async ({ login, cli, tmpDir }) => {
    // Even for a folder-name match.
    const name = uniqueName('link-headless');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('requires confirmation');
    expect(r.stderr).toContain('--yes');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  // `inputProject` (src/util/input/input-project.ts): under --non-interactive
  // an existing folder-name match needs no confirmation, but creating does.
  test('links the folder-name match under --non-interactive without --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-agent-match');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--non-interactive'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('action_required');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('asks to confirm creating under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = projectDir(tmpDir(), uniqueName('link-agent-create'));

    const r = await cli.run(['link', '--non-interactive'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload.status).toBe('action_required');
    expect(payload.reason).toBe('confirmation_required');
    expect(payload.next.map(n => n.command).join('\n')).toContain('--yes');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('links to the VERCEL_ORG_ID and VERCEL_PROJECT_ID pair without --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-env-pair');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));
    // The env pair governs; an existing link file stays untouched.
    const before = { orgId: 'org_before', projectId: 'proj_before' };
    writeLink(cwd, before);

    const r = await cli.run(['link'], {
      cwd,
      scope: null,
      env: { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: project.id },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('VERCEL_ORG_ID and VERCEL_PROJECT_ID');
    expect(r.stderr).toContain(`${team.slug}/${name}`);
    expectApiWrites(r, []);
    expect(readLink(cwd)).toEqual(before);
    // No .vercel files are written, but the OIDC refresh still runs.
    expect(listFiles(cwd)).toEqual([
      '.env.local',
      '.gitignore',
      '.vercel/project.json',
    ]);
    expect(readText(cwd, '.gitignore')).toBe('.env*\n');
    expect(readText(cwd, '.env.local')).toMatch(OIDC_ONLY_ENV_LOCAL);
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('fails when the env pair names an unknown project', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(['link'], {
      cwd,
      scope: null,
      env: { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: 'prj_missing' },
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Project not found');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
