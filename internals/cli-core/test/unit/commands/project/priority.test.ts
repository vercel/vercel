import { join } from 'path';
import { outputFile } from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import project from '../../../../src/commands/project';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';

const { ciInfo } = vi.hoisted(() => ({ ciInfo: { isCI: false } }));
vi.mock('ci-info', () => ({ default: ciInfo }));

function usePriorityProject(accountId = 'team_123') {
  useProject({
    ...defaultProject,
    id: 'prj_123',
    name: 'my-project',
    accountId,
  });
}

function useTeamScope(
  plan = 'pro',
  status = 'active',
  billingExtras: Record<string, unknown> = {}
) {
  client.config.currentTeam = 'team_123';
  client.scenario.get('/v2/user', (_req, res) => {
    res.json({ user: { id: 'user_123', username: 'testuser' } });
  });
  client.scenario.get('/teams/team_123', (_req, res) => {
    res.json({
      id: 'team_123',
      slug: 'my-team',
      name: 'My Team',
      billing: {
        plan,
        status,
        period: { start: 0, end: 0 },
        addons: [],
        ...billingExtras,
      },
    });
  });
}

function usePriorityEndpoint() {
  let request: {
    projectId?: string;
    enabled?: boolean;
    teamId?: string;
  } = {};
  client.scenario.post('/v1/security/priority', (req, res) => {
    request = {
      projectId:
        typeof req.query.projectId === 'string'
          ? req.query.projectId
          : undefined,
      enabled: req.body?.enabled,
      teamId:
        typeof req.query.teamId === 'string' ? req.query.teamId : undefined,
    };
    res.json({ enabled: req.body?.enabled, projectId: req.query.projectId });
  });
  return () => request;
}

describe('project priority', () => {
  beforeEach(() => {
    teamCache.clear();
    ciInfo.isCI = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('upgrades a named project to Priority after confirmation', async () => {
    usePriorityProject();
    useTeamScope();
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(confirmSpy).toHaveBeenCalledWith(
      'Upgrade my-project on my-team to Priority?',
      false
    );
    expect(getRequest()).toEqual({
      projectId: 'prj_123',
      enabled: true,
      teamId: 'team_123',
    });
    await expect(client.stderr).toOutput('on team my-team (My Team)');
    const out = client.stderr.getFullOutput();
    expect(out).toMatch(/✓ Bought\s+Priority/);
    expect(out).toContain(
      'vercel project cancel priority my-project --scope my-team'
    );
    expect(out).not.toContain('is deprecated');
    expect(out).toContain(
      'to Priority adds $200.00/month to your subscription'
    );
    expect(out).toContain(
      'You may also be charged a prorated amount for the rest of this billing period.'
    );
    expect(out).toContain('Firewall and BotID anomaly alerts');
    expect(out).toContain(
      'Upgrading means that you accept https://vercel.com/docs/release-phases/public-beta-agreement'
    );
    expect(out).not.toContain('will incur charges');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:buy',
        value: 'buy priority',
      },
      { key: 'argument:addon', value: 'priority' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'bought' },
      { key: 'output:addon-project-id', value: 'prj_123' },
    ]);
  });

  it('records a declined buy without buying', async () => {
    usePriorityProject();
    useTeamScope();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    expect(await project(client)).toBe(0);
    expect(getRequest()).toEqual({});
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:buy', value: 'buy priority' },
      { key: 'argument:addon', value: 'priority' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'declined' },
      { key: 'output:addon-project-id', value: 'prj_123' },
    ]);
  });

  it.each([
    ['pro', true],
    ['enterprise', false],
  ])('lists the OWASP core ruleset for %s only when Priority adds it', async (plan, listed) => {
    usePriorityProject();
    useTeamScope(plan);
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

    for (const action of ['buy', 'cancel']) {
      client.setArgv('project', action, 'priority', 'my-project');
      expect(await project(client)).toBe(0);
    }
    const out = client.stderr.getFullOutput();
    expect(out).toContain(
      'Page Integrity for client-side monitoring of scripts and connections on your pages'
    );
    expect(out).not.toContain('On Pro:');
    expect(out.includes('The OWASP core ruleset and User Agent')).toBe(listed);
    expect(out.includes('The OWASP core ruleset turns off')).toBe(listed);
  });

  it.each([
    'buy',
    'cancel',
  ])('shows the team rate when confirming %s interactively', async action => {
    usePriorityProject();
    useTeamScope('pro', 'active', {
      currency: 'eur',
      invoiceItems: { securityPlus: { price: 150_00 } },
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

    client.setArgv('project', action, 'priority', 'my-project');
    expect(await project(client)).toBe(0);
    const out = client.stderr.getFullOutput();
    expect(out).toContain('€150.00/month');
    expect(out).not.toContain('$200.00');
  });

  it('returns a structured error with --json when the API rejects the change', async () => {
    usePriorityProject();
    useTeamScope();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    client.scenario.post('/v1/security/priority', (_req, res) => {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'Not allowed to change Priority for this project.',
        },
      });
    });

    client.setArgv('project', 'buy', 'priority', 'my-project', '--json');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'forbidden',
      message: 'Not allowed to change Priority for this project.',
    });
    expect(client.stderr.getFullOutput()).not.toContain('could not be enabled');
  });

  it('returns a structured plan error with --json before prompting', async () => {
    usePriorityProject();
    useTeamScope('hobby');
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);

    client.setArgv('project', 'buy', 'priority', 'my-project', '--json');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'plan_upgrade_required',
    });
    expect(payload.next?.[0]?.command).toContain('buy pro');
    expect(payload.next?.[0]?.command).toContain('--scope my-team');
    expect(client.stderr.getFullOutput()).not.toContain(
      'Priority Projects are only available'
    );
    expect(payload.data?.priority).toMatchObject({
      price: '$200.00/month',
      docsUrl: 'https://vercel.com/docs/vercel-firewall/priority-projects',
    });
    expect(payload.data?.priority.features).toContain(
      'Firewall and BotID anomaly alerts'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Priority adds');
  });

  it('outputs JSON with --json after confirmation', async () => {
    usePriorityProject();
    useTeamScope();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project', '--json');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
      project: { id: 'prj_123', name: 'my-project' },
      team: { id: 'team_123', slug: 'my-team' },
      addon: 'priority',
      outcome: 'bought',
      next: [
        {
          command: 'vercel project cancel priority my-project --scope my-team',
          argv: [
            'vercel',
            'project',
            'cancel',
            'priority',
            'my-project',
            '--scope',
            'my-team',
          ],
          when: 'Cancel Priority for this project',
        },
      ],
    });
  });

  it('cancels without charging when the user declines confirmation', async () => {
    usePriorityProject();
    useTeamScope();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(getRequest()).toEqual({});
    await expect(client.stderr).toOutput('Canceled');
  });

  it('refuses to charge non-interactively and emits an action_required payload', async () => {
    usePriorityProject();
    useTeamScope();

    client.nonInteractive = true;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    const getRequest = usePriorityEndpoint();

    client.setArgv(
      'project',
      'buy',
      'priority',
      'my-project',
      '--non-interactive'
    );

    await expect(project(client)).rejects.toThrow('__exit__');

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      action: 'confirmation_required',
      userActionRequired: true,
    });
    expect(payload.next?.[0]?.command).toBe(
      'vercel project buy priority my-project'
    );
    expect(payload.next?.[0]?.command).not.toContain('--yes');
    expect(payload.next?.[0]?.when).toContain('interactive terminal');
    expect(payload.hint).toMatch(/cannot be automated/i);
    expect(payload.message).not.toContain('/month');
    expect(payload.message).toContain(
      'https://vercel.com/docs/release-phases/public-beta-agreement'
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getRequest()).toEqual({});
  });

  describe.each(['buy', 'cancel'])('%s pricing privacy', action => {
    it.each([
      'captured stderr',
      'CI pseudo-terminal',
      'detected agent',
      'agent with explicit interaction',
      'JSON on a TTY',
    ])('omits the configured rate with %s even when confirmation is reachable', async mode => {
      usePriorityProject();
      useTeamScope('pro', 'active', {
        currency: 'eur',
        invoiceItems: { securityPlus: { price: 137_49 } },
      });
      client.stdin.isTTY = true;
      client.stderr.isTTY = mode !== 'captured stderr';
      if (mode === 'CI pseudo-terminal') {
        vi.stubEnv('CI', '1');
        ciInfo.isCI = true;
      }
      client.isAgent = mode.includes('agent');
      client.nonInteractive = false;
      const confirmSpy = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValue(false);
      const getRequest = usePriorityEndpoint();
      client.setArgv(
        'project',
        action,
        'priority',
        'my-project',
        ...(mode === 'agent with explicit interaction'
          ? ['--non-interactive=false']
          : []),
        ...(mode === 'JSON on a TTY' ? ['--json'] : [])
      );

      expect(await project(client)).toBe(0);
      expect(confirmSpy).toHaveBeenCalledWith(expect.any(String), false);
      const out = client.stdout.getFullOutput() + client.stderr.getFullOutput();
      expect(out).not.toContain('137.49');
      expect(out).not.toContain('13749');
      expect(out).not.toContain('/month');
      expect(out).toContain('billing dashboard');
      expect(getRequest()).toEqual({});
    });

    it('shows the configured rate when only stdout is redirected', async () => {
      usePriorityProject();
      useTeamScope('pro', 'active', {
        invoiceItems: { securityPlus: { price: 137_49 } },
      });
      client.stdout.isTTY = false;
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
      client.setArgv('project', action, 'priority', 'my-project');

      expect(await project(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain('$137.49/month');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each([
      'agent',
      'json',
      'human',
    ])('keeps the team rate out of non-interactive %s output', async mode => {
      usePriorityProject();
      useTeamScope('pro', 'active', {
        currency: 'eur',
        invoiceItems: { securityPlus: { price: 137_49 } },
      });
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const getRequest = usePriorityEndpoint();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('__exit__');
      }) as never);
      client.nonInteractive = mode === 'agent';
      client.stdin.isTTY = mode === 'agent';
      client.setArgv(
        'project',
        action,
        'priority',
        'my-project',
        // Without a terminal, `cancel` needs the team named.
        ...(action === 'cancel' ? ['--scope', 'my-team'] : []),
        ...(mode === 'agent' ? ['--non-interactive'] : []),
        ...(mode === 'json' ? ['--json'] : [])
      );

      if (action === 'buy') {
        // Nothing is bought without a terminal.
        if (mode === 'agent') {
          await expect(project(client)).rejects.toThrow('__exit__');
          expect(exitSpy).toHaveBeenCalledWith(1);
        } else {
          expect(await project(client)).toBe(1);
        }
      } else {
        // Canceling stops until `--confirm-name` approves it.
        expect(await project(client)).toBe(2);
      }

      const stdout = client.stdout.getFullOutput();
      const output = stdout + client.stderr.getFullOutput();
      expect(output).not.toContain('137.49');
      expect(output).not.toContain('13749');
      expect(output).not.toContain('/month');
      if (mode !== 'human') {
        const payload = JSON.parse(stdout);
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
        });
        if (action === 'buy') {
          expect(payload.message).toContain('my-project on team my-team');
          expect(payload.message).toContain('review pricing');
          expect(payload.next[0].command).toContain(
            'project buy priority my-project'
          );
        } else {
          // The preview lists what stops and never the team's rate.
          expect(payload.message).toBe(
            "Can't cancel Priority for project my-project without approval."
          );
          expect(payload.data.effects).toContain('Page Integrity turns off');
          expect(payload.next[0].command).toContain(
            'project cancel priority my-project'
          );
          expect(payload.next[0].command).toContain(
            '--confirm-name my-project'
          );
        }
      }
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(getRequest()).toEqual({});
    });
  });

  it('uses only public pricing in the Hobby plan structured response', async () => {
    usePriorityProject();
    useTeamScope('hobby', 'active', {
      currency: 'eur',
      invoiceItems: { securityPlus: { price: 137_49 } },
    });
    client.stdin.isTTY = false;
    const confirmSpy = vi.spyOn(client.input, 'confirm');
    const getRequest = usePriorityEndpoint();
    client.setArgv('project', 'buy', 'priority', 'my-project', '--json');

    expect(await project(client)).toBe(1);
    const stdout = client.stdout.getFullOutput();
    const payload = JSON.parse(stdout);
    expect(payload.reason).toBe('plan_upgrade_required');
    expect(payload.data.priority.price).toBe('$200.00/month');
    expect(stdout + client.stderr.getFullOutput()).not.toContain('137.49');
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(getRequest()).toEqual({});
  });

  it('refuses --yes rather than treating it as consent', async () => {
    usePriorityProject();
    client.nonInteractive = true;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    const getRequest = usePriorityEndpoint();

    client.setArgv(
      'project',
      'buy',
      'priority',
      'my-project',
      '--yes',
      '--non-interactive'
    );

    await expect(project(client)).rejects.toThrow('__exit__');
    expect(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    ).toMatch(/unknown|unexpected|--yes/i);
    expect(getRequest()).toEqual({});
    expect(exitSpy).toHaveBeenCalled();
  });

  it('returns a structured confirmation error with --json when stdin is not a TTY', async () => {
    usePriorityProject();
    useTeamScope();
    client.stdin.isTTY = false;

    client.setArgv('project', 'buy', 'priority', 'my-project', '--json');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
    });
    expect(payload.message).toContain('my-project on team my-team');
    expect(client.stderr.getFullOutput()).not.toContain(
      'must be run interactively'
    );
  });

  it('refuses to charge when stdin is not a TTY (no payload, human error)', async () => {
    usePriorityProject();
    useTeamScope();
    client.stdin.isTTY = false;
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    expect(getRequest()).toEqual({});
    expect(client.stdout.getFullOutput().trim()).toBe('');
    await expect(client.stderr).toOutput(
      'This command must be run interactively'
    );
  });

  it('returns 2 when the action is missing or invalid', async () => {
    client.setArgv('project', 'priority', 'bogus');
    const exitCode = await project(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput(
      '`vercel project priority` is deprecated. Buy Priority with `vercel project buy priority <name>`, and cancel it with `vercel project cancel priority <name>`.'
    );
  });

  it('returns 2 for invalid flags', async () => {
    client.setArgv('project', 'priority', 'enable', '--bogus');
    const exitCode = await project(client);
    expect(exitCode).toBe(2);
  });

  it('returns 2 for invalid output format', async () => {
    client.setArgv('project', 'priority', 'enable', '--format', 'xml');
    const exitCode = await project(client);
    expect(exitCode).toBe(2);
  });

  it('returns 1 when the project is not found', async () => {
    useUnknownProject();
    useTeamScope();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    client.setArgv('project', 'buy', 'priority', 'does-not-exist');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    await expect(client.stderr).toOutput('does-not-exist');
  });

  it('refuses on the Hobby plan without prompting or charging', async () => {
    usePriorityProject();
    useTeamScope('hobby');
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(getRequest()).toEqual({});
    const out = client.stderr.getFullOutput();
    expect(out).toContain(
      'Priority Projects are only available on Pro or Enterprise team plans.'
    );
    expect(out).toContain(
      'On Pro, Priority costs $200.00/month per project and adds:'
    );
    expect(out).toContain('Firewall and BotID anomaly alerts');
    expect(out).toContain(
      'The OWASP core ruleset and User Agent or header rate limiting keys'
    );
    expect(out).not.toContain('On Pro:');
    expect(out).toContain('buy pro');
    expect(out).toContain('project buy priority');
  });

  it('sends a Hobby agent to buy pro, not to confirm enable', async () => {
    usePriorityProject();
    useTeamScope('hobby');
    client.nonInteractive = true;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    const getRequest = usePriorityEndpoint();

    client.setArgv(
      'project',
      'buy',
      'priority',
      'my-project',
      '--non-interactive'
    );

    await expect(project(client)).rejects.toThrow('__exit__');

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'plan_upgrade_required',
      userActionRequired: true,
    });
    expect(payload.message).toContain('Priority Projects');
    expect(payload.next?.[0]?.command).toContain('buy pro');
    expect(payload.next?.[0]?.command).not.toContain('project buy priority');
    expect(payload.next?.[0]?.command).not.toContain('--yes');
    expect(payload.next?.[0]?.when).toMatch(/approved/);
    expect(payload.hint).toContain('buy pro');
    expect(payload.hint).toContain('project buy priority');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getRequest()).toEqual({});
  });

  it('scopes buy pro to the project team, not the selected one', async () => {
    usePriorityProject();
    useTeamScope('hobby');
    // A linked directory leaves the globally selected team alone; `buy pro`
    // run on its own would upgrade that team instead.
    client.config.currentTeam = 'team_selected';
    client.nonInteractive = true;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    const getRequest = usePriorityEndpoint();

    client.setArgv(
      'project',
      'buy',
      'priority',
      'my-project',
      '--non-interactive'
    );

    await expect(project(client)).rejects.toThrow('__exit__');

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.next?.[0]?.command).toBe('vercel buy pro --scope my-team');
    expect(payload.hint).toContain('buy pro --scope my-team');
    expect(payload.hint).toContain(
      'project buy priority my-project --scope my-team'
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getRequest()).toEqual({});
  });

  it('refuses during a Pro trial without charging', async () => {
    usePriorityProject();
    useTeamScope('pro', 'trialing');
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'buy', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(getRequest()).toEqual({});
    await expect(client.stderr).toOutput(
      'Priority project is not available during the Pro trial period.'
    );
  });

  it('cancels Priority for a named project after confirmation', async () => {
    usePriorityProject();
    useTeamScope();
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'cancel', 'priority', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(confirmSpy).toHaveBeenCalledWith(
      'Remove Priority from my-project on my-team?',
      false
    );
    expect(getRequest()).toEqual({
      projectId: 'prj_123',
      enabled: false,
      teamId: 'team_123',
    });
    await expect(client.stderr).toOutput('on team my-team (My Team)');
    const out = client.stderr.getFullOutput();
    expect(out).toMatch(/✓ Canceled\s+Priority/);
    expect(out).toContain(
      'vercel project buy priority my-project --scope my-team'
    );
    expect(out).not.toContain('is deprecated');
    expect(out).toContain('stops its $200.00/month Priority charge');
    expect(out).toContain(
      'Firewall rules that use bot or response conditions stop running'
    );
    expect(out).not.toContain('additional bot signals');
    expect(out).not.toContain('retention');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:cancel',
        value: 'cancel priority',
      },
      { key: 'argument:addon', value: 'priority' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'not_active' },
      { key: 'output:addon-project-id', value: 'prj_123' },
    ]);
  });

  it('the deprecated disable still resolves the linked project and cancels after confirmation', async () => {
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
    client.cwd = cwd;
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(true);
    const getRequest = usePriorityEndpoint();

    client.setArgv('project', 'priority', 'disable');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(confirmSpy).toHaveBeenCalledWith(
      `Remove Priority from linked-project on ${team.slug}?`,
      false
    );
    expect(getRequest()).toEqual({
      projectId: 'prj_linked',
      enabled: false,
      teamId: team.id,
    });
    await expect(client.stderr).toOutput(
      'Priority project is disabled for linked-project.'
    );
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel project priority disable` is deprecated. Use `vercel project cancel priority`.'
    );
  });

  describe('the deprecated enable name', () => {
    afterEach(() => {
      client.nonInteractive = false;
    });

    it('buys nothing in a terminal and prints the exact buy command', async () => {
      usePriorityProject();
      useTeamScope();
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const getRequest = usePriorityEndpoint();

      const fetch = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'priority', 'enable', 'my-project');
      expect(await project(client)).toBe(1);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(getRequest()).toEqual({});
      // Nothing is looked up: not the link, not the project, not the team.
      expect(fetch).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '`vercel project priority enable` is deprecated. Use `vercel project buy priority`.'
      );
      expect(stderr).toContain(
        '`vercel project priority enable` no longer buys Priority. Nothing was bought. Run `vercel project buy priority my-project`.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:priority',
          value: 'priority enable',
        },
        { key: 'argument:project', value: '[REDACTED]' },
        { key: 'argument:action', value: 'enable' },
        { key: 'output:addon-result', value: 'deprecated' },
      ]);
    });

    it('buys nothing for an agent and gives it the buy command for a person', async () => {
      usePriorityProject();
      useTeamScope();
      client.nonInteractive = true;
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('__exit__');
      }) as never);
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'priority',
        'enable',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('__exit__');
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        next: [
          {
            command: 'vercel project buy priority my-project --scope my-team',
            when: 'user runs this command in an interactive terminal',
          },
        ],
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(getRequest()).toEqual({});
    });
  });

  describe('the deprecated disable name without a terminal', () => {
    afterEach(() => {
      client.nonInteractive = false;
    });

    it('takes no --confirm-name: only `project cancel priority` does', async () => {
      usePriorityProject();
      useTeamScope();
      client.nonInteractive = true;
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('__exit__');
      }) as never);
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'priority',
        'disable',
        'my-project',
        '--scope',
        'my-team',
        '--confirm-name',
        'my-project',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('__exit__');
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(getRequest()).toEqual({});
    });

    it('changes nothing for an agent and gives it the cancel command', async () => {
      usePriorityProject();
      useTeamScope();
      client.nonInteractive = true;
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('__exit__');
      }) as never);
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'priority',
        'disable',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('__exit__');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        next: [
          {
            command:
              'vercel project cancel priority my-project --scope my-team',
          },
        ],
      });
      expect(getRequest()).toEqual({});
    });

    it('changes nothing when stdin is not a TTY', async () => {
      usePriorityProject();
      useTeamScope();
      client.stdin.isTTY = false;
      const getRequest = usePriorityEndpoint();

      client.setArgv('project', 'priority', 'disable', 'my-project');
      expect(await project(client)).toBe(1);
      expect(getRequest()).toEqual({});
      await expect(client.stderr).toOutput(
        '`vercel project priority disable` is deprecated and changed nothing. Run `vercel project cancel priority my-project`.'
      );
    });
  });

  describe('cancel approved with --confirm-name', () => {
    afterEach(() => {
      client.isAgent = false;
      client.nonInteractive = false;
    });

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      client.stdin.isTTY = false;
    }

    it('lets an agent cancel Priority by naming the project and the team', async () => {
      usePriorityProject();
      useTeamScope();
      asAgent();
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'cancel',
        'priority',
        'my-project',
        '--confirm-name',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      expect(await project(client)).toBe(0);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(getRequest()).toEqual({
        projectId: 'prj_123',
        enabled: false,
        teamId: 'team_123',
      });
      expect(client.stderr.getFullOutput()).toMatch(/✓ Canceled\s+Priority/);
    });

    it('stops an agent that does not name the project, and says what canceling does', async () => {
      usePriorityProject();
      useTeamScope();
      asAgent();
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'cancel',
        'priority',
        'my-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      expect(await project(client)).toBe(2);
      expect(getRequest()).toEqual({});
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
      });
      expect(payload.data.effects).toEqual(
        expect.arrayContaining([
          "Stops the project's Priority charge. The team plan doesn't change.",
          'Page Integrity turns off',
        ])
      );
      expect(payload.next[0].command).toBe(
        'vercel project cancel priority my-project --scope my-team --non-interactive --confirm-name my-project'
      );
      expect(payload.next[0].when).toMatch(/^Only after a human approves/);
    });

    it('changes nothing when the name does not match', async () => {
      usePriorityProject();
      useTeamScope();
      asAgent();
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'cancel',
        'priority',
        'my-project',
        '--confirm-name',
        'another-project',
        '--scope',
        'my-team',
        '--non-interactive'
      );
      expect(await project(client)).toBe(2);
      expect(getRequest()).toEqual({});
    });

    it('cancels nothing for an agent that names the project but no team', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('__exit__');
      }) as never);
      usePriorityProject();
      useTeamScope();
      asAgent();
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'cancel',
        'priority',
        'my-project',
        '--confirm-name',
        'my-project',
        '--non-interactive'
      );
      await expect(project(client)).rejects.toThrow('__exit__');
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'missing_scope',
      });
      expect(getRequest()).toEqual({});
    });

    it('never takes the project from the linked folder', async () => {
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
      client.cwd = cwd;
      const getRequest = usePriorityEndpoint();

      client.setArgv('project', 'cancel', 'priority');
      expect(await project(client)).toBe(2);
      expect(getRequest()).toEqual({});
      await expect(client.stderr).toOutput(
        'Missing project name. Usage: `vercel project cancel priority <name>`. The project is never taken from the linked folder.'
      );
    });

    it('skips the prompt for a person who names the project and the team', async () => {
      usePriorityProject();
      useTeamScope();
      const confirmSpy = vi.spyOn(client.input, 'confirm');
      const getRequest = usePriorityEndpoint();

      client.setArgv(
        'project',
        'cancel',
        'priority',
        'my-project',
        '--confirm-name',
        'my-project',
        '--scope',
        'my-team'
      );
      expect(await project(client)).toBe(0);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(getRequest()).toMatchObject({ enabled: false });
    });

    describe('at a terminal, when the team is not explicit', () => {
      // The team can then come from the folder's `vercel.json`, so the name
      // alone approves nothing: the person sees the team and answers.
      function useSeveralTeams() {
        client.scenario.get('/v1/teams', (_req, res) => {
          res.json({
            teams: [
              { id: 'team_123', slug: 'my-team' },
              { id: 'team_456', slug: 'another-team' },
            ],
          });
        });
      }

      it('still asks a person who names only the project, and shows the team', async () => {
        usePriorityProject();
        useTeamScope();
        useSeveralTeams();
        const confirmSpy = vi
          .spyOn(client.input, 'confirm')
          .mockResolvedValue(true);
        const getRequest = usePriorityEndpoint();

        client.setArgv(
          'project',
          'cancel',
          'priority',
          'my-project',
          '--confirm-name',
          'my-project'
        );
        expect(await project(client)).toBe(0);
        expect(confirmSpy).toHaveBeenCalledWith(
          'Remove Priority from my-project on my-team?',
          false
        );
        expect(getRequest()).toEqual({
          projectId: 'prj_123',
          enabled: false,
          teamId: 'team_123',
        });
      });

      it('cancels nothing when that person says no', async () => {
        usePriorityProject();
        useTeamScope();
        useSeveralTeams();
        vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
        const getRequest = usePriorityEndpoint();

        client.setArgv(
          'project',
          'cancel',
          'priority',
          'my-project',
          '--confirm-name',
          'my-project'
        );
        expect(await project(client)).toBe(0);
        expect(getRequest()).toEqual({});
        expect(client.stderr.getFullOutput()).toContain('Canceled');
      });

      it('changes nothing, and does not ask, when the name does not match', async () => {
        usePriorityProject();
        useTeamScope();
        useSeveralTeams();
        const confirmSpy = vi.spyOn(client.input, 'confirm');
        const getRequest = usePriorityEndpoint();

        client.setArgv(
          'project',
          'cancel',
          'priority',
          'my-project',
          '--confirm-name',
          'another-project'
        );
        expect(await project(client)).toBe(2);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(getRequest()).toEqual({});
      });

      it('skips the prompt for a person whose only team it is', async () => {
        usePriorityProject();
        useTeamScope();
        client.scenario.get('/v1/teams', (_req, res) => {
          res.json({ teams: [{ id: 'team_123', slug: 'my-team' }] });
        });
        const confirmSpy = vi.spyOn(client.input, 'confirm');
        const getRequest = usePriorityEndpoint();

        client.setArgv(
          'project',
          'cancel',
          'priority',
          'my-project',
          '--confirm-name',
          'my-project'
        );
        expect(await project(client)).toBe(0);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(getRequest()).toMatchObject({ enabled: false });
      });
    });
  });
});
