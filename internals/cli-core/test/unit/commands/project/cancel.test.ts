import { join } from 'path';
import { outputFile } from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Team } from '@vercel-internals/types';
import { client } from '../../../mocks/client';
import project from '../../../../src/commands/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { createTeam, useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';

function exitThrows() {
  return vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as () => never);
}

describe('project cancel', () => {
  beforeEach(() => {
    teamCache.clear();
    client.config.currentTeam = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    client.nonInteractive = false;
    client.isAgent = false;
  });

  it('returns 2 and lists the add-ons when none is named', async () => {
    client.setArgv('project', 'cancel');
    expect(await project(client)).toBe(2);
    await expect(client.stderr).toOutput(
      'Missing add-on. Add-ons you can cancel for a project: speed-insights-plus'
    );
  });

  it('returns 2 for an unknown add-on', async () => {
    client.setArgv('project', 'cancel', 'speed-insights', 'my-project');
    expect(await project(client)).toBe(2);
    await expect(client.stderr).toOutput(
      'Unknown add-on "speed-insights". Add-ons you can cancel for a project: speed-insights-plus'
    );
  });

  describe('speed-insights-plus', () => {
    function useMyProject(extra: Record<string, unknown> = {}) {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        ...extra,
      } as typeof defaultProject);
    }

    /**
     * Answers the toggle request. `changed` is whether the request canceled
     * it; `null` leaves it out, as an API build from before it did.
     */
    function useToggle(value = false, changed: boolean | null = true) {
      const requests: { projectId: unknown; body: unknown }[] = [];
      client.scenario.post('/speed-insights/toggle', (req, res) => {
        requests.push({ projectId: req.query.projectId, body: req.body });
        res.json(changed === null ? { value } : { value, changed });
      });
      return requests;
    }

    it('cancels it for a named project without a confirmation', async () => {
      useMyProject();
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const requests = useToggle();

      client.setArgv('project', 'cancel', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(0);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(requests).toEqual([
        { projectId: 'prj_123', body: { value: false } },
      ]);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(/✓ Canceled\s+Speed Insights Plus/);
      expect(stderr).toMatch(/Project\s+my-project/);
      expect(stderr).toContain(
        'The project is now on the Speed Insights free tier. Data collection continues'
      );
      expect(stderr).toContain(
        'Any charge for Speed Insights Plus on this project ends with the current'
      );
      expect(stderr).toContain('To buy it again:');
      expect(stderr).toContain(
        'vercel project buy speed-insights-plus my-project'
      );
      expect(stderr).not.toContain('is deprecated');
      expect(stderr).not.toMatch(/stops? performance data collection/);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cancel', value: 'cancel speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'canceled' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('reads the add-on after an option', async () => {
      useMyProject();
      const requests = useToggle();

      client.setArgv(
        'project',
        'cancel',
        '--json',
        'speed-insights-plus',
        'my-project'
      );
      expect(await project(client)).toBe(0);
      expect(requests).toHaveLength(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        project: { id: 'prj_123', name: 'my-project' },
        addon: 'speed-insights-plus',
        outcome: 'canceled',
        next: [
          {
            command: 'vercel project buy speed-insights-plus my-project',
            argv: [
              'vercel',
              'project',
              'buy',
              'speed-insights-plus',
              'my-project',
            ],
            when: 'Buy Speed Insights Plus for this project again',
          },
        ],
      });
    });

    it('reports nothing canceled when the API says the project did not have it', async () => {
      useMyProject();
      useToggle(false, false);

      client.setArgv('project', 'cancel', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "my-project doesn't have Speed Insights Plus. Nothing was canceled."
      );
      expect(stderr).not.toContain('✓ Canceled');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cancel', value: 'cancel speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'not_active' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('reports "unchanged" in JSON when the API says the project did not have it', async () => {
      // The project looks like it has Speed Insights Plus: the outcome is the
      // API's, not one worked out from the project.
      useMyProject({ speedInsights: { enabledAt: 2000 } });
      useToggle(false, false);

      client.setArgv(
        'project',
        'cancel',
        'speed-insights-plus',
        'my-project',
        '--json'
      );
      expect(await project(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'unchanged',
      });
    });

    it('reports it canceled when the API does not say whether it changed', async () => {
      useMyProject();
      useToggle(false, null);

      client.setArgv('project', 'cancel', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toMatch(
        /✓ Canceled\s+Speed Insights Plus/
      );
    });

    describe('when the API says it is still on', () => {
      it('returns 1 and does not report it canceled', async () => {
        useMyProject();
        useToggle(true);

        client.setArgv(
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project'
        );
        expect(await project(client)).toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'The API did not cancel Speed Insights Plus for my-project. It is still on.'
        );
        expect(stderr).not.toContain('✓ Canceled');
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:cancel', value: 'cancel speed-insights-plus' },
          { key: 'argument:addon', value: 'speed-insights-plus' },
          { key: 'argument:project', value: '[REDACTED]' },
          { key: 'output:addon-result', value: 'failed' },
          { key: 'output:addon-project-id', value: 'prj_123' },
        ]);
      });

      it('writes one error document with --json and exits 1', async () => {
        useMyProject();
        useToggle(true);
        exitThrows();

        client.setArgv(
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        await expect(project(client)).rejects.toThrow('exit:1');
        // With --json stdout holds only a result, so the error is on stderr.
        expect(client.stdout.getFullOutput()).toBe('');
        expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'command_failed',
        });
      });
    });

    describe('the project is always named', () => {
      it('cancels nothing for a linked folder when no project is named', async () => {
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
        const requests = useToggle();

        client.setArgv('project', 'cancel', 'speed-insights-plus');
        try {
          expect(await project(client)).toBe(2);
          expect(requests).toEqual([]);
          await expect(client.stderr).toOutput(
            'Missing project name. Usage: `vercel project cancel speed-insights-plus <name>`. The project is never taken from the linked folder.'
          );
        } finally {
          client.cwd = prevCwd;
        }
      });
    });

    describe('without a terminal the team is explicit', () => {
      it('cancels for an agent that passes --scope, with no confirmation', async () => {
        useMyProject();
        const requests = useToggle();
        client.isAgent = true;
        client.nonInteractive = true;
        client.stdin.isTTY = false;

        client.setArgv(
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project',
          '--scope',
          'my-team',
          '--non-interactive'
        );
        expect(await project(client)).toBe(0);
        expect(requests).toEqual([
          { projectId: 'prj_123', body: { value: false } },
        ]);
        expect(client.stderr.getFullOutput()).toMatch(
          /✓ Canceled\s+Speed Insights Plus/
        );
      });

      it('cancels nothing for an agent on several teams that names none', async () => {
        const team = useTeam();
        createTeam();
        useMyProject();
        const requests = useToggle();
        exitThrows();
        client.isAgent = true;
        client.nonInteractive = true;
        client.config.currentTeam = team.id;

        client.setArgv(
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project',
          '--non-interactive'
        );
        await expect(project(client)).rejects.toThrow('exit:2');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'missing_scope',
        });
        expect(requests).toEqual([]);
      });
    });

    it("cancels nothing at a terminal when the folder's vercel.json set the team", async () => {
      const team = useTeam();
      createTeam();
      useMyProject();
      const requests = useToggle();
      client.config.currentTeam = team.id;
      client.localConfig = { scope: team.slug };

      client.setArgv('project', 'cancel', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(2);
      expect(requests).toEqual([]);
      await expect(client.stderr).toOutput(
        "Can't run `vercel project cancel speed-insights-plus` with the team that this folder's vercel.json sets. Pass --scope <team>."
      );
    });

    it('pins the buy-again command to the team that owns the project', async () => {
      useMyProject({ accountId: 'team_owner' });
      teamCache.set('team_owner', {
        id: 'team_owner',
        slug: 'owner-team',
      } as Team);
      useToggle();

      client.setArgv('project', 'cancel', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        'vercel project buy speed-insights-plus my-project --scope owner-team\n'
      );
    });

    it('returns 1 when the project is not found', async () => {
      useUser();
      useMyProject();
      useUnknownProject();
      const requests = useToggle();

      client.setArgv(
        'project',
        'cancel',
        'speed-insights-plus',
        'does-not-exist'
      );
      expect(await project(client)).toBe(1);
      expect(requests).toEqual([]);
    });

    it('returns 2 when more than one project is named', async () => {
      client.setArgv('project', 'cancel', 'speed-insights-plus', 'a', 'b');
      expect(await project(client)).toBe(2);
      await expect(client.stderr).toOutput(
        'Invalid number of arguments. Usage: `vercel project cancel speed-insights-plus <name>`'
      );
    });
  });

  describe('password-protection', () => {
    const nonGetCalls = (fetch: { mock: { calls: unknown[][] } }) =>
      fetch.mock.calls.filter(([, opts]) => {
        const method = (opts as { method?: string } | undefined)?.method;
        return method && method !== 'GET';
      });

    function useProtectedProject(extra: Record<string, unknown> = {}) {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        passwordProtection: { deploymentType: 'all' },
        ...extra,
      } as typeof defaultProject);
    }

    it('cancels it for a named project without a confirmation', async () => {
      useProtectedProject();
      const fetch = vi.spyOn(client, 'fetch');
      const typed = vi.spyOn(client.input, 'text');
      const confirmed = vi.spyOn(client.input, 'confirm');

      client.setArgv('project', 'cancel', 'password-protection', 'my-project');
      expect(await project(client)).toBe(0);
      expect(typed).not.toHaveBeenCalled();
      expect(confirmed).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledWith(
        '/v9/projects/prj_123',
        expect.objectContaining({
          method: 'PATCH',
          body: { passwordProtection: null },
        })
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(/✓ Canceled\s+Password Protection/);
      expect(stderr).toMatch(/Project\s+my-project/);
      expect(stderr).toContain('Its deployments no longer ask for a password.');
      expect(stderr).toContain('ends with the current billing period.');
      expect(stderr).toContain(
        'vercel project buy password-protection my-project\n'
      );
      expect(stderr).not.toContain('is deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:cancel',
          value: 'cancel password-protection',
        },
        { key: 'argument:addon', value: 'password-protection' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'canceled' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('prints one JSON document with --json', async () => {
      useProtectedProject();
      vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'cancel',
        'password-protection',
        'my-project',
        '--json'
      );
      expect(await project(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        project: { id: 'prj_123', name: 'my-project' },
        addon: 'password-protection',
        outcome: 'canceled',
        next: [
          {
            command: 'vercel project buy password-protection my-project',
            argv: [
              'vercel',
              'project',
              'buy',
              'password-protection',
              'my-project',
            ],
            when: 'Buy Password Protection for this project again',
          },
        ],
      });
    });

    it('sends nothing for a project that does not have it', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'cancel', 'password-protection', 'my-project');
      expect(await project(client)).toBe(0);
      expect(nonGetCalls(fetch)).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "my-project doesn't have Password Protection. Nothing was canceled."
      );
      expect(stderr).not.toContain('✓ Canceled');
    });

    it('cancels nothing for a linked folder when no project is named', async () => {
      const team = useTeam('team_linked');
      useUser();
      useProtectedProject({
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

      client.setArgv('project', 'cancel', 'password-protection');
      try {
        expect(await project(client)).toBe(2);
        expect(nonGetCalls(fetch)).toEqual([]);
      } finally {
        client.cwd = prevCwd;
      }
    });

    it('cancels for an agent that passes --scope, and nothing for one that names no team', async () => {
      const team = useTeam();
      createTeam();
      useProtectedProject();
      const fetch = vi.spyOn(client, 'fetch');
      exitThrows();
      client.isAgent = true;
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.config.currentTeam = team.id;

      client.setArgv(
        'project',
        'cancel',
        'password-protection',
        'my-project',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('exit:2');
      expect(nonGetCalls(fetch)).toEqual([]);

      client.setArgv(
        'project',
        'cancel',
        'password-protection',
        'my-project',
        '--scope',
        team.slug,
        '--non-interactive'
      );
      expect(await project(client)).toBe(0);
      expect(nonGetCalls(fetch)).toHaveLength(1);
    });

    it('returns 2 when more than one project is named', async () => {
      client.setArgv('project', 'cancel', 'password-protection', 'a', 'b');
      expect(await project(client)).toBe(2);
      await expect(client.stderr).toOutput(
        'Invalid number of arguments. Usage: `vercel project cancel password-protection <name>`'
      );
    });
  });
});
