import { beforeEach, describe, expect, it } from 'vitest';
import firewall from '../../../../src/commands/firewall';
import type { FirewallConfigResponse } from '../../../../src/util/firewall/types';
import { client } from '../../../mocks/client';
import {
  capturedRequests,
  createConfig,
  useListFirewallConfigs,
  usePatchDraft,
} from '../../../mocks/firewall';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { setTeamBillingPlan, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';

const CATALOG = {
  bot_protection: { active: false, actions: ['log', 'challenge'] },
  ai_bots: { active: false, actions: ['log', 'deny'] },
  traffic_sources: {
    active: false,
    actions: ['log', 'challenge', 'deny'],
    ruleGroups: {
      traffic_source_tor: { active: false, defaultAction: 'log', name: 'Tor' },
      traffic_source_vpn: { active: false, defaultAction: 'log', name: 'VPN' },
    },
  },
  owasp: {
    active: false,
    actions: ['log', 'deny'],
    ruleGroups: {
      gen: { active: true, defaultAction: 'log', name: 'Generic Attack' },
      php: { active: false, defaultAction: 'log', name: 'PHP Attack' },
      sqli: {
        active: true,
        defaultAction: 'log',
        name: 'SQL Injection Attack',
      },
    },
  },
};

const AI_BOTS_CATEGORIES_CATALOG = {
  ...CATALOG,
  ai_bots: {
    ...CATALOG.ai_bots,
    ruleGroups: {
      ai_assistants: { name: 'AI Assistants' },
      ai_crawlers: { name: 'AI Crawlers' },
    },
  },
};

function useManagedRulesets(
  config: Partial<FirewallConfigResponse> = {},
  catalog: unknown = CATALOG,
  draft: Partial<FirewallConfigResponse> | null = null
) {
  useListFirewallConfigs(
    createConfig(config),
    draft ? createConfig({ ...config, ...draft }) : null
  );
  client.scenario.get('/v1/security/firewall/managed-rules', (_req, res) => {
    res.json(catalog);
  });
}

const OWASP_ON: Partial<FirewallConfigResponse> = {
  managedRules: { owasp: { active: true } },
  crs: {
    gen: { active: true, action: 'log' },
    php: { active: false, action: 'log' },
    sqli: { active: true, action: 'log' },
  },
};

function refuseDraftPatchWith(status: number, code: string, message: string) {
  client.scenario.patch('/v1/security/firewall/config/draft', (_req, res) => {
    res.status(status).json({ error: { code, message } });
  });
}

function refuseDraftPatch(status: number, message: string) {
  refuseDraftPatchWith(status, 'payment_required', message);
}

function run(...args: string[]) {
  client.setArgv('firewall', 'managed-rulesets', ...args);
  return firewall(client);
}

describe('firewall managed-rulesets', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'firewall-test-project',
      name: 'firewall-test',
    });
    client.cwd = setupUnitFixture('commands/firewall');
    client.stdin.isTTY = false;
  });

  describe('list', () => {
    it('lists the WAF rulesets and their groups, with Bot Protection and AI Bots', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run('list');
      expect(exitCode).toEqual(0);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('WAF Managed Rulesets');
      expect(err).toContain('OWASP Core Ruleset');
      expect(err).toContain('SQL Injection Attack');
      expect(err).toContain('Traffic Sources');
      // An off ruleset doesn't list groups that aren't running.
      expect(err).not.toContain('Tor');
      expect(err).toMatch(/Bot Protection\s+Off\s+bot-protection/);
      expect(err).toMatch(/AI Bots\s+Off\s+ai-bots/);
      expect(err).toContain('firewall managed-rulesets enable bot-protection');
      // Names the group the command changes, not "a OWASP Core Ruleset rule group".
      expect(err).toMatch(
        /Change [^\n]+\n[^\n]*managed-rulesets update owasp --group/
      );
      expect(err).not.toContain('rule group\n');
      expect(err).not.toContain('staged changes');
      expect(err).not.toContain('firewall is off');
      expect(err).not.toContain('firewall bot-management');
    });

    it('reads a saved Bot Protection action as it is', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true, action: 'deny' } },
      });
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(
        json.rulesets.find((r: { id: string }) => r.id === 'bot-protection')
      ).toMatchObject({ enabled: true, action: 'deny' });
    });

    it('shows the action of a ruleset without groups', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true, action: 'challenge' } },
      });
      const exitCode = await run('list');
      expect(exitCode).toEqual(0);
      const err = client.stderr.getFullOutput();
      expect(err).toMatch(/Bot Protection\s+Challenge\s+bot-protection/);
      expect(err).toContain(
        'firewall managed-rulesets update bot-protection --action log'
      );
    });

    it('lists AI Bots categories as its rule groups', async () => {
      useManagedRulesets(
        { managedRules: { ai_bots: { active: true, action: 'deny' } } },
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(
        json.rulesets.find((r: { id: string }) => r.id === 'ai-bots')
      ).toMatchObject({
        enabled: true,
        action: null,
        actions: ['log', 'deny', 'off'],
        groups: [
          { id: 'ai-assistants', name: 'AI Assistants', action: 'deny' },
          { id: 'ai-crawlers', name: 'AI Crawlers', action: 'deny' },
        ],
      });
    });

    it('reads an OWASP group from ruleGroups over crs, as the edge does', async () => {
      useManagedRulesets({
        managedRules: {
          owasp: {
            active: true,
            ruleGroups: { sqli: { active: true, action: 'deny' } },
          },
        },
        crs: OWASP_ON.crs,
      });
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.rulesets[0].groups).toContainEqual({
        id: 'sqli',
        ruleGroupId: 'sqli',
        name: 'SQL Injection Attack',
        action: 'deny',
      });
    });

    it('says when the shown state includes staged changes', async () => {
      useManagedRulesets({}, CATALOG, {
        ...OWASP_ON,
        changes: [{ action: 'managedRules.update', id: 'owasp' }],
      });
      const exitCode = await run('list');
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        "Includes staged changes that aren't live yet"
      );
    });

    it('warns when the firewall itself is off', async () => {
      useManagedRulesets({ ...OWASP_ON, firewallEnabled: false });
      const exitCode = await run('list');
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        "The firewall is off for this project, so these managed rulesets don't run"
      );
    });

    it('prints JSON with every group', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.rulesets.map((r: { id: string }) => r.id)).toEqual([
        'owasp',
        'traffic-sources',
        'bot-protection',
        'ai-bots',
      ]);
      expect(json).toMatchObject({ staged: false, firewallEnabled: true });
      expect(json.rulesets[0]).not.toHaveProperty('billedSeparately');
      expect(json.rulesets[0]).toMatchObject({
        id: 'owasp',
        enabled: true,
        actions: ['log', 'deny', 'off'],
        groups: [
          { id: 'gen', name: 'Generic Attack', action: 'log' },
          { id: 'php', name: 'PHP Attack', action: 'off' },
          { id: 'sqli', name: 'SQL Injection Attack', action: 'log' },
        ],
      });
      expect(json.rulesets[2]).toEqual({
        id: 'bot-protection',
        name: 'Bot Protection',
        enabled: false,
        action: 'log',
        actions: ['log', 'challenge', 'off'],
        groups: [],
      });
      expect(json.rulesets[1]).toMatchObject({
        id: 'traffic-sources',
        enabled: false,
      });
    });

    it('reports a ruleset with no saved entry as off, whatever the catalog default', async () => {
      useManagedRulesets(
        {},
        {
          ...CATALOG,
          vercel_ruleset: {
            active: true,
            actions: ['log', 'challenge', 'deny'],
            ruleGroups: {
              react_ruleset: {
                active: true,
                defaultAction: 'deny',
                name: 'React Ruleset',
              },
            },
          },
        }
      );
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(
        json.rulesets.find((r: { id: string }) => r.id === 'vercel-ruleset')
          .enabled
      ).toEqual(false);
    });

    it('suggests turning off an on ruleset that has no groups', async () => {
      useManagedRulesets(
        { managedRules: { vercel_ruleset: { active: true } } },
        { ...CATALOG, vercel_ruleset: { active: true, actions: ['log'] } }
      );
      const exitCode = await run('list');
      expect(exitCode).toEqual(0);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('firewall managed-rulesets disable vercel-ruleset');
      expect(err).not.toContain(
        'firewall managed-rulesets enable vercel-ruleset'
      );
    });

    it('leaves out a flagged ruleset the catalog omits, but not the bot rulesets', async () => {
      useManagedRulesets({}, { owasp: CATALOG.owasp });
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.rulesets.map((r: { id: string }) => r.id)).toEqual([
        'owasp',
        'bot-protection',
        'ai-bots',
      ]);
    });

    it('writes a JSON error when the directory is not linked', async () => {
      client.cwd = setupTmpDir();
      const exitCode = await run('list', '--json');
      expect(exitCode).toEqual(1);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({ status: 'error', reason: 'not_linked' });
      expect(client.stderr.getFullOutput()).not.toContain('Error:');
    });

    it('writes a JSON error for a --project that is not found', async () => {
      useUnknownProject();
      const exitCode = await run('list', '--project', 'missing', '--json');
      expect(exitCode).toEqual(1);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        status: 'error',
        reason: 'project_not_found',
      });
      expect(client.stderr.getFullOutput()).not.toContain('Error:');
    });

    it('writes a JSON error when only VERCEL_ORG_ID is set', async () => {
      const orgId = process.env.VERCEL_ORG_ID;
      const projectId = process.env.VERCEL_PROJECT_ID;
      process.env.VERCEL_ORG_ID = 'team_dummy';
      delete process.env.VERCEL_PROJECT_ID;
      try {
        const exitCode = await run('list', '--json');
        expect(exitCode).toEqual(1);
        const json = JSON.parse(client.stdout.getFullOutput());
        expect(json).toMatchObject({
          status: 'error',
          reason: 'project_not_found',
        });
        expect(client.stderr.getFullOutput()).toEqual('');
      } finally {
        if (orgId === undefined) delete process.env.VERCEL_ORG_ID;
        else process.env.VERCEL_ORG_ID = orgId;
        if (projectId !== undefined) process.env.VERCEL_PROJECT_ID = projectId;
      }
    });

    it('writes a JSON error when the project lookup is refused', async () => {
      client.scenario.get('/:version/projects/locked', (_req, res) => {
        res
          .status(403)
          .json({ error: { code: 'no_access', message: 'Not authorized' } });
      });
      const exitCode = await run('list', '--project', 'locked', '--json');
      expect(exitCode).toEqual(1);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message:
          "You don't have permission to read project settings for locked. Ask a team owner to grant access.",
      });
      expect(json.message).not.toContain('VERCEL_ORG_ID');
      expect(client.stderr.getFullOutput()).not.toContain('Error:');
    });
  });

  describe('enable', () => {
    it('stages turning OWASP on without quoting a price', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run('enable', 'owasp', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'owasp',
        value: { active: true },
      });
      const err = client.stderr.getFullOutput();
      expect(err).not.toContain('per 1M requests');
      expect(err).not.toContain('billed');
      expect(err).toContain('OWASP Core Ruleset turned on and staged');
    });

    it('leaves the OWASP plan check to the API on Pro', async () => {
      setTeamBillingPlan('pro');
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run('enable', 'owasp', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft?.id).toEqual('owasp');
    });

    it('points an unbought OWASP at the dashboard, not a Priority project', async () => {
      setTeamBillingPlan('enterprise');
      useManagedRulesets();
      refuseDraftPatch(
        402,
        'OWASP Core Ruleset must be enabled to use this feature'
      );
      const exitCode = await run('enable', 'owasp', '--yes');
      expect(exitCode).not.toEqual(0);
      const err = client.stderr.getFullOutput();
      expect(err).toContain("OWASP Core Ruleset isn't on this team's plan yet");
      expect(err).toContain('Add to Plan');
      expect(err).not.toContain('Priority');
    });

    it('warns when the firewall itself is off', async () => {
      useManagedRulesets({ firewallEnabled: false });
      usePatchDraft();
      const exitCode = await run('enable', 'traffic-sources', '--yes');
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        "managed rulesets don't run until it's turned back on"
      );
    });

    it('uses the API key for a flagged ruleset', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run('enable', 'traffic-sources', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'traffic_sources',
        value: { active: true },
      });
      expect(client.stderr.getFullOutput()).not.toContain('per 1M requests');
    });

    it('is a no-op when the ruleset is already on', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run('enable', 'owasp', '--yes');
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'OWASP Core Ruleset is already on'
      );
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('turns on Bot Protection with its saved action', async () => {
      useManagedRulesets({
        managedRules: {
          bot_protection: { active: false, action: 'challenge' },
        },
      });
      usePatchDraft();
      const exitCode = await run('enable', 'bot-protection', '--yes');
      expect(exitCode).toEqual(0);
      // Sent with an action, as `firewall rules update` does.
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: true, action: 'challenge' },
      });
      expect(client.stderr.getFullOutput()).toContain(
        'Bot Protection challenge will present a verification page to non-browser traffic.'
      );
    });

    // Actions the dashboard doesn't offer still run, so they get the generic warning.
    it.each([
      {
        id: 'bot-protection',
        managedRules: { bot_protection: { active: false, action: 'deny' } },
        warning: 'Publishing blocks requests that match Bot Protection.',
      },
      {
        id: 'ai-bots',
        managedRules: { ai_bots: { active: false, action: 'challenge' } },
        warning: 'Publishing challenges requests that match AI Bots.',
      },
    ] as const)('warns when $id turns on with a saved action the dashboard does not offer', async ({
      id,
      managedRules,
      warning,
    }) => {
      useManagedRulesets({ managedRules });
      usePatchDraft();
      expect(await run('enable', id, '--yes')).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(warning);
    });

    it('turns on AI Bots with categories without a ruleset action, which the API refuses', async () => {
      useManagedRulesets({
        managedRules: {
          ai_bots: {
            active: false,
            ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
          },
        },
      });
      usePatchDraft();
      const exitCode = await run('enable', 'ai-bots', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'ai_bots',
        value: { active: true },
      });
      expect(client.stderr.getFullOutput()).toContain(
        'Deny blocks known AI Crawlers traffic when published.'
      );
    });

    it('sends an action for AI Bots when the catalog has categories but none are saved', async () => {
      useManagedRulesets(
        {},
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run('enable', 'ai-bots', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'ai_bots',
        value: { active: true, action: 'log' },
      });
    });

    it('turns on AI Bots with Log when it has never been set up', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run('enable', 'ai_bots', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'ai_bots',
        value: { active: true, action: 'log' },
      });
    });

    it('rejects an unknown ruleset', async () => {
      useManagedRulesets();
      const exitCode = await run('enable', 'nope', '--yes');
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Unknown managed ruleset "nope"'
      );
    });

    it('points BotID at rules update', async () => {
      useManagedRulesets();
      const exitCode = await run('enable', 'bot-id', '--yes');
      expect(exitCode).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('BotID is a managed bot rule');
      expect(stderr).toContain(
        'firewall rules update bot-id --action <ACTION>'
      );
    });

    // The API names a Priority project only when the team can enable one, and
    // answers 401 today and 402 once plan gates move to 402.
    it.each([
      {
        status: 401,
        code: 'unauthorized',
        message: 'OWASP Core Ruleset is not available for this plan',
        priority: false,
      },
      {
        status: 402,
        code: 'payment_required',
        message: 'OWASP Core Ruleset is not available for this plan',
        priority: false,
      },
      {
        status: 402,
        code: 'payment_required',
        message: 'OWASP Core Ruleset requires a Priority project',
        priority: true,
      },
    ])('follows the API refusal for OWASP with $status: $message', async ({
      status,
      code,
      message,
      priority,
    }) => {
      useManagedRulesets();
      refuseDraftPatchWith(status, code, message);
      const exitCode = await run('enable', 'owasp', '--yes');
      expect(exitCode).not.toEqual(0);
      const err = client.stderr.getFullOutput();
      if (priority) {
        expect(err).toContain(
          'OWASP Core Ruleset requires a Priority project for firewall-test'
        );
        expect(err).toContain('project buy priority');
      } else {
        expect(err).toContain('OWASP Core Ruleset requires an Enterprise plan');
        expect(err).not.toContain('Priority');
      }
    });

    it('exits 0 when the user declines', async () => {
      client.stdin.isTTY = true;
      useManagedRulesets();
      usePatchDraft();
      const exitCodePromise = run('enable', 'owasp');
      await expect(client.stderr).toOutput('Turn on OWASP Core Ruleset?');
      client.stdin.write('n\n');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('names the plan when publishing from the prompt is refused', async () => {
      client.stdin.isTTY = true;
      useManagedRulesets();
      usePatchDraft();
      client.scenario.post(
        '/v1/security/firewall/config/:version/activate',
        (_req, res) => {
          res.status(402).json({
            error: {
              code: 'payment_required',
              message: 'OWASP Core Ruleset is not available for this plan',
            },
          });
        }
      );
      const exitCodePromise = run('enable', 'owasp');
      await expect(client.stderr).toOutput('Turn on OWASP Core Ruleset?');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('y\n');
      expect(await exitCodePromise).toEqual(1);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('OWASP Core Ruleset requires an Enterprise plan');
      expect(err).not.toContain('Failed to publish to production');
    });

    it('writes the Priority recovery fields with --json', async () => {
      useManagedRulesets();
      refuseDraftPatch(402, 'OWASP Core Ruleset requires a Priority project');
      const exitCode = await run('enable', 'owasp', '--json', '--yes');
      expect(exitCode).toEqual(1);
      const stdout = client.stdout.getFullOutput();
      // eslint-disable-next-line no-control-regex
      expect(stdout).not.toMatch(/\u001b\[/);
      const json = JSON.parse(stdout);
      expect(json).toMatchObject({
        message:
          'OWASP Core Ruleset requires a Priority project for firewall-test.',
        userActionRequired: true,
        retryable: false,
      });
      expect(json.hint).toContain('project buy priority');
    });

    it('prints a staged result with --json', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run('enable', 'owasp', '--json', '--yes');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        outcome: 'staged',
        managedRuleset: {
          id: 'owasp',
          enabled: true,
          groups: [
            { id: 'gen', action: 'log' },
            { id: 'php', action: 'off' },
            { id: 'sqli', action: 'log' },
          ],
        },
      });
      expect(json).not.toHaveProperty('warnings');
      expect(json.next[0].command).toContain('firewall publish');
      expect(client.stderr.getFullOutput()).not.toContain('Success!');
    });

    it('fails with --json and no --yes instead of prompting', async () => {
      useManagedRulesets();
      usePatchDraft();
      client.stdin.isTTY = true;
      const exitCode = await run('enable', 'owasp', '--json');
      expect(exitCode).not.toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.reason).toEqual('confirmation_required');
      expect(json.next[0].command).toContain('--yes');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('reports unchanged with --json', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run('enable', 'owasp', '--json');
      expect(exitCode).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toEqual(
        'unchanged'
      );
    });

    it('requires --yes when not interactive', async () => {
      useManagedRulesets();
      usePatchDraft();
      client.nonInteractive = true;
      const exit = process.exit;
      let code: number | undefined;
      process.exit = ((c?: number) => {
        code = c;
        throw new Error('exit');
      }) as typeof process.exit;
      try {
        await expect(run('enable', 'owasp')).rejects.toThrow('exit');
      } finally {
        process.exit = exit;
        client.nonInteractive = false;
      }
      expect(code).toEqual(1);
      expect(client.stdout.getFullOutput()).toContain('confirmation_required');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });
  });

  describe('disable', () => {
    it('stages turning OWASP off', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run('disable', 'owasp', '--yes');
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'owasp',
        value: { active: false },
      });
      expect(client.stderr.getFullOutput()).not.toContain('resets');
    });

    it('warns that a group set only in crs resets', async () => {
      useManagedRulesets({
        ...OWASP_ON,
        crs: { ...OWASP_ON.crs, sqli: { active: true, action: 'deny' } },
      });
      usePatchDraft();
      const exitCode = await run('disable', 'owasp', '--yes');
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Turning OWASP Core Ruleset off resets SQL Injection Attack to its default.'
      );
    });

    it('does not warn about a group saved in ruleGroups, which survives', async () => {
      useManagedRulesets({
        managedRules: {
          owasp: {
            active: true,
            ruleGroups: { sqli: { active: true, action: 'deny' } },
          },
        },
        crs: { ...OWASP_ON.crs, sqli: { active: true, action: 'deny' } },
      });
      usePatchDraft();
      const exitCode = await run('disable', 'owasp', '--json', '--yes');
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).not.toHaveProperty('warnings');
      expect(json.managedRuleset.groups).toContainEqual({
        id: 'sqli',
        ruleGroupId: 'sqli',
        name: 'SQL Injection Attack',
        action: 'deny',
      });
    });
  });

  describe('update', () => {
    it('stages the action of a ruleset without groups', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true, action: 'log' } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: true, action: 'challenge' },
      });
      const err = client.stderr.getFullOutput();
      expect(err).toContain(
        'Bot Protection challenge will present a verification page to non-browser traffic.'
      );
      expect(err).toContain('Bot Protection updated to Challenge and staged');
    });

    it('refuses --group for a ruleset without groups', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true, action: 'log' } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--group',
        'x',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Bot Protection has no rule groups. Set --action alone.'
      );
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('turns off a ruleset without groups with --action off', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true, action: 'log' } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--action',
        'off',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: false },
      });
      expect(client.stderr.getFullOutput()).toContain(
        'Bot Protection updated to Off and staged'
      );
    });

    it('turns on a ruleset without groups from Off, as the dashboard does', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: true, action: 'challenge' },
      });
    });

    it('reads a saved AI Bots challenge as Challenge, so Log is a real change', async () => {
      useManagedRulesets({
        managedRules: { ai_bots: { active: true, action: 'challenge' } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--action',
        'log',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'ai_bots',
        value: { active: true, action: 'log' },
      });
    });

    it('offers only Log and Deny for AI Bots, as the dashboard does', async () => {
      useManagedRulesets({
        managedRules: { ai_bots: { active: true, action: 'log' } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain('Use log, deny, off.');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('changes an AI Bots category while AI Bots is off, as rules update does', async () => {
      useManagedRulesets(
        {},
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'ai_bots',
        value: { ai_crawlers: { active: true, action: 'deny' } },
      });
      expect(client.stderr.getFullOutput()).toContain(
        'Publishing turns AI Bots on, so AI Assistants action will be set to Log.'
      );
    });

    it('turns AI Bots on when the category already has the saved action', async () => {
      useManagedRulesets(
        {
          managedRules: {
            ai_bots: {
              active: false,
              ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
            },
          },
        },
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: { ai_crawlers: { name: 'AI Crawlers' } },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'ai_bots',
        value: { ai_crawlers: { active: true, action: 'deny' } },
      });
    });

    it('reports no change for Off on an unsaved category while AI Bots is off', async () => {
      useManagedRulesets(
        {
          managedRules: {
            ai_bots: {
              active: false,
              action: 'deny',
              ruleGroups: { ai_crawlers: { active: true, action: 'log' } },
            },
          },
        },
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-assistants',
        '--action',
        'off',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      // Any category edit turns AI Bots on, so Off must not stage one.
      expect(client.stderr.getFullOutput()).toContain(
        'No changes detected. AI Assistants is already Off.'
      );
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('reports Off on an unsaved category while AI Bots is off as unchanged in --json', async () => {
      useManagedRulesets(
        { managedRules: { ai_bots: { active: false, action: 'deny' } } },
        AI_BOTS_CATEGORIES_CATALOG
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-assistants',
        '--action',
        'off',
        '--json'
      );
      expect(exitCode).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'unchanged',
      });
      expect(client.stderr.getFullOutput()).not.toContain('No changes');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('warns that the other categories run the saved ruleset action once a category edit turns AI Bots on', async () => {
      useManagedRulesets(
        { managedRules: { ai_bots: { active: false, action: 'deny' } } },
        AI_BOTS_CATEGORIES_CATALOG
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'log',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Publishing turns AI Bots back on, so AI Assistants action will be set to Deny.'
      );
    });

    it('suggests a bare --action when the one passed alongside --group is invalid', async () => {
      useManagedRulesets();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--group',
        'x',
        '--action',
        'deny'
      );
      expect(exitCode).toEqual(2);
      const err = client.stderr.getFullOutput();
      expect(err).toContain(
        'firewall managed-rulesets update bot-protection --action <action>'
      );
      expect(err).not.toContain('--action deny');
    });

    it('turns on Challenge when Bot Protection is on with no saved action, which runs Log', async () => {
      useManagedRulesets({
        managedRules: { bot_protection: { active: true } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).not.toContain(
        'No changes detected'
      );
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: true, action: 'challenge' },
      });
    });

    it('updates Bot Protection when the catalog request fails', async () => {
      useListFirewallConfigs(
        createConfig({
          managedRules: { bot_protection: { active: true, action: 'log' } },
        })
      );
      client.scenario.get(
        '/v1/security/firewall/managed-rules',
        (_req, res) => {
          res
            .status(500)
            .json({ error: { code: 'internal', message: 'boom' } });
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'bot-protection',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRules.update',
        id: 'bot_protection',
        value: { active: true, action: 'challenge' },
      });
    });

    it('still fails other rulesets when the catalog request fails', async () => {
      useListFirewallConfigs(createConfig(OWASP_ON));
      client.scenario.get(
        '/v1/security/firewall/managed-rules',
        (_req, res) => {
          res
            .status(500)
            .json({ error: { code: 'internal', message: 'boom' } });
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'gen',
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(1);
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('suggests --group as optional when the ruleset is missing', async () => {
      useManagedRulesets();
      const exitCode = await run('update', '--action', 'log');
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'firewall managed-rulesets update <ruleset> [--group <group>] --action <action>'
      );
    });

    it('names categories by ID in the --json turn-on warning', async () => {
      useManagedRulesets(
        {},
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'deny',
        '--json',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.warnings).toContainEqual({
        reason: 'traffic',
        message:
          'Publishing turns AI Bots on, so ai-assistants action will be set to Log.',
      });
    });

    it('turns AI Bots on when clearing a saved category while it is off, as the API does', async () => {
      useManagedRulesets(
        {
          managedRules: {
            ai_bots: {
              active: false,
              ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
            },
          },
        },
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: {
              ai_assistants: { name: 'AI Assistants' },
              ai_crawlers: { name: 'AI Crawlers' },
            },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'off',
        '--json',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'ai_bots',
        value: { ai_crawlers: { active: false } },
      });
      const json = JSON.parse(client.stdout.getFullOutput());
      // Any category edit marks AI Bots active in the API.
      expect(json.managedRuleset.enabled).toBe(true);
    });

    it('takes allow for an AI Bots category, as the dashboard names off', async () => {
      useManagedRulesets(
        { managedRules: { ai_bots: { active: true, action: 'deny' } } },
        {
          ...CATALOG,
          ai_bots: {
            ...CATALOG.ai_bots,
            ruleGroups: { ai_crawlers: { name: 'AI Crawlers' } },
          },
        }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'ai-bots',
        '--group',
        'ai-crawlers',
        '--action',
        'allow',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'ai_bots',
        value: { ai_crawlers: { active: false } },
      });
    });

    it('stages a group action', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'owasp',
        value: { sqli: { active: true, action: 'deny' } },
      });
      const err = client.stderr.getFullOutput();
      expect(err).toContain('Publishing blocks requests that match');
      expect(err).toContain('SQL Injection Attack updated to Deny and staged');
    });

    it('prints the updated ruleset with --json', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'deny',
        '--json',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('staged');
      expect(json.managedRuleset.groups).toContainEqual({
        id: 'sqli',
        ruleGroupId: 'sqli',
        name: 'SQL Injection Attack',
        action: 'deny',
      });
      expect(json.warnings).toEqual([
        {
          reason: 'traffic',
          message: 'Publishing blocks requests that match sqli.',
        },
      ]);
    });

    it.each([
      'traffic-source-tor',
      'traffic_source_tor',
    ])('takes --group %s and sends the API key', async groupArg => {
      useManagedRulesets({
        managedRules: { traffic_sources: { active: true } },
      });
      usePatchDraft();
      const exitCode = await run(
        'update',
        'traffic-sources',
        '--group',
        groupArg,
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'traffic_sources',
        value: { traffic_source_tor: { active: true, action: 'deny' } },
      });
    });

    it('names the group by ID in the --json confirmation error', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'deny',
        '--json'
      );
      expect(exitCode).not.toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.reason).toEqual('confirmation_required');
      expect(json.message).toContain('sqli');
      expect(json.message).not.toContain('SQL Injection Attack');
    });

    it('writes a JSON error for an unknown group with --json', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'nope',
        '--action',
        'deny',
        '--json',
        '--yes'
      );
      expect(exitCode).toEqual(2);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.reason).toEqual('invalid_arguments');
      expect(client.stderr.getFullOutput()).not.toContain('Error:');
    });

    it('turns a group off', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'gen',
        '--action',
        'off',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(capturedRequests.patchDraft?.value).toEqual({
        gen: { active: false },
      });
    });

    it('refuses challenge where the ruleset does not support it', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'challenge',
        '--yes'
      );
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain('Use log, deny, off');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('rejects an unknown group', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'nope',
        '--action',
        'deny',
        '--yes'
      );
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Invalid rule group "nope"'
      );
    });

    it('refuses a ruleset that is off', async () => {
      useManagedRulesets();
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'deny',
        '--yes'
      );
      // Valid arguments; the ruleset's state blocks it, so not a usage error.
      expect(exitCode).toEqual(1);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('OWASP Core Ruleset is off');
      expect(err).toContain('firewall managed-rulesets enable owasp');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('refuses an on ruleset that has no rule groups', async () => {
      useManagedRulesets(
        { managedRules: { vercel_ruleset: { active: true } } },
        { ...CATALOG, vercel_ruleset: { active: true, actions: ['log'] } }
      );
      usePatchDraft();
      const exitCode = await run(
        'update',
        'vercel-ruleset',
        '--group',
        'foo',
        '--action',
        'log',
        '--yes'
      );
      expect(exitCode).toEqual(1);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('Vercel Ruleset has no rule groups to change');
      expect(err).not.toContain('Use .');
      expect(capturedRequests.patchDraft).toBeUndefined();
    });

    it('asks for --group and --action when not interactive', async () => {
      useManagedRulesets(OWASP_ON);
      const exitCode = await run('update', 'owasp');
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Specify --group (gen, php, sqli) and --action (log, deny, off)'
      );
    });

    it('prompts for the Bot Protection action on a TTY', async () => {
      client.stdin.isTTY = true;
      useManagedRulesets();
      usePatchDraft();
      const exitCodePromise = run('update', 'bot-protection');
      await expect(client.stderr).toOutput('Action?');
      client.stdin.write('\x1B[B\n'); // Log → Challenge
      await expect(client.stderr).toOutput('Save Bot Protection → Challenge?');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('n\n');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft).toMatchObject({
        action: 'managedRules.update',
        value: { active: true, action: 'challenge' },
      });
    });

    it('prompts for the AI Bots category and action on a TTY', async () => {
      client.stdin.isTTY = true;
      useManagedRulesets({}, AI_BOTS_CATEGORIES_CATALOG);
      usePatchDraft();
      const exitCodePromise = run('update', 'ai-bots');
      await expect(client.stderr).toOutput('Rule group?');
      expect(client.stderr.getFullOutput()).toContain(
        'AI Assistants — Off (AI Bots is off)'
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'if AI Bots is enabled'
      );
      client.stdin.write('\n'); // AI Assistants
      await expect(client.stderr).toOutput('Action?');
      client.stdin.write('\x1B[B\n'); // Log → Deny
      await expect(client.stderr).toOutput('Save AI Assistants → Deny?');
      // Turning AI Bots on changes the other category, so the state after is shown.
      const afterAction = client.stderr.getFullOutput().split('Action?').pop();
      expect(afterAction).toMatch(/AI Bots\s+On/);
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('n\n');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft).toEqual({
        action: 'managedRuleGroup.update',
        id: 'ai_bots',
        value: { ai_assistants: { active: true, action: 'deny' } },
      });
    });

    describe.each([
      {
        id: 'bot-protection',
        catalog: CATALOG,
        prompt: 'Action?',
        missing: 'Specify --action',
        fix: 'managed-rulesets update bot-protection --action <action>',
      },
      {
        id: 'ai-bots',
        catalog: AI_BOTS_CATEGORIES_CATALOG,
        prompt: 'Rule group?',
        missing: 'Specify --group (ai-assistants, ai-crawlers) and --action',
        fix: 'managed-rulesets update ai-bots --group <group> --action <action>',
      },
    ])('$id without flags', ({ id, catalog, prompt, missing, fix }) => {
      it('exits 2 without prompting when piped', async () => {
        useManagedRulesets({}, catalog);
        expect(await run('update', id)).toEqual(2);
        const err = client.stderr.getFullOutput();
        expect(err).toContain(missing);
        expect(err).toContain(fix);
        expect(err).not.toContain(prompt);
      });

      it('exits 2 with --json, even on a TTY', async () => {
        client.stdin.isTTY = true;
        useManagedRulesets({}, catalog);
        expect(await run('update', id, '--json')).toEqual(2);
        const json = JSON.parse(
          client.stdout.getFullOutput() || client.stderr.getFullOutput()
        );
        expect(json.reason).toEqual('missing_arguments');
        expect(json.next[0].command).toContain(fix);
      });

      // CI and detected agents resolve to non-interactive before the command runs.
      it('fails with missing_arguments without prompting when non-interactive on a TTY', async () => {
        client.stdin.isTTY = true;
        client.nonInteractive = true;
        useManagedRulesets({}, catalog);
        const exit = process.exit;
        let code: number | undefined;
        process.exit = ((c?: number) => {
          code = c;
          throw new Error('exit');
        }) as typeof process.exit;
        try {
          await expect(run('update', id)).rejects.toThrow('exit');
        } finally {
          process.exit = exit;
          client.nonInteractive = false;
        }
        expect(code).toEqual(2);
        expect(client.stdout.getFullOutput()).toContain('missing_arguments');
        expect(client.stderr.getFullOutput()).not.toContain(prompt);
      });
    });

    it('is a no-op when the group already has the action', async () => {
      useManagedRulesets(OWASP_ON);
      usePatchDraft();
      const exitCode = await run(
        'update',
        'owasp',
        '--group',
        'sqli',
        '--action',
        'log',
        '--yes'
      );
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'SQL Injection Attack is already Log'
      );
      expect(capturedRequests.patchDraft).toBeUndefined();
    });
  });
});
