import { join } from 'path';
import { outputFile } from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import project from '../../../../src/commands/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';

// The deprecated `vercel project speed-insights` group. Speed Insights Plus is
// bought with `project buy speed-insights-plus` (buy.test.ts) and canceled
// with `project cancel speed-insights-plus` (cancel.test.ts).

function useToggle(value: boolean) {
  const bodies: unknown[] = [];
  client.scenario.post('/speed-insights/toggle', (req, res) => {
    bodies.push(req.body);
    res.json({ value });
  });
  return bodies;
}

function exitThrows() {
  return vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as () => never);
}

describe('project speed-insights (deprecated)', () => {
  beforeEach(() => {
    teamCache.clear();
    client.config.currentTeam = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    client.nonInteractive = false;
  });

  describe('the group with a project name and no action', () => {
    it('buys nothing in a terminal and names the buy and cancel commands for that project', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const fetch = vi.spyOn(client, 'fetch');
      const toggles = useToggle(true);

      client.setArgv('project', 'speed-insights', 'my-project');
      expect(await project(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '`vercel project speed-insights` is deprecated and bought nothing. Buy Speed Insights Plus with `vercel project buy speed-insights-plus my-project`, and cancel it with `vercel project cancel speed-insights-plus my-project`.'
      );
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(toggles).toEqual([]);
      // Nothing is looked up: not the link, not the project.
      expect(fetch).not.toHaveBeenCalled();
      // It doesn't warn about `enable`, a command the user did not type.
      expect(stderr).not.toContain('speed-insights enable');
    });

    it('buys nothing for an agent and gives it the buy and cancel commands for that project', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const fetch = vi.spyOn(client, 'fetch');
      const toggles = useToggle(true);
      exitThrows();
      client.nonInteractive = true;

      client.setArgv(
        'project',
        'speed-insights',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('exit:1');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        next: [
          {
            command:
              'vercel project buy speed-insights-plus my-project --scope my-team',
            when: 'Buy Speed Insights Plus for this project',
          },
          {
            command:
              'vercel project cancel speed-insights-plus my-project --scope my-team',
            when: 'Cancel Speed Insights Plus for this project',
          },
        ],
      });
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(toggles).toEqual([]);
      // Nothing is looked up: not the link, not the project.
      expect(fetch).not.toHaveBeenCalled();
      // It doesn't warn about `enable`, a command the user did not type.
      expect(client.stderr.getFullOutput()).not.toContain(
        'speed-insights enable'
      );
    });

    it('returns 2 when more than one project is named', async () => {
      const toggles = useToggle(true);
      client.setArgv('project', 'speed-insights', 'a', 'b');
      expect(await project(client)).toBe(2);
      expect(toggles).toEqual([]);
      await expect(client.stderr).toOutput(
        '`vercel project speed-insights` is deprecated.'
      );
    });
  });

  describe('enable', () => {
    it('buys nothing in a terminal and prints the exact buy command', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const toggles = useToggle(true);

      client.setArgv('project', 'speed-insights', 'enable', 'my-project');
      expect(await project(client)).toBe(1);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(toggles).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '`vercel project speed-insights enable` is deprecated. Use `vercel project buy speed-insights-plus`.'
      );
      expect(stderr).toContain(
        '`vercel project speed-insights enable` no longer buys Speed Insights Plus. Nothing was bought. Run `vercel project buy speed-insights-plus my-project`.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:speed-insights', value: 'speed-insights enable' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'enable' },
        { key: 'output:addon-result', value: 'deprecated' },
      ]);
    });

    it('never reads the linked folder: with no name it prints a placeholder', async () => {
      const team = useTeam('team_linked');
      useUser();
      useProject({
        ...defaultProject,
        id: 'prj_linked',
        name: 'linked-project',
        accountId: team.id,
      });
      const cwd = setupTmpDir();
      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: team.id, projectId: 'prj_linked' })
      );
      const prevCwd = client.cwd;
      client.cwd = cwd;
      const fetch = vi.spyOn(client, 'fetch');
      const toggles = useToggle(true);

      client.setArgv('project', 'speed-insights', 'enable');
      try {
        expect(await project(client)).toBe(1);
        expect(toggles).toEqual([]);
        // Nothing is looked up: not the link, not the project.
        expect(fetch).not.toHaveBeenCalled();
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'Run `vercel project buy speed-insights-plus <name>`.'
        );
        expect(stderr).not.toContain('linked-project');
      } finally {
        client.cwd = prevCwd;
      }
    });

    it('buys nothing for an agent and gives it the buy command', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const exitSpy = exitThrows();
      const toggles = useToggle(true);

      client.nonInteractive = true;
      client.setArgv(
        'project',
        'speed-insights',
        'enable',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        next: [
          {
            command:
              'vercel project buy speed-insights-plus my-project --scope my-team',
            when: 'Buy Speed Insights Plus for this project',
          },
        ],
      });
      expect(payload.message).toContain('Nothing was bought.');
      expect(payload.userActionRequired).toBeUndefined();
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(toggles).toEqual([]);
    });

    it('returns 2 when too many arguments are passed', async () => {
      client.setArgv('project', 'speed-insights', 'enable', 'a', 'b');
      expect(await project(client)).toBe(2);
      await expect(client.stderr).toOutput(
        'Invalid number of arguments. Usage: `vercel project speed-insights enable [name]`'
      );
    });
  });

  describe('disable', () => {
    it('warns, then still cancels once a person confirms', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const confirmSpy = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValue(true);
      const toggles = useToggle(false);

      client.setArgv('project', 'speed-insights', 'disable', 'my-project');
      expect(await project(client)).toBe(0);
      expect(confirmSpy).toHaveBeenCalledWith(
        'Downgrade my-project to the Speed Insights free tier?',
        false
      );
      expect(toggles).toEqual([{ value: false }]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '`vercel project speed-insights disable` is deprecated. Use `vercel project cancel speed-insights-plus`.'
      );
      expect(stderr).toContain(
        'Downgrade to the Speed Insights free tier confirmed for my-project.'
      );
      expect(stderr).toContain(
        "Data collection continues and will count toward your team's Speed Insights free tier allocation."
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:speed-insights', value: 'speed-insights disable' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'disable' },
        { key: 'output:addon-result', value: 'canceled' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('changes nothing when the person declines', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
      const toggles = useToggle(false);

      client.setArgv('project', 'speed-insights', 'disable', 'my-project');
      expect(await project(client)).toBe(0);
      expect(toggles).toEqual([]);
      await expect(client.stderr).toOutput('Canceled');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:speed-insights', value: 'speed-insights disable' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'disable' },
        { key: 'output:addon-result', value: 'declined' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('keeps its JSON document with --format json', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      useToggle(false);

      client.setArgv(
        'project',
        'speed-insights',
        'disable',
        'my-project',
        '--format',
        'json'
      );
      expect(await project(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        enabled: false,
        projectId: 'prj_123',
        projectName: 'my-project',
      });
    });

    it('cancels for the linked project', async () => {
      const team = useTeam('team_linked');
      useUser();
      useProject({
        ...defaultProject,
        id: 'prj_linked',
        name: 'linked-project',
        accountId: team.id,
      });
      const cwd = setupTmpDir();
      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: team.id, projectId: 'prj_linked' })
      );
      const prevCwd = client.cwd;
      client.cwd = cwd;
      vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      const queries: unknown[] = [];
      client.scenario.post('/speed-insights/toggle', (req, res) => {
        queries.push(req.query);
        res.json({ value: false });
      });

      client.setArgv('project', 'speed-insights', 'disable');
      try {
        expect(await project(client)).toBe(0);
        expect(queries).toEqual([
          expect.objectContaining({ projectId: 'prj_linked' }),
        ]);
      } finally {
        client.cwd = prevCwd;
      }
    });

    it('returns 1 when the API says Speed Insights Plus is still on', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      useToggle(true);

      client.setArgv('project', 'speed-insights', 'disable', 'my-project');
      expect(await project(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'The API did not cancel Speed Insights Plus for my-project. It is still on.'
      );
      expect(stderr).not.toContain('confirmed for');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:speed-insights', value: 'speed-insights disable' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'disable' },
        { key: 'output:addon-result', value: 'failed' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('changes nothing for an agent and gives it the cancel command', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const exitSpy = exitThrows();
      const toggles = useToggle(false);

      client.nonInteractive = true;
      client.setArgv(
        'project',
        'speed-insights',
        'disable',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        next: [
          {
            command:
              'vercel project cancel speed-insights-plus my-project --scope my-team',
            when: 'Cancel Speed Insights Plus for this project',
          },
        ],
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(toggles).toEqual([]);
    });

    it('changes nothing when stdin is not a TTY (no payload, human error)', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      client.stdin.isTTY = false;
      const toggles = useToggle(false);

      client.setArgv('project', 'speed-insights', 'disable', 'my-project');
      expect(await project(client)).toBe(1);
      expect(toggles).toEqual([]);
      expect(client.stdout.getFullOutput().trim()).toBe('');
      await expect(client.stderr).toOutput(
        '`vercel project speed-insights disable` is deprecated and changed nothing. Run `vercel project cancel speed-insights-plus my-project`.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:speed-insights', value: 'speed-insights disable' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'disable' },
        { key: 'output:addon-result', value: 'deprecated' },
      ]);
    });
  });
});
