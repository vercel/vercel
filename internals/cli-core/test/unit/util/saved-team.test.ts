import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import {
  getGlobalPathConfig,
  writeAuthConfig,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import { client } from '../../mocks/client';
import { useUser } from '../../mocks/user';
import { createTeam, useTeam, useTeams } from '../../mocks/team';
import {
  processRevocationResponse,
  processTokenResponse,
  refreshTokenRequest,
  revocationRequest,
} from '../../../src/util/oauth';
import { setAutoUpdate } from '../../../src/util/updates';
import { setMinReleaseAgeBypass } from '../../../src/util/upgrade';
import { saveDeviceCodeTokens } from '../../../src/commands/login/future';
import telemetry from '../../../src/commands/telemetry';
import guidance from '../../../src/commands/guidance';
import teams from '../../../src/commands/teams';
import logout from '../../../src/commands/logout';

vi.mock('@vercel/cli-config', async importOriginal => ({
  ...(await importOriginal<typeof import('@vercel/cli-config')>()),
  writeGlobalConfigFile: vi.fn(),
}));

vi.mock('../../../src/util/oauth', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../src/util/oauth')>()),
  refreshTokenRequest: vi.fn(),
  processTokenResponse: vi.fn(),
  revocationRequest: vi.fn(),
  processRevocationResponse: vi.fn(),
}));

const writeConfigMock = vi.mocked(writeGlobalConfigFile);

const loginTokens = {
  access_token: 'vca_test',
  refresh_token: 'vcr_test',
  expires_in: 3600,
} as Parameters<typeof saveDeviceCodeTokens>[1];

/** The `currentTeam` written by the last config write. */
function writtenTeam() {
  expect(writeConfigMock).toHaveBeenCalled();
  return writeConfigMock.mock.lastCall?.[1].currentTeam;
}

describe('saved team', () => {
  beforeEach(() => {
    writeConfigMock.mockReset();
    vi.spyOn(client, 'persistAuthConfig').mockImplementation(() => {});
    client.savedTeam = 'team_saved';
    client.config.currentTeam = 'team_saved';
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('is not written by a token refresh', async () => {
    client.authConfig = {
      token: 'vca_expired',
      expiresAt: 0,
      refreshToken: 'vcr_test',
    };
    // The saved login is the login of the run, so the refresh saves it.
    const configDir = getGlobalPathConfig();
    writeAuthConfig(configDir, client.authConfig);
    onTestFinished(() => rmSync(join(configDir, 'auth.json'), { force: true }));
    vi.mocked(refreshTokenRequest).mockResolvedValue(
      new Response() as Awaited<ReturnType<typeof refreshTokenRequest>>
    );
    vi.mocked(processTokenResponse).mockResolvedValue([
      null,
      {
        access_token: 'vca_new',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'vcr_new',
      },
    ] as Awaited<ReturnType<typeof processTokenResponse>>);

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBe('vca_new');
    expect(client.persistAuthConfig).toHaveBeenCalled();
    // A refresh saves the login only. Another process can have chosen a team.
    expect(writeConfigMock).not.toHaveBeenCalled();
  });

  describe('is not replaced by the team a run uses', () => {
    beforeEach(() => {
      // As `--scope` or a linked project does during a run.
      client.config.currentTeam = 'team_this_run';
    });

    afterEach(() => {
      expect(writtenTeam()).toBe('team_saved');
      expect(client.config.currentTeam).toBe('team_this_run');
    });

    it('when the update check saves the auto-update preference', () => {
      setAutoUpdate(client, true);

      expect(writeConfigMock.mock.lastCall?.[1].updates?.auto).toBe(true);
    });

    it('when an upgrade saves the release-age bypass', () => {
      setMinReleaseAgeBypass(client, true);
    });

    it.each([
      ['telemetry', 'enable'],
      ['telemetry', 'disable'],
    ])('when `%s %s` saves the config', async (...argv) => {
      client.setArgv(...argv);

      await expect(telemetry(client)).resolves.toBe(0);
    });

    it.each([
      ['guidance', 'enable'],
      ['guidance', 'disable'],
    ])('when `%s %s` saves the config', async (...argv) => {
      vi.stubEnv('FF_GUIDANCE_MODE', '1');
      client.setArgv(...argv);

      await expect(guidance(client)).resolves.toBe(0);
    });
  });

  describe('is kept by a login', () => {
    beforeEach(() => {
      useUser();
      useTeams('team_saved');
    });

    it('without `--scope` while the saved team is still valid', async () => {
      await saveDeviceCodeTokens(client, loginTokens);

      expect(writtenTeam()).toBe('team_saved');
    });

    it('whose `--scope` names no team it can find', async () => {
      await saveDeviceCodeTokens(client, loginTokens, 'missing-team');

      expect(writtenTeam()).toBe('team_saved');
      await expect(client.stderr).toOutput(
        `Couldn't find the team "missing-team"`
      );
    });
  });

  describe('is replaced on purpose', () => {
    it('by `teams switch`', async () => {
      useUser();
      const team = useTeam('team_switched');
      client.setArgv('teams', 'switch', team.slug);

      await expect(teams(client)).resolves.toBe(0);

      expect(writtenTeam()).toBe(team.id);
      expect(client.savedTeam).toBe(team.id);
    });

    it('by `teams add`', async () => {
      useUser();
      const newTeam = {
        id: 'team_new',
        slug: 'acme',
        name: 'Acme Corp',
        creatorId: 'user_1',
        created: '2017-04-29T17:21:54.514Z',
        avatar: null,
      };
      client.nonInteractive = true;
      client.scenario.post('/teams', (_req, res) => res.json(newTeam));
      client.scenario.patch(`/teams/${newTeam.id}`, (_req, res) =>
        res.json(newTeam)
      );
      client.setArgv('teams', 'add', '--slug', 'acme', '--name', 'Acme Corp');

      await expect(teams(client)).resolves.toBe(0);

      expect(writtenTeam()).toBe(newTeam.id);
    });

    it('by `logout`', async () => {
      client.authConfig = { token: 'vca_test', refreshToken: 'vcr_test' };
      vi.mocked(revocationRequest).mockResolvedValue({
        clone: () => ({ text: async () => '' }),
      } as unknown as Awaited<ReturnType<typeof revocationRequest>>);
      vi.mocked(processRevocationResponse).mockResolvedValue([
        null,
      ] as unknown as Awaited<ReturnType<typeof processRevocationResponse>>);
      client.setArgv('logout');

      await expect(logout(client)).resolves.toBe(0);

      expect(writtenTeam()).toBeUndefined();
    });

    it('by a login that picks the default team', async () => {
      const team = useTeam('team_default');
      useUser({ version: 'northstar', defaultTeamId: team.id });
      client.savedTeam = undefined;
      client.config.currentTeam = undefined;

      await saveDeviceCodeTokens(client, loginTokens);

      expect(writtenTeam()).toBe(team.id);
    });

    it('by `login --scope`, even when the saved team is still valid', async () => {
      useUser();
      useTeams('team_saved');
      const scopeTeam = createTeam('team_scope', 'acme');
      client.scenario.get(`/teams/${scopeTeam.slug}`, (_req, res) =>
        res.json(scopeTeam)
      );

      await saveDeviceCodeTokens(client, loginTokens, scopeTeam.slug);

      expect(writtenTeam()).toBe(scopeTeam.id);
      expect(client.savedTeam).toBe(scopeTeam.id);
    });

    it('and a later write in the same run keeps the new team', async () => {
      useUser();
      const team = useTeam('team_switched');
      client.setArgv('teams', 'switch', team.slug);
      await expect(teams(client)).resolves.toBe(0);

      setAutoUpdate(client, true);

      expect(writtenTeam()).toBe(team.id);
    });
  });
});
