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

describe('project buy', () => {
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
    client.setArgv('project', 'buy');
    expect(await project(client)).toBe(2);
    await expect(client.stderr).toOutput(
      'Missing add-on. Add-ons you can buy for a project: speed-insights-plus'
    );
  });

  it('returns 2 for an unknown add-on', async () => {
    client.setArgv('project', 'buy', 'speed-insights', 'my-project');
    expect(await project(client)).toBe(2);
    await expect(client.stderr).toOutput(
      'Unknown add-on "speed-insights". Add-ons you can buy for a project: speed-insights-plus'
    );
    // An add-on the group doesn't have is user input, so it is redacted.
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:buy', value: 'buy' },
      { key: 'argument:addon', value: '[REDACTED]' },
    ]);
  });

  describe('speed-insights-plus', () => {
    /**
     * Answers the toggle request. `changed` is whether the request bought it;
     * `null` leaves it out, as an API build from before it did.
     */
    function useToggle(value = true, changed: boolean | null = true) {
      const requests: { projectId: unknown; body: unknown }[] = [];
      client.scenario.post('/speed-insights/toggle', (req, res) => {
        requests.push({ projectId: req.query.projectId, body: req.body });
        res.json(changed === null ? { value } : { value, changed });
      });
      return requests;
    }

    it('buys it for a named project without a confirmation', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const requests = useToggle();

      client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(0);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(requests).toEqual([
        { projectId: 'prj_123', body: { value: true } },
      ]);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(/✓ Bought\s+Speed Insights Plus/);
      expect(stderr).toMatch(/Project\s+my-project/);
      expect(stderr).toContain(
        'To cancel it and return to the Speed Insights free tier:'
      );
      expect(stderr).toContain(
        'vercel project cancel speed-insights-plus my-project'
      );
      expect(stderr).not.toContain('is deprecated');
      expect(stderr).not.toContain('will incur charges');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'bought' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('reads the add-on after an option', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const requests = useToggle();

      client.setArgv(
        'project',
        'buy',
        '--json',
        'speed-insights-plus',
        'my-project'
      );
      expect(await project(client)).toBe(0);
      expect(requests).toHaveLength(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        addon: 'speed-insights-plus',
        outcome: 'bought',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'bought' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    describe('the project is always named', () => {
      it('buys nothing for a linked folder when no project is named', async () => {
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

        client.setArgv('project', 'buy', 'speed-insights-plus');
        try {
          expect(await project(client)).toBe(2);
          expect(requests).toEqual([]);
          await expect(client.stderr).toOutput(
            'Missing project name. Usage: `vercel project buy speed-insights-plus <name>`. The project is never taken from the linked folder.'
          );
        } finally {
          client.cwd = prevCwd;
        }
      });

      it('tells an agent which argument is missing', async () => {
        const requests = useToggle();
        exitThrows();
        client.nonInteractive = true;
        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          '--non-interactive'
        );
        await expect(project(client)).rejects.toThrow('exit:2');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'missing_arguments',
          next: [
            {
              command:
                'vercel project buy speed-insights-plus <name> --non-interactive',
            },
          ],
        });
        expect(requests).toEqual([]);
      });
    });

    describe('without a terminal the team is explicit', () => {
      it('buys for an agent that passes --scope, with no confirmation', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.isAgent = true;
        client.nonInteractive = true;
        client.stdin.isTTY = false;

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--scope',
          'my-team',
          '--non-interactive'
        );
        expect(await project(client)).toBe(0);
        expect(requests).toEqual([
          { projectId: 'prj_123', body: { value: true } },
        ]);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toMatch(/✓ Bought\s+Speed Insights Plus/);
        expect(stderr).not.toContain('terminal');
        expect(stderr).not.toContain('confirm');
      });

      it('buys nothing for an agent on several teams that names none', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        exitThrows();
        client.isAgent = true;
        client.nonInteractive = true;
        client.config.currentTeam = team.id;

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--non-interactive'
        );
        await expect(project(client)).rejects.toThrow('exit:2');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'missing_scope',
          next: [
            {
              command:
                'vercel project buy speed-insights-plus my-project --scope <TEAM> --non-interactive',
            },
          ],
        });
        expect(requests).toEqual([]);
      });

      it('buys nothing when stdin is not a TTY and no team is named', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.stdin.isTTY = false;
        client.config.currentTeam = team.id;

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(2);
        expect(requests).toEqual([]);
        await expect(client.stderr).toOutput(
          "Can't run `vercel project buy speed-insights-plus` without a team in non-interactive mode. Pass --scope <team>."
        );
      });

      it('buys for a user who has only one team', async () => {
        const team = useTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.stdin.isTTY = false;
        client.config.currentTeam = team.id;

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(requests).toHaveLength(1);
      });

      it('does not ask a person in a terminal for a team with --json', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.config.currentTeam = team.id;

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        expect(await project(client)).toBe(0);
        expect(requests).toHaveLength(1);
      });
    });

    describe("at a terminal the folder's vercel.json never picks the team", () => {
      it('buys nothing when vercel.json set the team of a user on several teams', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.config.currentTeam = team.id;
        client.localConfig = { scope: team.slug };

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(2);
        expect(requests).toEqual([]);
        await expect(client.stderr).toOutput(
          "Can't run `vercel project buy speed-insights-plus` with the team that this folder's vercel.json sets. Pass --scope <team>."
        );
      });

      it('buys when the run names the team itself', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.config.currentTeam = team.id;
        client.localConfig = { scope: 'another-team' };

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--scope',
          'my-team'
        );
        expect(await project(client)).toBe(0);
        expect(requests).toHaveLength(1);
      });

      it('buys for a user whose only team it is', async () => {
        const team = useTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle();
        client.config.currentTeam = team.id;
        client.localConfig = { scope: team.slug };

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(requests).toHaveLength(1);
      });
    });

    describe('the cancel command it prints is pinned to the team that owns the project', () => {
      function useTeamProject() {
        useProject({
          ...defaultProject,
          id: 'prj_123',
          name: 'my-project',
          accountId: 'team_owner',
        });
      }

      it('uses the team slug when a lookup cached it', async () => {
        useTeamProject();
        teamCache.set('team_owner', {
          id: 'team_owner',
          slug: 'owner-team',
        } as Team);
        useToggle();

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(client.stderr.getFullOutput()).toContain(
          'vercel project cancel speed-insights-plus my-project --scope owner-team\n'
        );
      });

      it('falls back to the team ID when the team cannot be read', async () => {
        useTeamProject();
        useToggle();

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(client.stderr.getFullOutput()).toContain(
          'vercel project cancel speed-insights-plus my-project --scope team_owner\n'
        );
      });

      it('adds the owning team to the JSON next step', async () => {
        useTeamProject();
        teamCache.set('team_owner', {
          id: 'team_owner',
          slug: 'owner-team',
        } as Team);
        useToggle();

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        expect(await project(client)).toBe(0);
        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          project: { id: 'prj_123', name: 'my-project' },
          addon: 'speed-insights-plus',
          outcome: 'bought',
          next: [
            {
              command:
                'vercel project cancel speed-insights-plus my-project --scope owner-team',
              argv: [
                'vercel',
                'project',
                'cancel',
                'speed-insights-plus',
                'my-project',
                '--scope',
                'owner-team',
              ],
              when: 'Cancel Speed Insights Plus for this project',
            },
          ],
        });
        expect(client.stderr.getFullOutput()).not.toContain('Bought');
      });

      it('repeats the team the run was given once, and keeps its other options', async () => {
        useTeamProject();
        useToggle();

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--debug',
          '--scope',
          'owner-team',
          '--json'
        );
        expect(await project(client)).toBe(0);
        const [next] = JSON.parse(client.stdout.getFullOutput()).next;
        expect(next.argv).toEqual([
          'vercel',
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project',
          '--scope',
          'owner-team',
          '--debug',
        ]);
      });

      it('looks the team slug up when the run names no team', async () => {
        useTeamProject();
        client.scenario.get('/teams/team_owner', (_req, res) => {
          res.json({ id: 'team_owner', slug: 'looked-up-team' });
        });
        useToggle();

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(client.stderr.getFullOutput()).toContain(
          'vercel project cancel speed-insights-plus my-project --scope looked-up-team\n'
        );
      });

      it('adds no team for a project on a personal account', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        useToggle();

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        expect(await project(client)).toBe(0);
        const [next] = JSON.parse(client.stdout.getFullOutput()).next;
        expect(next.argv).toEqual([
          'vercel',
          'project',
          'cancel',
          'speed-insights-plus',
          'my-project',
        ]);
      });
    });

    describe('the outcome is the one the API reports', () => {
      it('reports nothing new when the API says the project already had it', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const requests = useToggle(true, false);

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        expect(requests).toHaveLength(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'my-project already has Speed Insights Plus. Nothing new was bought.'
        );
        expect(stderr).toContain(
          'vercel project cancel speed-insights-plus my-project'
        );
        expect(stderr).not.toContain('✓ Bought');
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
          { key: 'argument:addon', value: 'speed-insights-plus' },
          { key: 'argument:project', value: '[REDACTED]' },
          { key: 'output:addon-result', value: 'already_active' },
          { key: 'output:addon-project-id', value: 'prj_123' },
        ]);
      });

      it('reports "unchanged" in JSON when the API says the project already had it', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        useToggle(true, false);

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        expect(await project(client)).toBe(0);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          outcome: 'unchanged',
        });
      });

      it("doesn't work the outcome out from the project it read", async () => {
        // The project looks like it has Speed Insights Plus, and the API says
        // that this request bought it.
        useProject({
          ...defaultProject,
          id: 'prj_123',
          name: 'my-project',
          speedInsights: { enabledAt: 2000 },
        } as typeof defaultProject);
        useToggle(true, true);

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--json'
        );
        expect(await project(client)).toBe(0);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          outcome: 'bought',
        });
      });

      it('reports a purchase when the API does not say whether it changed', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        useToggle(true, null);

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toMatch(/✓ Bought\s+Speed Insights Plus/);
        expect(stderr).not.toContain('Nothing new was bought');
      });
    });

    describe('when the API does not confirm the purchase', () => {
      it('returns 1 and says nothing was bought', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        useToggle(false);

        client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
        expect(await project(client)).toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'The API did not confirm Speed Insights Plus for my-project. Nothing was bought.'
        );
        expect(stderr).not.toContain('✓ Bought');
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
          { key: 'argument:addon', value: 'speed-insights-plus' },
          { key: 'argument:project', value: '[REDACTED]' },
          { key: 'output:addon-result', value: 'failed' },
          { key: 'output:addon-project-id', value: 'prj_123' },
        ]);
      });

      it('gives an agent a JSON payload', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        useToggle(false);
        exitThrows();
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'buy',
          'speed-insights-plus',
          'my-project',
          '--scope',
          'my-team',
          '--non-interactive'
        );
        await expect(project(client)).rejects.toThrow('exit:1');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'command_failed',
          message:
            'The API did not confirm Speed Insights Plus for my-project. Nothing was bought.',
        });
        // Recorded before the process exits.
        expect(
          client.telemetryEventStore.readonlyEvents.find(
            event => event.key === 'output:addon-result'
          )?.value
        ).toBe('failed');
      });
    });

    it('returns 1 and buys nothing when the plan does not allow it', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      client.scenario.post('/speed-insights/toggle', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'payment_required',
            message:
              'Speed Insights Plus is available on pro and enterprise plans',
          },
        });
      });

      client.setArgv('project', 'buy', 'speed-insights-plus', 'my-project');
      expect(await project(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Speed Insights Plus is available on pro and enterprise plans'
      );
      expect(stderr).not.toContain('Bought');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'failed' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('returns 1 when the project is not found', async () => {
      useUser();
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      useUnknownProject();
      const requests = useToggle();

      client.setArgv('project', 'buy', 'speed-insights-plus', 'does-not-exist');
      expect(await project(client)).toBe(1);
      expect(requests).toEqual([]);
      // Error telemetry records a project that can't be found.
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
        { key: 'argument:addon', value: 'speed-insights-plus' },
        { key: 'argument:project', value: '[REDACTED]' },
      ]);
    });

    it('returns 2 when more than one project is named', async () => {
      client.setArgv('project', 'buy', 'speed-insights-plus', 'a', 'b');
      expect(await project(client)).toBe(2);
      await expect(client.stderr).toOutput(
        'Invalid number of arguments. Usage: `vercel project buy speed-insights-plus <name>`'
      );
    });
  });

  describe('password-protection', () => {
    const nonGetCalls = (fetch: { mock: { calls: unknown[][] } }) =>
      fetch.mock.calls.filter(([, opts]) => {
        const method = (opts as { method?: string } | undefined)?.method;
        return method && method !== 'GET';
      });

    it('buys it for a named project without a confirmation', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');
      const typed = vi.spyOn(client.input, 'text');
      const confirmed = vi.spyOn(client.input, 'confirm');

      client.setArgv('project', 'buy', 'password-protection', 'my-project');
      expect(await project(client)).toBe(0);

      expect(typed).not.toHaveBeenCalled();
      expect(confirmed).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledWith(
        '/v9/projects/prj_123',
        expect.objectContaining({
          method: 'PATCH',
          body: {
            passwordProtection: {
              deploymentType: 'prod_deployment_urls_and_all_previews',
            },
          },
        })
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(/✓ Bought\s+Password Protection/);
      expect(stderr).toMatch(/Project\s+my-project/);
      expect(stderr).toContain('To cancel it:');
      expect(stderr).toContain(
        'vercel project cancel password-protection my-project\n'
      );
      expect(stderr).not.toContain('is deprecated');
      expect(stderr).not.toContain('can incur charges');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:buy',
          value: 'buy password-protection',
        },
        { key: 'argument:addon', value: 'password-protection' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'bought' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('sets the password and never prints it', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        '--protection-password',
        's3cret'
      );
      expect(await project(client)).toBe(0);
      expect(fetch).toHaveBeenCalledWith(
        '/v9/projects/prj_123',
        expect.objectContaining({
          method: 'PATCH',
          body: {
            passwordProtection: {
              deploymentType: 'prod_deployment_urls_and_all_previews',
              password: 's3cret',
            },
          },
        })
      );
      expect(client.stderr.getFullOutput()).not.toContain('s3cret');
      expect(client.stdout.getFullOutput()).not.toContain('s3cret');
    });

    it('never records the password in telemetry', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        '--protection-password',
        's3cret'
      );
      expect(await project(client)).toBe(0);
      const events = client.telemetryEventStore.readonlyEvents;
      expect(events.length).toBeGreaterThan(0);
      expect(JSON.stringify(events)).not.toContain('s3cret');
      expect(events).toContainEqual(
        expect.objectContaining({
          key: 'output:addon-result',
          value: 'bought',
        })
      );
    });

    it('records already_active for a project that has it', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        passwordProtection: {
          deploymentType: 'prod_deployment_urls_and_all_previews',
        },
      } as typeof defaultProject);
      vi.spyOn(client, 'fetch');

      client.setArgv('project', 'buy', 'password-protection', 'my-project');
      expect(await project(client)).toBe(0);
      expect(client.telemetryEventStore.readonlyEvents).toContainEqual(
        expect.objectContaining({
          key: 'output:addon-result',
          value: 'already_active',
        })
      );
    });

    it('reads the add-on after an option and its value', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        '--protection-password',
        's3cret',
        'password-protection',
        'my-project'
      );
      expect(await project(client)).toBe(0);
      expect(nonGetCalls(fetch)).toHaveLength(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:buy',
          value: 'buy password-protection',
        },
        { key: 'argument:addon', value: 'password-protection' },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'output:addon-result', value: 'bought' },
        { key: 'output:addon-project-id', value: 'prj_123' },
      ]);
    });

    it('takes no --yes: there is no confirmation to skip', async () => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        '--yes'
      );
      expect(await project(client)).toBe(2);
      expect(nonGetCalls(fetch)).toEqual([]);
    });

    describe('the project is always named', () => {
      it('buys nothing for a linked folder when no project is named', async () => {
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

        client.setArgv('project', 'buy', 'password-protection');
        try {
          expect(await project(client)).toBe(2);
          expect(nonGetCalls(fetch)).toEqual([]);
          await expect(client.stderr).toOutput(
            'Missing project name. Usage: `vercel project buy password-protection <name>`. The project is never taken from the linked folder.'
          );
        } finally {
          client.cwd = prevCwd;
        }
      });

      it('buys nothing for an agent in a folder named like a project', async () => {
        useUser();
        const cwd = setupTmpDir();
        useProject({
          ...defaultProject,
          id: 'prj_123',
          name: cwd.split('/').pop() as string,
        });
        const prevCwd = client.cwd;
        client.cwd = cwd;
        client.nonInteractive = true;
        const fetch = vi.spyOn(client, 'fetch');
        exitThrows();

        client.setArgv(
          'project',
          'buy',
          'password-protection',
          '--non-interactive'
        );
        try {
          await expect(project(client)).rejects.toThrow('exit:2');
          expect(nonGetCalls(fetch)).toEqual([]);
          expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
            status: 'error',
            reason: 'missing_arguments',
          });
        } finally {
          client.cwd = prevCwd;
        }
      });
    });

    describe('without a terminal the team is explicit', () => {
      it('buys for an agent that passes --scope, with no confirmation', async () => {
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const fetch = vi.spyOn(client, 'fetch');
        client.isAgent = true;
        client.nonInteractive = true;
        client.stdin.isTTY = false;

        client.setArgv(
          'project',
          'buy',
          'password-protection',
          'my-project',
          '--scope',
          'my-team',
          '--non-interactive'
        );
        expect(await project(client)).toBe(0);
        expect(nonGetCalls(fetch)).toHaveLength(1);
        expect(client.stderr.getFullOutput()).toMatch(
          /✓ Bought\s+Password Protection/
        );
      });

      it('buys nothing for an agent on several teams that names none', async () => {
        const team = useTeam();
        createTeam();
        useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
        const fetch = vi.spyOn(client, 'fetch');
        exitThrows();
        client.isAgent = true;
        client.nonInteractive = true;
        client.config.currentTeam = team.id;

        client.setArgv(
          'project',
          'buy',
          'password-protection',
          'my-project',
          '--non-interactive'
        );
        await expect(project(client)).rejects.toThrow('exit:2');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'missing_scope',
        });
        expect(nonGetCalls(fetch)).toEqual([]);
      });
    });

    it('prints one JSON document with --json, with the team that owns the project', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        accountId: 'team_owner',
      });
      teamCache.set('team_owner', {
        id: 'team_owner',
        slug: 'owner-team',
      } as Team);
      vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        '--protection-password',
        's3cret',
        '--json'
      );
      expect(await project(client)).toBe(0);

      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        project: { id: 'prj_123', name: 'my-project' },
        addon: 'password-protection',
        outcome: 'bought',
        next: [
          {
            command:
              'vercel project cancel password-protection my-project --scope owner-team',
            argv: [
              'vercel',
              'project',
              'cancel',
              'password-protection',
              'my-project',
              '--scope',
              'owner-team',
            ],
            when: 'Cancel Password Protection for this project',
          },
        ],
      });
      expect(client.stdout.getFullOutput()).not.toContain('s3cret');
    });

    it('buys nothing new when the project already has it', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        passwordProtection: { deploymentType: 'all' },
      } as typeof defaultProject);
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'buy', 'password-protection', 'my-project');
      expect(await project(client)).toBe(0);
      expect(nonGetCalls(fetch)).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'my-project already has Password Protection. Nothing new was bought.'
      );
      expect(stderr).not.toContain('✓ Bought');
    });

    it('changes the password of a project that already has it, keeping what it covers', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        passwordProtection: { deploymentType: 'all' },
      } as typeof defaultProject);
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        '--protection-password',
        'n3w',
        '--json'
      );
      expect(await project(client)).toBe(0);
      expect(fetch).toHaveBeenCalledWith(
        '/v9/projects/prj_123',
        expect.objectContaining({
          method: 'PATCH',
          body: {
            passwordProtection: { deploymentType: 'all', password: 'n3w' },
          },
        })
      );
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'updated',
      });
    });

    it.each([
      ['', 'expected a non-empty password string'],
      ['x'.repeat(73), 'password must be at most 72 characters'],
    ])('returns 2 and buys nothing for an invalid password %#', async (password, expected) => {
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'buy',
        'password-protection',
        'my-project',
        `--protection-password=${password}`
      );
      expect(await project(client)).toBe(2);
      expect(nonGetCalls(fetch)).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(expected);
    });

    it('returns 1 and buys nothing when the plan does not allow it', async () => {
      // Registered before the project mock so this answer wins.
      client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_password_protection',
            message: 'Password Protection requires a Pro plan.',
          },
        });
      });
      useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });

      client.setArgv('project', 'buy', 'password-protection', 'my-project');
      expect(await project(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Password Protection requires a Pro plan.');
      expect(stderr).not.toContain('Bought');
    });

    it('returns 2 when more than one project is named', async () => {
      client.setArgv('project', 'buy', 'password-protection', 'a', 'b');
      expect(await project(client)).toBe(2);
      await expect(client.stderr).toOutput(
        'Invalid number of arguments. Usage: `vercel project buy password-protection <name>`'
      );
    });
  });

  // `project buy priority` asks a person to confirm, so its tests are with
  // the rest of Priority in priority.test.ts.
});
