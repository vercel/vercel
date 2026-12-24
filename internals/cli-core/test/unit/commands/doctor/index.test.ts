import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import { mkdirp, outputJSON, writeFile } from 'fs-extra';
import semver from 'semver';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam, useTeams } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { gitStarts, started } from '../../../helpers/child-process-starts';
import doctor from '../../../../src/commands/doctor';
import pkg from '../../../../src/util/pkg';
import chars from '../../../../src/util/output/chars';
import { quoteShellArg } from '../../../../src/util/pagination';
import { CURL_INSTALL_COMMAND } from '../../../../src/util/native-self-update';
import { getVersionContext } from '../../../../src/util/version-context';
import { fetchDistTags } from '../../../../src/util/get-latest-version/fetch-dist-tags.cjs';
import { getStatusReport } from '../../../../src/commands/health/statuspage';
import { introspectToken } from '../../../../src/util/introspect-token';
import { SUBCOMMANDS_WITHOUT_TOKEN } from '../../../../src/util/subcommands-without-token';
import { findPathInstalls } from '../../../../src/commands/doctor/installs';

vi.mock('node:child_process', async importOriginal => {
  const { recordStarts } = await import(
    '../../../helpers/child-process-starts'
  );
  return recordStarts(
    await importOriginal<typeof import('node:child_process')>()
  );
});

vi.mock('../../../../src/util/version-context', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/util/version-context')
  >()),
  getVersionContext: vi.fn(),
}));

vi.mock('../../../../src/util/get-latest-version/fetch-dist-tags.cjs', () => ({
  fetchDistTags: vi.fn(),
}));

vi.mock('../../../../src/commands/doctor/installs', () => ({
  findPathInstalls: vi.fn(),
}));

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

vi.mock('../../../../src/commands/health/statuspage', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/commands/health/statuspage')
  >()),
  getStatusReport: vi.fn(),
}));

const getVersionContextMock = vi.mocked(getVersionContext);
const fetchDistTagsMock = vi.mocked(fetchDistTags);
const getStatusReportMock = vi.mocked(getStatusReport);
const introspectTokenMock = vi.mocked(introspectToken);
const findPathInstallsMock = vi.mocked(findPathInstalls);

const NPM_PATH = '/usr/local/bin/vercel';
const INSTALLER_PATH = '/home/me/.local/bin/vercel';

const originalReauthenticate = client.reauthenticate;
/** The status dot, which is `o` on Windows. */
const DOT = chars.dot;

const npmInstall = {
  version: pkg.version,
  runtime: 'node',
  manager: 'package-manager',
  canSwitchVersions: false,
  packageManager: 'npm',
  packageManagerAssumed: false,
  global: true,
  upgradeCommand: 'npm i -g vercel@latest',
} as const;

const unsupportedInstall = {
  version: pkg.version,
  runtime: 'node',
  manager: 'package-manager',
  canSwitchVersions: false,
  packageManager: undefined,
  packageManagerAssumed: false,
  global: undefined,
  upgradeCommand: undefined,
  upgradeError: new Error('unsupported'),
} as const;

function statusReport(
  overrides: Partial<Awaited<ReturnType<typeof getStatusReport>>> = {}
) {
  return {
    page: { name: 'Vercel', url: '', updatedAt: '' },
    status: { indicator: 'none', description: 'All Systems Operational' },
    components: [],
    incidents: [],
    scheduledMaintenances: [],
    since: '',
    ...overrides,
  };
}

/** A linked project in a fresh directory, with the API answering for it. */
async function useLinkedProject(orgId: string) {
  const cwd = setupTmpDir();
  await outputJSON(join(cwd, '.vercel', 'project.json'), {
    orgId,
    projectId: defaultProject.id,
  });
  useProject({ ...defaultProject, accountId: orgId });
  client.cwd = cwd;
  return cwd;
}

function useHealthySetup() {
  const user = useUser();
  const team = useTeam();
  client.config.currentTeam = team.id;
  return { user, team };
}

/** The table row for a check, with whitespace collapsed. */
function row(label: string): string {
  const line = client.stdout
    .getFullOutput()
    .split('\n')
    .find(l => l.trimStart().startsWith(`${label} `));
  return (line ?? '').trim().replace(/\s+/g, ' ');
}

beforeEach(() => {
  vi.clearAllMocks();
  started.length = 0;
  getVersionContextMock.mockResolvedValue(npmInstall);
  fetchDistTagsMock.mockResolvedValue({ latest: pkg.version });
  getStatusReportMock.mockResolvedValue(statusReport());
  // A rejected login is introspected to tell an app token from a bad one.
  introspectTokenMock.mockResolvedValue({ active: false });
  findPathInstallsMock.mockResolvedValue([
    { path: NPM_PATH, version: pkg.version, installer: false },
  ]);
  vi.stubEnv('VERCEL_ORG_ID', '');
  vi.stubEnv('VERCEL_PROJECT_ID', '');
});

afterEach(() => {
  client.reauthenticate = originalReauthenticate;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  introspectTokenMock.mockReset();
});

describe('doctor', () => {
  it('reports every check as OK for a healthy setup', async () => {
    const { user, team } = useHealthySetup();
    const cwd = await useLinkedProject(team.id);
    await writeFile(join(cwd, 'vercel.json'), '{"cleanUrls": true}');
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Check')).toBe('Check Status Details');
    expect(row('CLI version')).toBe(
      `CLI version ${DOT} OK ${pkg.version} (latest)`
    );
    expect(row('CLI install')).toBe(`CLI install ${DOT} OK Global npm install`);
    expect(row('Installs on PATH')).toBe(`Installs on PATH ${DOT} OK Only one`);
    expect(client.stdout.getFullOutput()).toContain(
      `${pkg.version} at ${NPM_PATH}`
    );
    expect(row('Login')).toBe(`Login ${DOT} OK ${user.username} (saved login)`);
    expect(row('Team')).toBe(`Team ${DOT} OK ${team.slug}`);
    expect(row('Project')).toBe(`Project ${DOT} OK ${defaultProject.name}`);
    expect(row('vercel.json')).toBe(
      `vercel.json ${DOT} OK vercel.json is valid`
    );
    expect(row('Vercel status')).toBe(
      `Vercel status ${DOT} OK No active incidents`
    );

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('No problems found.');
    expect(stderr).not.toContain('Next steps');
  });

  it('reports a missing login without a request or a prompt', async () => {
    client.authConfig = { skipWrite: true };
    const cwd = setupTmpDir();
    client.cwd = cwd;
    const fetchSpy = vi.spyOn(client, 'fetch');
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(row('Login')).toBe(`Login ${DOT} Failed Not logged in`);
    expect(row('Team')).toBe(`Team ${DOT} Skipped Needs a login`);
    expect(row('Project')).toBe(
      `Project ${DOT} Warning This folder isn't linked`
    );

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('1 failed, 1 warning, 1 skipped.');
    // The required fix comes first.
    expect(stderr).toContain(
      'Next steps:\n  Log in to Vercel:\n    vercel login\n\n  Link it to a project:\n    vercel link\n'
    );
  });

  it('keeps the directory and team options in suggested commands', async () => {
    client.authConfig = { skipWrite: true };
    const cwd = setupTmpDir();
    client.cwd = cwd;
    client.setArgv(
      'doctor',
      '--cwd',
      cwd,
      '-S',
      'acme',
      '--no-color',
      '--debug'
    );

    expect(await doctor(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `    vercel login --cwd ${quoteShellArg(cwd)} --scope acme\n`
    );
    expect(stderr).toContain(
      `    vercel link --cwd ${quoteShellArg(cwd)} --scope acme\n`
    );
    expect(stderr).not.toContain('--no-color');
  });

  it('skips the project lookup without a login, but names the link', async () => {
    client.authConfig = { skipWrite: true };
    await useLinkedProject('team_dummy');
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    const out = client.stdout.getFullOutput();
    expect(row('Project')).toBe(`Project ${DOT} Skipped Needs a login`);
    expect(out).toContain(`Linked to ${defaultProject.id}`);
  });

  it('reports a saved login that was revoked', async () => {
    client.scenario.get('/v2/user', (_req, res) => {
      res.statusCode = 403;
      res.json({ error: { code: 'forbidden', invalidToken: true } });
    });
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Login')).toBe(
      `Login ${DOT} Failed Your saved login expired or was revoked`
    );
    expect(client.stderr.getFullOutput()).toContain(
      '  Log in again:\n    vercel login\n'
    );
  });

  it('names VERCEL_TOKEN when that token is rejected', async () => {
    client.authConfig = {
      token: 'bad',
      skipWrite: true,
      tokenSource: 'env',
    };
    client.scenario.get('/v2/user', (_req, res) => {
      res.statusCode = 403;
      res.json({ error: { code: 'forbidden', invalidToken: true } });
    });
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Login')).toBe(
      `Login ${DOT} Failed The token from VERCEL_TOKEN isn't valid`
    );
    expect(client.stderr.getFullOutput()).not.toContain('vercel login');
  });

  describe('--scope', () => {
    it('reports the team --scope names instead of the saved team', async () => {
      useUser();
      const saved = createTeam();
      const [team] = useTeams() as { id: string; slug: string }[];
      client.config.currentTeam = saved.id;
      client.cwd = setupTmpDir();
      client.setArgv('doctor', '--scope', team.slug);

      expect(await doctor(client)).toBe(0);

      expect(row('Team')).toBe(`Team ${DOT} OK ${team.slug}`);
    });

    it('uses the scope from vercel.json', async () => {
      useUser();
      const [team] = useTeams() as { id: string; slug: string }[];
      client.localConfig = { scope: team.slug };
      client.cwd = setupTmpDir();
      client.setArgv('doctor');

      expect(await doctor(client)).toBe(0);

      expect(row('Team')).toBe(`Team ${DOT} OK ${team.slug}`);
    });

    it('reports a --scope that names no team', async () => {
      useUser();
      useTeams();
      client.scenario.get('/teams/nope', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });
      client.cwd = setupTmpDir();
      client.setArgv('doctor', '--scope', 'nope');

      expect(await doctor(client)).toBe(0);

      expect(row('Login')).toMatch(new RegExp(`^Login ${DOT} OK `));
      expect(row('Team')).toBe(`Team ${DOT} Failed Can't find team nope`);
      // Repeating the same --scope would fail again.
      expect(client.stderr.getFullOutput()).toContain(
        '  See the teams you can use:\n    vercel teams list\n'
      );
    });

    describe('with an app token', () => {
      function useAppToken(team: { id: string; slug: string }) {
        client.scenario.get('/v2/user', (_req, res) => {
          res.status(403).json({ error: { message: 'forbidden' } });
        });
        introspectTokenMock.mockResolvedValue({
          active: true,
          client_id: 'app_dummy',
          client_name: 'Dummy App',
          team: { id: team.id, slug: team.slug },
        });
      }

      it("accepts --scope naming the token's own team", async () => {
        const [team] = useTeams() as { id: string; slug: string }[];
        useAppToken(team);
        client.cwd = setupTmpDir();
        client.setArgv('doctor', '--scope', team.slug);

        expect(await doctor(client)).toBe(0);

        expect(row('Login')).toBe(`Login ${DOT} OK Dummy App (saved login)`);
        expect(row('Team')).toBe(`Team ${DOT} OK ${team.slug}`);
      });

      it('reports --scope naming another team as a team problem', async () => {
        const [team] = useTeams() as { id: string; slug: string }[];
        useAppToken(team);
        client.cwd = setupTmpDir();
        client.setArgv('doctor', '--scope', 'other-team');

        expect(await doctor(client)).toBe(0);

        expect(row('Login')).toBe(`Login ${DOT} OK Dummy App (saved login)`);
        expect(row('Team')).toBe(
          `Team ${DOT} Failed This app token only works in its own team, not other-team`
        );
        expect(client.stderr.getFullOutput()).not.toContain('teams list');
      });
    });

    it('reports a revoked login instead of stopping', async () => {
      client.scenario.get('/v2/user', (_req, res) => {
        res.statusCode = 403;
        res.json({ error: { code: 'forbidden', invalidToken: true } });
      });
      client.cwd = setupTmpDir();
      client.setArgv('doctor', '--scope', 'acme');

      expect(await doctor(client)).toBe(0);

      expect(row('Login')).toBe(
        `Login ${DOT} Failed Your saved login expired or was revoked`
      );
      expect(row('Team')).toBe(`Team ${DOT} Skipped Needs a login`);
    });
  });

  it('reports a current team the user lost access to', async () => {
    useUser();
    const [team] = useTeams(undefined, { failNoAccess: true }) as {
      id: string;
    }[];
    client.config.currentTeam = team.id;
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Login')).toMatch(new RegExp(`^Login ${DOT} OK `));
    expect(row('Team')).toBe(
      `Team ${DOT} Failed You can't access your current team`
    );
    expect(client.stderr.getFullOutput()).toContain(
      '  Choose another team:\n    vercel teams switch\n'
    );
  });

  it('reports a team that needs SAML instead of starting a login', async () => {
    useUser();
    client.config.currentTeam = 'team_saml';
    client.scenario.get('/teams/team_saml', (_req, res) => {
      res.status(403).json({
        error: {
          message: 'Re-authentication required',
          saml: true,
          teamId: 'team_saml',
          scope: 'acme',
          enforced: true,
        },
      });
    });
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Team')).toBe(
      `Team ${DOT} Failed Your team needs you to log in again`
    );
    expect(client.stdout.getFullOutput()).toContain('acme requires SAML');
    expect(client.stderr.getFullOutput()).not.toContain('re-authenticate');
  });

  it('warns when an agent run has no team', async () => {
    // One team and a personal account, so the run can't pick either.
    useUser();
    useTeams();
    client.ignoresSavedTeam = true;
    client.config.currentTeam = '';
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Team')).toBe(
      `Team ${DOT} Warning No team chosen for this agent run`
    );
    expect(client.stdout.getFullOutput()).toContain(
      'Pass --scope <TEAM> with each command'
    );
  });

  describe('repository discovery', () => {
    it('starts no Git process in a folder with no link', async () => {
      client.authConfig = { skipWrite: true };
      const cwd = setupTmpDir();
      await mkdirp(join(cwd, '.git'));
      client.cwd = cwd;
      client.setArgv('doctor');

      expect(await doctor(client)).toBe(0);

      expect(gitStarts()).toEqual([]);
      expect(row('Project')).toBe(
        `Project ${DOT} Warning This folder isn't linked`
      );
    });

    it('starts no Git process with a login', async () => {
      useHealthySetup();
      const cwd = setupTmpDir();
      await mkdirp(join(cwd, '.git'));
      client.cwd = cwd;
      client.setArgv('doctor');

      expect(await doctor(client)).toBe(0);

      expect(gitStarts()).toEqual([]);
      expect(row('Project')).toBe(
        `Project ${DOT} Warning This folder isn't linked`
      );
    });

    it('starts no Git process when an agent run chooses its team', async () => {
      // One team and a personal account, so the run reads the link to choose.
      // It reads the link only when VERCEL_ORG_ID is not set.
      vi.stubEnv('VERCEL_ORG_ID', undefined);
      useUser();
      useTeams();
      client.ignoresSavedTeam = true;
      client.config.currentTeam = '';
      const cwd = setupTmpDir();
      await mkdirp(join(cwd, '.git'));
      client.cwd = cwd;
      client.setArgv('doctor');

      expect(await doctor(client)).toBe(0);

      expect(gitStarts()).toEqual([]);
      expect(row('Team')).toBe(
        `Team ${DOT} Warning No team chosen for this agent run`
      );
    });

    it('reads the repository link of a Git worktree', async () => {
      const { team } = useHealthySetup();
      const worktree = setupTmpDir();
      // A worktree has a pointer file where a checkout has its `.git` folder.
      await writeFile(
        join(worktree, '.git'),
        'gitdir: /repo/.git/worktrees/feature\n'
      );
      await outputJSON(join(worktree, '.vercel', 'repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: defaultProject.id,
            name: defaultProject.name,
            directory: 'apps/web',
            orgId: team.id,
          },
        ],
      });
      useProject({ ...defaultProject, accountId: team.id });
      const cwd = join(worktree, 'apps', 'web');
      await mkdirp(cwd);
      client.cwd = cwd;
      client.setArgv('doctor');

      expect(await doctor(client)).toBe(0);

      expect(gitStarts()).toEqual([]);
      expect(row('Project')).toBe(`Project ${DOT} OK ${defaultProject.name}`);
    });
  });

  it('reports a linked project that no longer exists', async () => {
    const { team } = useHealthySetup();
    const cwd = setupTmpDir();
    await outputJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'prj_gone',
    });
    client.scenario.get('/v9/projects/prj_gone', (_req, res) => {
      res.statusCode = 404;
      res.json({ error: { code: 'not_found' } });
    });
    client.cwd = cwd;
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Project')).toBe(`Project ${DOT} Failed Can't find prj_gone`);
    expect(client.stderr.getFullOutput()).toContain(
      '  Link this folder again:\n    vercel link\n'
    );
  });

  it('reports VERCEL_ORG_ID set without VERCEL_PROJECT_ID', async () => {
    useHealthySetup();
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    client.cwd = setupTmpDir();
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Project')).toBe(
      `Project ${DOT} Failed Can't read the project link`
    );
    expect(client.stdout.getFullOutput()).toContain(
      'VERCEL_ORG_ID is set without VERCEL_PROJECT_ID. Set both or neither'
    );
  });

  it('shows the error in vercel.json', async () => {
    const { team } = useHealthySetup();
    const cwd = await useLinkedProject(team.id);
    await writeFile(join(cwd, 'vercel.json'), '{"cleanUrls": "yes"}');
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('vercel.json')).toBe(
      `vercel.json ${DOT} Failed vercel.json has an error`
    );
    const out = client.stdout.getFullOutput();
    expect(out).toContain('cleanUrls');
    expect(out).not.toContain('Invalid vercel.json');
  });

  it('suggests vercel upgrade when a newer version is out', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    const latest = semver.inc(pkg.version, 'major')!;
    fetchDistTagsMock.mockResolvedValue({ latest });
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('CLI version')).toBe(
      `CLI version ${DOT} Warning ${latest} is available`
    );
    expect(client.stdout.getFullOutput()).toContain(`You have ${pkg.version}`);
    expect(client.stderr.getFullOutput()).toContain(
      `  Upgrade to ${latest}:\n    vercel upgrade\n`
    );
  });

  it('flags an install that vercel upgrade cannot update', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    getVersionContextMock.mockResolvedValue(unsupportedInstall);
    fetchDistTagsMock.mockResolvedValue({
      latest: semver.inc(pkg.version, 'major')!,
    });
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('CLI install')).toBe(
      `CLI install ${DOT} Warning \`vercel upgrade\` can't update this install`
    );
    expect(client.stdout.getFullOutput()).toContain('Runs from ');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(CURL_INSTALL_COMMAND);
    // `vercel upgrade` would fail on this install, so it's not suggested.
    expect(stderr).not.toContain('vercel upgrade\n');
  });

  it('suggests the installer when no install on PATH is the installer', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    getVersionContextMock.mockResolvedValue(unsupportedInstall);
    findPathInstallsMock.mockResolvedValue([
      { path: NPM_PATH, version: '59.17.0', installer: false },
      { path: '/opt/shim/vercel', version: null, installer: false },
    ]);
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Installs on PATH')).toBe(
      `Installs on PATH ${DOT} Warning 2 installs, so \`vercel\` runs the first one`
    );
    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain(`59.17.0 at ${NPM_PATH}`);
    expect(stdout).toContain('Unknown version at /opt/shim/vercel');
    expect(stdout).not.toContain('Remove ');
    // Shown once, though both install checks suggest it.
    expect(
      client.stderr.getFullOutput().split(CURL_INSTALL_COMMAND)
    ).toHaveLength(2);
  });

  it('says which copy to remove when the installer runs later on PATH', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    getVersionContextMock.mockResolvedValue(unsupportedInstall);
    findPathInstallsMock.mockResolvedValue([
      { path: NPM_PATH, version: '59.17.0', installer: false },
      { path: INSTALLER_PATH, version: pkg.version, installer: true },
      { path: '/opt/shim/vercel', version: null, installer: false },
    ]);
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain(`${pkg.version} at ${INSTALLER_PATH}`);
    expect(stdout).toContain(
      `Remove ${NPM_PATH} so \`vercel\` runs the installer's copy`
    );
    // Reinstalling wouldn't change which copy runs, so neither install check
    // suggests it.
    expect(client.stderr.getFullOutput()).not.toContain(CURL_INSTALL_COMMAND);
  });

  it('counts every copy ahead of the installer', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    findPathInstallsMock.mockResolvedValue([
      { path: NPM_PATH, version: '59.17.0', installer: false },
      { path: '/opt/shim/vercel', version: null, installer: false },
      { path: INSTALLER_PATH, version: pkg.version, installer: true },
    ]);
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      "Remove the 2 installs before the installer's copy so `vercel` runs it"
    );
  });

  it('lists the installs in JSON', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    findPathInstallsMock.mockResolvedValue([
      { path: NPM_PATH, version: '59.17.0', installer: false },
      { path: INSTALLER_PATH, version: pkg.version, installer: true },
    ]);
    client.stdout.isTTY = false;
    client.setArgv('doctor', '--json');

    expect(await doctor(client)).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    const installs = result.checks.find(
      (c: { id: string }) => c.id === 'installs_on_path'
    );
    expect(installs).toEqual({
      id: 'installs_on_path',
      status: 'warning',
      message: '2 installs, so `vercel` runs the first one',
      next: [],
      data: {
        installs: [
          { path: NPM_PATH, version: '59.17.0', method: null },
          { path: INSTALLER_PATH, version: pkg.version, method: 'installer' },
        ],
        aheadOfInstaller: [NPM_PATH],
      },
    });
  });

  it('suggests no reinstall when the installer runs first', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    getVersionContextMock.mockResolvedValue({
      version: pkg.version,
      runtime: 'native',
      manager: 'installer',
      canSwitchVersions: true,
      installRoot: '/home/me/.vercel',
      track: 'production',
      slot: 'a',
      activeVersion: pkg.version,
      pendingProduction: undefined,
      prBuild: undefined,
    });
    findPathInstallsMock.mockResolvedValue([
      { path: INSTALLER_PATH, version: pkg.version, installer: true },
      { path: NPM_PATH, version: '59.17.0', installer: false },
    ]);
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Installs on PATH')).toBe(
      `Installs on PATH ${DOT} Warning 2 installs, so \`vercel\` runs the first one`
    );
    expect(client.stderr.getFullOutput()).not.toContain(CURL_INSTALL_COMMAND);
  });

  it('skips the installs check when PATH cannot be read', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    findPathInstallsMock.mockRejectedValue(new Error('EACCES'));
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Installs on PATH')).toBe(
      `Installs on PATH ${DOT} Skipped Couldn't look for installs on PATH`
    );
  });

  it('skips the version check when the registry is unreachable', async () => {
    useHealthySetup();
    client.cwd = setupTmpDir();
    fetchDistTagsMock.mockResolvedValue(undefined);
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('CLI version')).toBe(
      `CLI version ${DOT} Skipped ${pkg.version} (couldn't check for a newer version)`
    );
  });

  it('warns about active incidents', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    getStatusReportMock.mockResolvedValue(
      statusReport({
        status: { indicator: 'major', description: 'Partial System Outage' },
        incidents: [
          {
            id: 'inc_1',
            name: 'Increased build failures',
            status: 'investigating',
            impact: 'major',
            startedAt: '',
            resolvedAt: null,
            url: 'https://www.vercel-status.com/incidents/inc_1',
            components: [],
            updates: [],
          },
        ],
      })
    );
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Vercel status')).toBe(
      `Vercel status ${DOT} Warning 1 active incident`
    );
    expect(client.stdout.getFullOutput()).toContain('Increased build failures');
    expect(client.stderr.getFullOutput()).toContain(
      '  See the details:\n    vercel health\n'
    );
  });

  it('skips the status check when the status page is unreachable', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    getStatusReportMock.mockRejectedValue(new Error('offline'));
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('Vercel status')).toBe(
      `Vercel status ${DOT} Skipped Couldn't reach www.vercel-status.com`
    );
  });

  it('skips a check group that throws instead of failing the run', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    fetchDistTagsMock.mockRejectedValue(new Error('boom'));
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    expect(row('CLI version')).toBe(
      `CLI version ${DOT} Skipped Couldn't run this check`
    );
    expect(row('CLI install')).toBe(
      `CLI install ${DOT} Skipped Couldn't run this check`
    );
    expect(row('Team')).toBe(`Team ${DOT} OK ${team.slug}`);
  });

  it.each([
    ['a non-TTY', false],
    ['a TTY', true],
  ])('keeps a forged project ID from adding rows on %s stdout', async (_, tty) => {
    client.authConfig = { skipWrite: true };
    const cwd = setupTmpDir();
    await outputJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_x\nLogin\tOK\tforged\u001b[2K',
    });
    client.cwd = cwd;
    client.stdout.isTTY = tty;
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    const out = client.stdout.getFullOutput();
    expect(out).not.toMatch(/^\s*Login\s+OK/m);
    expect(out).not.toContain('\u001b');
    expect(out).toContain('Linked to prj_x\\nLoginOKforged');
  });

  it('writes tab-separated rows to a non-TTY stdout', async () => {
    const { team } = useHealthySetup();
    await useLinkedProject(team.id);
    client.stdout.isTTY = false;
    client.setArgv('doctor');

    expect(await doctor(client)).toBe(0);

    const lines = client.stdout.getFullOutput().trim().split('\n');
    expect(lines[0]).toBe('Check\tStatus\tDetails');
    expect(lines).toContain(`Team\tOK\t${team.slug}`);
    expect(lines.slice(1).map(line => line.split('\t')[1])).toEqual([
      'OK',
      'OK',
      'OK',
      'OK',
      'OK',
      'OK',
      'OK',
      'OK',
    ]);
  });

  it('prints one JSON document with --json', async () => {
    const { user, team } = useHealthySetup();
    await useLinkedProject(team.id);
    client.stdout.isTTY = false;
    client.setArgv('doctor', '--json');

    expect(await doctor(client)).toBe(0);

    const out = client.stdout.getFullOutput();
    expect(out.trim().split('\n')).toHaveLength(1);
    const result = JSON.parse(out);
    expect(result.checks.map((c: { id: string }) => c.id)).toEqual([
      'cli_version',
      'cli_install',
      'installs_on_path',
      'login',
      'team',
      'project',
      'vercel_json',
      'vercel_status',
    ]);
    expect(result.summary).toEqual({
      ok: 8,
      warning: 0,
      failed: 0,
      skipped: 0,
    });
    const login = result.checks.find((c: { id: string }) => c.id === 'login');
    expect(login).toEqual({
      id: 'login',
      status: 'ok',
      message: `${user.username} (saved login)`,
      next: [],
      data: {
        loggedIn: true,
        username: user.username,
        app: null,
        source: 'saved login',
      },
    });
    expect(client.stderr.getFullOutput()).not.toContain('Checking');
  });

  it('includes argv for each next command in JSON', async () => {
    client.authConfig = { skipWrite: true };
    client.cwd = setupTmpDir();
    client.setArgv('doctor', '--json');

    expect(await doctor(client)).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    const login = result.checks.find((c: { id: string }) => c.id === 'login');
    expect(login.status).toBe('failed');
    expect(login.next).toEqual([
      { command: 'vercel login', argv: ['vercel', 'login'] },
    ]);
    expect(result.summary.failed).toBe(1);
  });

  it('rejects arguments with a usage error', async () => {
    client.setArgv('doctor', 'extra');

    expect(await doctor(client)).toBe(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Unexpected argument extra. vercel doctor takes no arguments.'
    );
    expect(getVersionContextMock).not.toHaveBeenCalled();
  });

  it('runs as dr without a login', async () => {
    client.authConfig = { skipWrite: true };
    client.cwd = setupTmpDir();
    const fetchSpy = vi.spyOn(client, 'fetch');
    client.setArgv('dr');

    expect(await doctor(client)).toBe(0);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(row('Login')).toBe(`Login ${DOT} Failed Not logged in`);
    expect(SUBCOMMANDS_WITHOUT_TOKEN).toContain('dr');
  });

  it('rejects arguments after dr with a usage error', async () => {
    client.setArgv('dr', 'extra');

    expect(await doctor(client)).toBe(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Unexpected argument extra. vercel doctor takes no arguments.'
    );
    expect(getVersionContextMock).not.toHaveBeenCalled();
  });

  it('tracks the --json flag', async () => {
    client.authConfig = { skipWrite: true };
    client.cwd = setupTmpDir();
    client.setArgv('doctor', '--json');

    await doctor(client);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:json', value: 'TRUE' },
      { key: 'output:check:cli_version', value: 'ok' },
      { key: 'output:check:cli_install', value: 'ok' },
      { key: 'output:check:installs_on_path', value: 'ok' },
      { key: 'output:check:login', value: 'failed' },
      { key: 'output:check:team', value: 'skipped' },
      { key: 'output:check:project', value: 'warning' },
      { key: 'output:check:vercel_json', value: 'ok' },
      { key: 'output:check:vercel_status', value: 'ok' },
      { key: 'output:installs_on_path', value: '1' },
      { key: 'output:installer_on_path', value: 'none' },
    ]);
  });

  it('tracks where the installer is among the installs on PATH', async () => {
    client.authConfig = { skipWrite: true };
    client.cwd = setupTmpDir();
    findPathInstallsMock.mockResolvedValue([
      { path: NPM_PATH, version: '59.17.0', installer: false },
      { path: INSTALLER_PATH, version: pkg.version, installer: true },
      { path: '/opt/shim/vercel', version: null, installer: false },
    ]);
    client.setArgv('doctor');

    await doctor(client);

    const events = client.telemetryEventStore.readonlyEvents.map(
      ({ key, value }) => [key, value]
    );
    expect(events).toContainEqual(['output:check:installs_on_path', 'warning']);
    expect(events).toContainEqual(['output:installs_on_path', '3']);
    expect(events).toContainEqual(['output:installer_on_path', 'later']);
    // Paths and versions stay out of telemetry.
    expect(JSON.stringify(events)).not.toContain(NPM_PATH);
    expect(JSON.stringify(events)).not.toContain('59.17.0');
  });

  it('tracks no install counts when PATH cannot be read', async () => {
    client.authConfig = { skipWrite: true };
    client.cwd = setupTmpDir();
    findPathInstallsMock.mockRejectedValue(new Error('EACCES'));
    client.setArgv('doctor');

    await doctor(client);

    const keys = client.telemetryEventStore.readonlyEvents.map(e => e.key);
    expect(keys).toContain('output:check:installs_on_path');
    expect(keys).not.toContain('output:installs_on_path');
  });
});
