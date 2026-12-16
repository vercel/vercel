import { afterEach, describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import microfrontends from '../../../../src/commands/microfrontends';
import { effectsDigest } from '../../../../src/util/approval';
import * as linkModule from '../../../../src/util/projects/link';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';
import type { MicrofrontendsGroupsResponse } from '../../../../src/commands/microfrontends/types';

vi.mock('../../../../src/util/projects/link');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);

const defaultGroupsResponse: MicrofrontendsGroupsResponse = {
  groups: [
    {
      group: {
        id: 'group_1',
        slug: 'my-group',
        name: 'My Group',
      },
      projects: [
        {
          id: 'proj_web',
          name: 'web',
          microfrontends: { isDefaultApp: true, enabled: true },
        },
        {
          id: 'proj_docs',
          name: 'docs',
          microfrontends: { isDefaultApp: false, enabled: true },
        },
      ],
    },
    {
      group: {
        id: 'group_2',
        slug: 'other-group',
        name: 'Other Group',
      },
      projects: [
        {
          id: 'proj_blog',
          name: 'blog',
          microfrontends: { isDefaultApp: true, enabled: true },
        },
      ],
    },
  ],
  maxMicrofrontendsGroupsPerTeam: 10,
  maxMicrofrontendsPerGroup: 20,
};

interface MockOptions {
  groupsResponse?: MicrofrontendsGroupsResponse;
  deleteHandler?: (req: any, res: any) => void;
}

function setupMocks(options: MockOptions = {}) {
  const { groupsResponse = defaultGroupsResponse, deleteHandler } = options;

  let deleteCalled = false;
  let deleteGroupId: string | undefined;

  client.config.currentTeam = 'team_123';

  mockedGetLinkedProject.mockResolvedValue({
    status: 'linked',
    project: {
      id: 'proj_web',
      name: 'web',
      accountId: 'team_123',
      updatedAt: Date.now(),
      createdAt: Date.now(),
    },
    org: { id: 'team_123', slug: 'my-team', type: 'team' },
  });

  client.scenario.get('/v2/user', (_req, res) => {
    res.json({ user: { id: 'user_123', username: 'testuser' } });
  });

  client.scenario.get('/teams/team_123', (_req, res) => {
    res.json({
      id: 'team_123',
      slug: 'my-team',
      name: 'My Team',
      billing: { plan: 'pro', period: { start: 0, end: 0 }, addons: [] },
    });
  });

  client.scenario.get('/v1/microfrontends/groups', (_req, res) => {
    res.json(groupsResponse);
  });

  if (deleteHandler) {
    client.scenario.delete(
      '/v2/teams/:teamId/microfrontends/:groupId',
      deleteHandler
    );
  } else {
    client.scenario.delete(
      '/v2/teams/:teamId/microfrontends/:groupId',
      (req, res) => {
        deleteCalled = true;
        deleteGroupId = req.params.groupId;
        res.json({});
      }
    );
  }

  return {
    getDeleteCalled: () => deleteCalled,
    getDeleteGroupId: () => deleteGroupId,
  };
}

describe('microfrontends delete-group', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    teamCache.clear();
  });

  describe('--help', () => {
    it('prints usage', async () => {
      client.setArgv('microfrontends', 'delete-group', '--help');
      const exitCode = await microfrontends(client);
      expect(exitCode).toBe(0);
    });
  });

  describe('with --group flag', () => {
    it('deletes a group after typing name to confirm', async () => {
      const mocks = setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mocks.getDeleteCalled()).toBe(true);
      expect(mocks.getDeleteGroupId()).toBe('group_1');
    });

    it('finds group by ID', async () => {
      const mocks = setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=group_2');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('Other Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mocks.getDeleteCalled()).toBe(true);
      expect(mocks.getDeleteGroupId()).toBe('group_2');
    });

    it('errors when group not found', async () => {
      setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=Nonexistent');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Error: Microfrontends group "Nonexistent" not found.'
      );
      expect(await exitCodePromise).toBe(1);
    });
  });

  describe('no groups exist', () => {
    it('errors when there are no groups', async () => {
      setupMocks({
        groupsResponse: {
          groups: [],
          maxMicrofrontendsGroupsPerTeam: 10,
          maxMicrofrontendsPerGroup: 20,
        },
      });
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Error: No microfrontends groups exist.'
      );
      expect(await exitCodePromise).toBe(1);
    });
  });

  describe('permission denied', () => {
    it('shows friendly error on 403', async () => {
      setupMocks({
        deleteHandler: (_req, res) => {
          res.status(403).json({ error: { code: 'forbidden' } });
        },
      });
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      await expect(client.stderr).toOutput(
        'Error: You must be an Owner to create or modify microfrontends groups.'
      );
      expect(await exitCodePromise).toBe(1);
    });
  });

  describe('linked project suggestion', () => {
    it('suggests the linked project group when it is the default app', async () => {
      const mocks = setupMocks();
      client.setArgv('microfrontends', 'delete-group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Delete microfrontends group "My Group"'
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('This action is not reversible.');

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mockedGetLinkedProject).toHaveBeenCalledWith(client, {
        cwd: client.cwd,
      });
      expect(mocks.getDeleteCalled()).toBe(true);
      expect(mocks.getDeleteGroupId()).toBe('group_1');
    });

    it('falls back to group selection when user declines suggested group', async () => {
      const mocks = setupMocks();
      client.setArgv('microfrontends', 'delete-group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Delete microfrontends group "My Group"'
      );
      client.stdin.write('n\n');

      // Should show remaining groups (excluding the suggested one)
      await expect(client.stderr).toOutput(
        'Select a microfrontends group to delete:'
      );
      client.stdin.write('\n'); // select Other Group

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('Other Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mocks.getDeleteCalled()).toBe(true);
      expect(mocks.getDeleteGroupId()).toBe('group_2');
    });

    it('aborts when user declines and only one group exists', async () => {
      setupMocks({
        groupsResponse: {
          groups: [defaultGroupsResponse.groups[0]],
          maxMicrofrontendsGroupsPerTeam: 10,
          maxMicrofrontendsPerGroup: 20,
        },
      });
      client.setArgv('microfrontends', 'delete-group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Delete microfrontends group "My Group"'
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('Aborted.');
      expect(await exitCodePromise).toBe(0);
    });

    it('shows regular select when linked project is not a default app', async () => {
      const mocks = setupMocks({
        groupsResponse: {
          groups: [
            {
              group: { id: 'group_1', slug: 'my-group', name: 'My Group' },
              projects: [
                {
                  id: 'proj_web',
                  name: 'web',
                  microfrontends: { isDefaultApp: false, enabled: true },
                },
              ],
            },
            defaultGroupsResponse.groups[1],
          ],
          maxMicrofrontendsGroupsPerTeam: 10,
          maxMicrofrontendsPerGroup: 20,
        },
      });
      client.setArgv('microfrontends', 'delete-group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Select a microfrontends group to delete:'
      );
      client.stdin.write('\n');

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mocks.getDeleteCalled()).toBe(true);
    });
  });

  describe('interactive', () => {
    it('shows project count in warning', async () => {
      setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        '2 projects will be removed from the group.'
      );

      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
    });
  });

  describe('non-TTY', () => {
    it('errors without --group flag', async () => {
      setupMocks();
      client.setArgv('microfrontends', 'delete-group');
      (client.stdin as any).isTTY = false;

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Error: Missing required option --group.'
      );
      expect(await exitCodePromise).toBe(2);
      (client.stdin as any).isTTY = true;
    });

    it('errors requiring interactive mode', async () => {
      setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');
      (client.stdin as any).isTTY = false;

      const exitCodePromise = microfrontends(client);

      await expect(client.stderr).toOutput(
        'Error: This command must be run interactively to confirm deletion.'
      );
      expect(await exitCodePromise).toBe(1);
      (client.stdin as any).isTTY = true;
    });
  });

  describe('approval', () => {
    const plainGroups: MicrofrontendsGroupsResponse = {
      ...defaultGroupsResponse,
      groups: [
        {
          ...defaultGroupsResponse.groups[0],
          group: { id: 'group_1', slug: 'my-group', name: 'my-group' },
        },
      ],
    };

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    function mockExit() {
      return vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);
    }

    afterEach(() => {
      vi.restoreAllMocks();
      (client.stdin as any).isTTY = true;
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the group by its ID', async flags => {
      const mocks = setupMocks();
      asAgent();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        ...flags
      );

      expect(await microfrontends(client)).toBe(2);
      expect(mocks.getDeleteCalled()).toBe(false);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'severe',
          kind: 'delete',
          noun: 'microfrontends group',
          target: 'group_1',
          effects: [
            'Deletes the microfrontends group My Group and all of its settings.',
            'Removes 2 projects from the group.',
            'This cannot be undone.',
          ],
        },
      });
      expect(payload.next[0].command).toContain('--confirm-name group_1');
      expect(payload.next[0].command).toContain('--effects-digest');
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('names a group whose name is one plain word by its name', async () => {
      setupMocks({ groupsResponse: plainGroups });
      asAgent();
      client.setArgv('microfrontends', 'delete-group', '--group=my-group');

      expect(await microfrontends(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.target).toBe('my-group');
      expect(payload.next[0].command).toContain('--confirm-name my-group');
    });

    it('deletes the group for an agent with --confirm-name, the digest and the team', async () => {
      const mocks = setupMocks();
      asAgent();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--confirm-name',
        'group_1',
        '--effects-digest',
        effectsDigest({ id: 'group_1' }),
        '--scope',
        'my-team'
      );

      expect(await microfrontends(client)).toBe(0);
      expect(mocks.getDeleteGroupId()).toBe('group_1');
    });

    it('deletes nothing when --confirm-name names another group', async () => {
      const mocks = setupMocks();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--confirm-name',
        'group_2'
      );

      expect(await microfrontends(client)).toBe(2);
      expect(mocks.getDeleteCalled()).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "group_2", not the microfrontends group ID "group_1". Nothing was changed.'
      );
    });

    it('deletes nothing for an agent whose digest is stale', async () => {
      const mocks = setupMocks();
      asAgent();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--confirm-name',
        'group_1',
        '--effects-digest',
        effectsDigest({ id: 'group_other' }),
        '--scope',
        'my-team'
      );

      expect(await microfrontends(client)).toBe(1);
      expect(mocks.getDeleteCalled()).toBe(false);
      expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
        'effects_changed'
      );
    });

    it('keeps a group name with terminal controls out of the next step', async () => {
      setupMocks({
        groupsResponse: {
          ...defaultGroupsResponse,
          groups: [
            {
              ...defaultGroupsResponse.groups[0],
              group: {
                id: 'group_1',
                slug: 'my-group',
                name: 'x & calc.exe\u001b[2J',
              },
            },
          ],
        },
      });
      asAgent();
      client.setArgv('microfrontends', 'delete-group', '--group=group_1');

      expect(await microfrontends(client)).toBe(2);
      const out = client.stdout.getFullOutput();
      const payload = JSON.parse(out);
      expect(payload.data.target).toBe('group_1');
      expect(payload.next[0].command).not.toContain('calc.exe');
      expect(out).not.toContain('\u001b[2J');
    });

    it('names a group with spaces by its ID in the next step, not its name', async () => {
      setupMocks();
      asAgent();
      client.setArgv('microfrontends', 'delete-group', '--group', 'My Group');

      expect(await microfrontends(client)).toBe(2);
      const { command } = JSON.parse(client.stdout.getFullOutput()).next[0];
      expect(command).toContain('--group group_1');
      expect(command).not.toContain('My Group');
    });

    it('stops a non-interactive --yes run without --group on a TTY instead of showing the picker', async () => {
      const mocks = setupMocks();
      const select = vi.spyOn(client.input, 'select');
      client.nonInteractive = true;
      client.setArgv('microfrontends', 'delete-group', '--yes');

      expect(await microfrontends(client)).toBe(2);
      expect(select).not.toHaveBeenCalled();
      expect(mocks.getDeleteCalled()).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required option --group'
      );
    });

    it('stops a script without a confirmation before any lookup, as before', async () => {
      let groupsFetched = false;
      setupMocks();
      client.scenario.get('/v1/microfrontends/groups', (_req, res) => {
        groupsFetched = true;
        res.json(defaultGroupsResponse);
      });
      client.nonInteractive = true;
      const exit = mockExit();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      await expect(microfrontends(client)).rejects.toThrow('exit');
      expect(exit).toHaveBeenCalledWith(1);
      expect(groupsFetched).toBe(false);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
      });
      expect(payload.next[0].command).toContain('--confirm-name <GROUP>');
      expect(payload.next[0].command).not.toContain('--yes');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete-group', value: 'delete-group' },
        { key: 'approval', value: 'severe:stopped' },
      ]);
    });

    it('asks a script without --group for both, as placeholders', async () => {
      setupMocks();
      client.nonInteractive = true;
      mockExit();
      client.setArgv('microfrontends', 'delete-group');

      await expect(microfrontends(client)).rejects.toThrow('exit');
      const { command } = JSON.parse(client.stdout.getFullOutput()).next[0];
      expect(command).toBe(
        'vercel microfrontends delete-group --group <GROUP> --confirm-name <GROUP>'
      );
    });

    it('keeps --yes working for a script, with a deprecation warning', async () => {
      const mocks = setupMocks();
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--yes'
      );

      expect(await microfrontends(client)).toBe(0);
      expect(mocks.getDeleteGroupId()).toBe('group_1');
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name group_1'
      );
    });

    it('keeps --yes working for a person, without the typed name', async () => {
      const mocks = setupMocks();
      const text = vi.spyOn(client.input, 'text');
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--yes'
      );

      expect(await microfrontends(client)).toBe(0);
      expect(text).not.toHaveBeenCalled();
      expect(mocks.getDeleteGroupId()).toBe('group_1');
      expect(client.stderr.getFullOutput()).toContain(
        'This action is not reversible.'
      );
    });

    it('still asks a person to type the name, and records the approval', async () => {
      const mocks = setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');

      const exitCodePromise = microfrontends(client);
      await expect(client.stderr).toOutput('to confirm deletion:');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(mocks.getDeleteGroupId()).toBe('group_1');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete-group', value: 'delete-group' },
        { key: 'approval', value: 'severe:prompt' },
      ]);
    });

    it('stops an agent without --group with a missing-input error, even on a TTY', async () => {
      let groupsFetched = false;
      setupMocks();
      client.scenario.get('/v1/microfrontends/groups', (_req, res) => {
        groupsFetched = true;
        res.json(defaultGroupsResponse);
      });
      asAgent();
      (client.stdin as any).isTTY = true;
      const exit = mockExit();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--confirm-name',
        'group_1'
      );

      await expect(microfrontends(client)).rejects.toThrow('exit');
      expect(exit).toHaveBeenCalledWith(2);
      expect(groupsFetched).toBe(false);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'missing_arguments',
      });
      // The next run previews the group, so the old approval isn't kept.
      expect(payload.next[0].command).toBe(
        'vercel microfrontends delete-group --group <GROUP>'
      );
    });

    it('stops a person passing --confirm-name without --group instead of showing the picker', async () => {
      const mocks = setupMocks();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--confirm-name',
        'group_1'
      );

      expect(await microfrontends(client)).toBe(2);
      expect(mocks.getDeleteCalled()).toBe(false);
      expect(mockedGetLinkedProject).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required option --group'
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'Select a microfrontends group'
      );
    });

    it.each([
      ['an agent', true],
      ['a --confirm-name run', false],
    ])('keeps Git out of repository discovery for %s', async (_name, isAgent) => {
      setupMocks();
      if (isAgent) asAgent();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--confirm-name',
        'group_1',
        '--effects-digest',
        effectsDigest({ id: 'group_1' }),
        '--scope',
        'my-team'
      );

      expect(await microfrontends(client)).toBe(0);
      expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    });

    it('leaves repository discovery as it was for a person typing the name', async () => {
      setupMocks();
      client.setArgv('microfrontends', 'delete-group', '--group=My Group');
      const exitCodePromise = microfrontends(client);
      await expect(client.stderr).toOutput('Type');
      client.stdin.write('My Group\n');

      expect(await exitCodePromise).toBe(0);
      expect(client.filesystemOnlyRepoDiscovery).toBeUndefined();
    });

    it('records --confirm-name redacted', async () => {
      setupMocks();
      client.setArgv(
        'microfrontends',
        'delete-group',
        '--group=My Group',
        '--confirm-name',
        'group_2'
      );

      await microfrontends(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete-group', value: 'delete-group' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'severe:mismatch' },
      ]);
    });
  });
});
