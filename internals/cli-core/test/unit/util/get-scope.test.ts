import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import { outputFile } from 'fs-extra';
import { client } from '../../mocks/client';
import { useUser } from '../../mocks/user';
import { useTeam } from '../../mocks/team';
import { setupTmpDir } from '../../helpers/setup-unit-fixture';
import getScope, {
  getContextName,
  hasExplicitScopeValue,
  scopeFlagPassed,
} from '../../../src/util/get-scope';
import {
  TEAM_SLUG_TTL_MS,
  setCachedTeamSlug,
} from '../../../src/util/teams/team-name-cache';
import { introspectToken } from '../../../src/util/introspect-token';
import { InvalidToken, UserUnavailable } from '../../../src/util/errors-ts';
import {
  useProjectOnlyToken,
  userRefusals,
} from '../../mocks/project-only-token';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';

vi.mock('@vercel/cli-config', async importOriginal => ({
  ...(await importOriginal<typeof import('@vercel/cli-config')>()),
  readGlobalConfigFile: vi.fn(),
  writeGlobalConfigFile: vi.fn(),
}));

vi.mock('../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const introspectTokenMock = vi.mocked(introspectToken);
const readConfigMock = vi.mocked(readGlobalConfigFile);
const writeConfigMock = vi.mocked(writeGlobalConfigFile);

describe('getScope', () => {
  let mockTeam: ReturnType<typeof useTeam>;
  let mockUser: ReturnType<typeof useUser>;
  beforeEach(() => {
    mockTeam = useTeam();
    readConfigMock.mockReset().mockReturnValue({});
    writeConfigMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('non-northstar', () => {
    beforeEach(() => {
      mockUser = useUser();
    });

    it('should return user if team is unspecified', async () => {
      const { contextName, team, user } = await getScope(client);
      await expect(user?.id).toEqual(mockUser.id);
      await expect(team).toBeNull();
      await expect(contextName).toEqual(mockUser.username);
    });

    it('should return team if team is specified', async () => {
      client.config.currentTeam = mockTeam.id;
      const { contextName, team, user } = await getScope(client);
      await expect(user?.id).toEqual(mockUser.id);
      await expect(team?.id).toEqual(mockTeam.id);
      await expect(contextName).toEqual(mockTeam.slug);
    });

    it('should not return team if team is specified but getTeam is false', async () => {
      client.config.currentTeam = mockTeam.id;
      const { contextName, team, user } = await getScope(client, {
        getTeam: false,
      });
      await expect(user?.id).toEqual(mockUser.id);
      await expect(team).toBeNull();
      await expect(contextName).toEqual(mockUser.username);
    });
  });

  describe('northstar', () => {
    beforeEach(() => {
      mockUser = useUser({
        version: 'northstar',
        defaultTeamId: mockTeam.id,
      });
    });

    it('should return default team', async () => {
      const { contextName, team, user } = await getScope(client);
      await expect(user?.id).toEqual(mockUser.id);
      await expect(team?.id).toEqual(mockTeam.id);
      await expect(contextName).toEqual(mockTeam.slug);
    });

    it('should apply the default team as the effective request scope', async () => {
      // Regression test: without this, a Northstar user with no persisted
      // `currentTeam` resolves the default team for display but sends API
      // requests with no `teamId`, silently scoping to the resource-less
      // personal account (e.g. `vc projects ls` reporting "No projects found"
      // for a user whose default team has projects).
      expect(client.config.currentTeam).toBeUndefined();
      await getScope(client);
      expect(client.config.currentTeam).toEqual(mockTeam.id);
    });

    it('should not override an explicitly selected team with the default', async () => {
      const otherTeam = useTeam();
      client.config.currentTeam = otherTeam.id;
      await getScope(client);
      expect(client.config.currentTeam).toEqual(otherTeam.id);
    });

    it('should not return default team if getTeam is false', async () => {
      const { contextName, team, user } = await getScope(client, {
        getTeam: false,
      });
      await expect(user?.id).toEqual(mockUser.id);
      await expect(team).toBeNull();
      await expect(contextName).toEqual(mockUser.username);
    });
  });

  describe('app principal', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      introspectTokenMock.mockReset();
    });

    function useAppToken({ active = true }: { active?: boolean } = {}) {
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({ error: { message: 'forbidden' } });
      });
      introspectTokenMock.mockResolvedValue({
        active,
        client_id: 'app_dummy',
        client_name: 'Dummy App',
        team: { id: mockTeam.id, slug: mockTeam.slug },
      });
    }

    it('should resolve the app and token team for an app token', async () => {
      useAppToken();
      const { contextName, team, user, app } = await getScope(client);
      expect(user).toBeNull();
      expect(app).toEqual({ id: 'app_dummy', name: 'Dummy App' });
      expect(team?.id).toEqual(mockTeam.id);
      expect(contextName).toEqual(mockTeam.slug);
    });

    it('should apply the token team to subsequent API requests', async () => {
      useAppToken();
      client.scenario.get('/scope-probe', (req, res) => {
        expect(req.query.teamId).toEqual(mockTeam.id);
        res.json({ ok: true });
      });

      await getScope(client);
      await client.fetch('/scope-probe');

      expect(client.config.currentTeam).toEqual(mockTeam.id);
    });

    it('should override a stale configured team with the token team', async () => {
      useAppToken();
      client.config.currentTeam = 'team_stale';

      const { team } = await getScope(client);

      expect(team?.id).toEqual(mockTeam.id);
      expect(client.config.currentTeam).toEqual(mockTeam.id);
    });

    it('should clear stale scope for an app token without a team', async () => {
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({ error: { message: 'forbidden' } });
      });
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: 'app_dummy',
        client_name: 'Dummy App',
      });
      client.config.currentTeam = 'team_stale';

      await expect(getScope(client)).rejects.toThrow(
        'Unable to determine context name'
      );
      expect(client.config.currentTeam).toBeUndefined();
    });

    it('should resolve local scope to the token team for an app token', async () => {
      useAppToken();
      const ctx = await getScope(client, { resolveLocalScope: true });
      expect(ctx.user).toBeNull();
      expect(ctx.app?.id).toEqual('app_dummy');
      expect(ctx.org).toEqual({
        type: 'team',
        id: mockTeam.id,
        slug: mockTeam.slug,
      });
      expect(ctx.contextName).toEqual(mockTeam.slug);
    });

    it('should ignore a local project link from another team', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useAppToken();

      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: 'team_other', projectId: 'prj_other' })
      );

      const ctx = await getScope(client, { resolveLocalScope: true });

      expect(ctx.org).toEqual({
        type: 'team',
        id: mockTeam.id,
        slug: mockTeam.slug,
      });
      expect(ctx.scopeMismatch).toBe(false);
      expect(client.config.currentTeam).toEqual(mockTeam.id);
    });

    it('should fail when --scope names a team other than the token team', async () => {
      useAppToken();
      // Startup applies a `--scope` team ID without looking it up.
      client.setArgv('project', 'ls', '--scope', 'team_other');
      client.config.currentTeam = 'team_other';

      await expect(getScope(client)).rejects.toThrow(
        `This token only works with team ${mockTeam.id}, but --scope or vercel.json names a different team.`
      );
    });

    it('should accept --scope naming the token team', async () => {
      useAppToken();
      client.setArgv('project', 'ls', '--scope', mockTeam.id);
      client.config.currentTeam = mockTeam.id;

      const { team } = await getScope(client);

      expect(team?.id).toEqual(mockTeam.id);
    });

    it('should reject getTeam false because app scope requires its team', async () => {
      useAppToken();

      await expect(getScope(client, { getTeam: false })).rejects.toThrow(
        'App principal scope resolution requires a team lookup.'
      );
    });

    it('should throw the original auth error when the token is invalid', async () => {
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({
          error: { message: 'forbidden', invalidToken: true },
        });
      });
      introspectTokenMock.mockResolvedValue({ active: false });

      const error = await getScope(client).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(InvalidToken);
      expect(error).not.toBeInstanceOf(UserUnavailable);
    });

    it('should resolve the user when introspection fails', async () => {
      const mockUser = useUser();
      introspectTokenMock.mockRejectedValue(new Error('introspection failed'));
      const { contextName, user, app } = await getScope(client);
      expect(user?.id).toEqual(mockUser.id);
      expect(app).toBeNull();
      expect(contextName).toEqual(mockUser.username);
    });

    it('should not introspect a user token', async () => {
      const mockUser = useUser();
      const { contextName, user, app } = await getScope(client);
      expect(user?.id).toEqual(mockUser.id);
      expect(app).toBeNull();
      expect(contextName).toEqual(mockUser.username);
      expect(introspectTokenMock).not.toHaveBeenCalled();
    });

    it('should throw when getUser fails unexpectedly even if an app resolves', async () => {
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(401).json({ error: { message: 'unauthorized' } });
      });
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: 'app_dummy',
        client_name: 'Dummy App',
        team: { id: mockTeam.id, slug: mockTeam.slug },
      });
      await expect(getScope(client)).rejects.toMatchObject({ status: 401 });
    });
  });

  describe.each(
    userRefusals
  )('project-only token (/v2/user $status)', refusal => {
    let requests: string[];
    beforeEach(() => {
      requests = useProjectOnlyToken(refusal);
      introspectTokenMock.mockResolvedValue({ active: false });
    });

    afterEach(() => {
      introspectTokenMock.mockReset();
    });

    /** Links `client.cwd` to a project owned by `orgId`. */
    async function link(orgId: string) {
      client.cwd = setupTmpDir();
      await outputFile(
        join(client.cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId, projectId: 'prj_scoped' })
      );
    }

    it('uses the selected team without reading it', async () => {
      client.config.currentTeam = 'team_scoped';

      const { contextName, team, user, app } = await getScope(client);

      expect(user).toBeNull();
      expect(app).toBeNull();
      expect(team).toMatchObject({ id: 'team_scoped' });
      expect(contextName).toEqual('team_scoped');
      expect(requests).not.toContainEqual(expect.stringMatching(/teams/));
    });

    it('uses the team VERCEL_ORG_ID names for its requests', async () => {
      vi.stubEnv('VERCEL_ORG_ID', 'team_scoped');

      const { team } = await getScope(client);

      expect(team).toMatchObject({ id: 'team_scoped' });
      expect(client.config.currentTeam).toEqual('team_scoped');
      expect(requests).not.toContainEqual(expect.stringMatching(/teams/));
    });

    it("uses the linked project's team", async () => {
      await link('team_scoped');

      const ctx = await getScope(client, { resolveLocalScope: true });

      expect(ctx.org).toEqual({
        type: 'team',
        id: 'team_scoped',
        slug: 'team_scoped',
      });
      expect(ctx.contextName).toEqual('team_scoped');
      expect(client.config.currentTeam).toEqual('team_scoped');
      expect(requests).not.toContainEqual(expect.stringMatching(/teams/));
    });

    it('uses a linked personal account by its ID', async () => {
      await link('user_scoped');

      const ctx = await getScope(client, { resolveLocalScope: true });

      expect(ctx.org).toEqual({
        type: 'user',
        id: 'user_scoped',
        slug: 'user_scoped',
      });
      expect(ctx.team).toBeNull();
      expect(client.config.currentTeam).toBeUndefined();
    });

    it('lets the API infer the team when nothing names one', async () => {
      client.cwd = setupTmpDir();

      const { contextName, team } = await getScope(client);

      expect(team).toBeNull();
      expect(contextName).toEqual("the token's team");
      expect(client.config.currentTeam).toBeUndefined();
    });

    it("says the token can't read the account when a command needs its ID", async () => {
      client.cwd = setupTmpDir();

      const error = await getScope(client, { resolveLocalScope: true }).catch(
        (err: unknown) => err
      );

      expect(error).toBeInstanceOf(UserUnavailable);
      expect((error as Error).message).toContain(
        "This token can't read your account."
      );
    });
  });
});

describe('getContextName', () => {
  const setCachedTeamSlugMock = vi.mocked(setCachedTeamSlug);

  beforeEach(() => {
    readConfigMock.mockReset().mockReturnValue({});
    writeConfigMock.mockReset();
    setCachedTeamSlugMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function saveTeamName(teamId: string, slug: string, savedAt = Date.now()) {
    client.config = {
      ...client.config,
      currentTeam: teamId,
      cachedTeamSlugs: { [teamId]: { slug, savedAt } },
    } as typeof client.config;
  }

  it('uses the saved team name without API requests', async () => {
    saveTeamName('team_saved', 'saved-team');
    const fetch = vi.spyOn(client, 'fetch');

    await expect(getContextName(client)).resolves.toBe('saved-team');
    expect(fetch).not.toHaveBeenCalled();
    expect(setCachedTeamSlugMock).not.toHaveBeenCalled();
  });

  it('looks the team up and saves its name when none is saved', async () => {
    useUser();
    const mockTeam = useTeam();
    client.config.currentTeam = mockTeam.id;

    await expect(getContextName(client)).resolves.toBe(mockTeam.slug);
    expect(setCachedTeamSlugMock).toHaveBeenCalledExactlyOnceWith(
      client,
      mockTeam.id,
      mockTeam.slug
    );
  });

  it('looks the team up again once the saved name has expired', async () => {
    useUser();
    const mockTeam = useTeam();
    saveTeamName(mockTeam.id, 'old-name', Date.now() - TEAM_SLUG_TTL_MS);

    await expect(getContextName(client)).resolves.toBe(mockTeam.slug);
    expect(setCachedTeamSlugMock).toHaveBeenCalledExactlyOnceWith(
      client,
      mockTeam.id,
      mockTeam.slug
    );
  });

  it('does not use a name saved for a different team', async () => {
    useUser();
    const mockTeam = useTeam();
    saveTeamName('team_other', 'other-team');
    client.config.currentTeam = mockTeam.id;

    await expect(getContextName(client)).resolves.toBe(mockTeam.slug);
  });

  it('does not save a name for a personal account', async () => {
    const mockUser = useUser();

    await expect(getContextName(client)).resolves.toBe(mockUser.username);
    expect(setCachedTeamSlugMock).not.toHaveBeenCalled();
  });

  it.each([
    'flag',
    'env',
  ] as const)('ignores saved names for a token from %s', async tokenSource => {
    useUser();
    const mockTeam = useTeam();
    saveTeamName(mockTeam.id, 'saved-team');
    client.authConfig = { ...client.authConfig, tokenSource };

    await expect(getContextName(client)).resolves.toBe(mockTeam.slug);
    expect(setCachedTeamSlugMock).not.toHaveBeenCalled();
  });

  describe('with allowOwnerLookupFallback', () => {
    afterEach(() => {
      introspectTokenMock.mockReset();
    });

    // A token that may act in its team but not read it (no `read:team`).
    function useUnreadableTeam(code = 'team_unauthorized') {
      useUser();
      client.config.currentTeam = 'team_unreadable';
      client.scenario.get('/teams/team_unreadable', (_req, res) => {
        res.status(403).json({ code, message: 'You are not authorized' });
      });
    }

    it('names the team by ID when the token cannot read it', async () => {
      useUnreadableTeam();

      await expect(
        getContextName(client, { allowOwnerLookupFallback: true })
      ).resolves.toBe('team_unreadable');
      expect(setCachedTeamSlugMock).not.toHaveBeenCalled();
    });

    it('names the team by the slug introspection reports for it', async () => {
      useUnreadableTeam();
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: 'cl_app',
        team: { id: 'team_unreadable', slug: 'unreadable' },
      });

      await expect(
        getContextName(client, { allowOwnerLookupFallback: true })
      ).resolves.toBe('unreadable');
    });

    it('ignores the introspected slug of another team', async () => {
      useUnreadableTeam();
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: 'cl_app',
        team: { id: 'team_other', slug: 'other' },
      });

      await expect(
        getContextName(client, { allowOwnerLookupFallback: true })
      ).resolves.toBe('team_unreadable');
    });

    it('still throws without the option', async () => {
      useUnreadableTeam();

      await expect(getContextName(client)).rejects.toMatchObject({
        status: 403,
        code: 'team_unauthorized',
      });
    });

    it('still throws other 403s', async () => {
      useUnreadableTeam('forbidden');

      await expect(
        getContextName(client, { allowOwnerLookupFallback: true })
      ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    });
  });

  describe('with resolveLocalScope', () => {
    it('uses the saved team name in an unlinked directory', async () => {
      client.cwd = setupTmpDir();
      saveTeamName('team_saved', 'saved-team');
      const fetch = vi.spyOn(client, 'fetch');

      await expect(
        getContextName(client, { resolveLocalScope: true })
      ).resolves.toBe('saved-team');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('looks the team up in a linked directory instead of using a saved name', async () => {
      useUser();
      const linkedTeam = useTeam('team_linked');
      const cwd = setupTmpDir();
      client.cwd = cwd;
      saveTeamName(linkedTeam.id, 'stale-name');
      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: linkedTeam.id, projectId: 'prj_linked' })
      );

      await expect(
        getContextName(client, { resolveLocalScope: true })
      ).resolves.toBe(linkedTeam.slug);
      expect(client.config.currentTeam).toBe(linkedTeam.id);
    });

    it('uses the saved name of an explicit scope in a linked directory', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      saveTeamName('team_scoped', 'scoped-team');
      client.setArgv('project', 'ls', '--scope', 'scoped-team');
      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: 'team_linked', projectId: 'prj_linked' })
      );
      const fetch = vi.spyOn(client, 'fetch');

      await expect(
        getContextName(client, { resolveLocalScope: true })
      ).resolves.toBe('scoped-team');
      expect(fetch).not.toHaveBeenCalled();
    });
  });
});

describe('scopeFlagPassed', () => {
  it.each([
    [['--scope', 'acme']],
    [['--scope=acme']],
    [['--team', 'acme']],
    [['-S', 'acme']],
    [['-T', 'acme']],
    [['-yS', 'acme']],
    [['-yT', 'acme']],
  ])('detects a scope in %j', argv => {
    expect(scopeFlagPassed(argv)).toBe(true);
  });

  it.each([
    [['-y']],
    [['-yS']],
    [['-yS', '']],
    [['-yS', '--json']],
    [['-Sy', 'acme']],
    [['--', '-S', 'acme']],
  ])('finds no scope in %j', argv => {
    expect(scopeFlagPassed(argv)).toBe(false);
  });
});

describe('hasExplicitScopeValue', () => {
  it.each([
    [['--scope', 'acme']],
    [['--scope=acme']],
    [['--team', 'acme']],
    [['-S', 'acme']],
    [['-T', 'acme']],
    [['-yS', 'acme']],
  ])('finds a selected scope in %j', args => {
    client.setArgv('env', 'ls', ...args);
    expect(hasExplicitScopeValue(client)).toBe(true);
  });

  it.each([
    [[]],
    [['--scope', '']],
    [['--scope=']],
    [['--team', '']],
    [['-S', '']],
    [['--', '--scope', 'acme']],
  ])('finds no selected scope in %j', args => {
    client.setArgv('env', 'ls', ...args);
    expect(hasExplicitScopeValue(client)).toBe(false);
  });

  it('finds the scope of vercel.json when --scope is empty', () => {
    client.localConfig = { scope: 'acme' };
    client.setArgv('env', 'ls', '--scope', '');
    expect(hasExplicitScopeValue(client)).toBe(true);
  });
});
