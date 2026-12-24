import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  createConfig,
  useFirewallActivity,
  firewallActivity,
  FIREWALL_ROLLUP_COLUMN,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall bot-management', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'firewall-test-project',
      name: 'firewall-test',
    });
    const cwd = setupUnitFixture('commands/firewall');
    client.cwd = cwd;
    useFirewallActivity({
      byField: {
        botCategory: {
          summary: [
            { botCategory: 'ai_scraper', [FIREWALL_ROLLUP_COLUMN]: 1_200 },
            { botCategory: 'headless_chrome', [FIREWALL_ROLLUP_COLUMN]: 800 },
          ],
        },
      },
    });
  });

  it('lists the three managed bot rules with edit next steps', async () => {
    useListFirewallConfigs(
      createConfig({
        managedRules: {
          bot_filter: { active: true, action: 'challenge' },
          ai_bots: { active: false },
        },
        botIdEnabled: false,
      }),
      null
    );

    client.setArgv('firewall', 'bot-management');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Bot Protection');
    expect(await exitCodePromise).toEqual(0);

    const fullOutput = client.stderr.getFullOutput();
    expect(fullOutput).toContain('AI Bots');
    expect(fullOutput).toContain('BotID');
    expect(fullOutput).toContain('bot-protection');
    expect(fullOutput).toContain('ai-bots');
    expect(fullOutput).toContain('bot-id');
    expect(fullOutput).toContain(
      'firewall managed-rulesets update bot-protection --action log'
    );
    // Bare `update ai-bots` fails non-interactively; list prints the exact command.
    expect(fullOutput).toContain('See how to change AI Bots');
    expect(fullOutput).toContain('firewall managed-rulesets list');
    expect(fullOutput).not.toContain(
      'firewall managed-rulesets update ai-bots'
    );
    expect(fullOutput).not.toContain('If this project offers categories');
    expect(fullOutput).toContain(
      'firewall rules update bot-id --action deep-analysis'
    );
    expect(fullOutput).not.toContain('firewall bot-management edit');
  });

  it.each([
    false,
    true,
  ])('shows draft AI categories instead of active (json=%s)', async asJson => {
    useListFirewallConfigs(
      createConfig({
        managedRules: { ai_bots: { active: true, action: 'log' } },
      }),
      createConfig({
        managedRules: {
          ai_bots: {
            active: true,
            ruleGroups: {
              ai_crawlers: { active: true, action: 'deny' },
              ai_assistants: { active: false },
            },
          },
        },
      })
    );
    client.setArgv('firewall', 'bot-management', ...(asJson ? ['--json'] : []));
    expect(await firewall(client)).toBe(0);
    if (asJson) {
      const payload = JSON.parse(client.stdout.getFullOutput());
      const rule = payload.managed.find(
        (r: { id: string }) => r.id === 'ai-bots'
      );
      expect(rule.action).toBeNull();
      expect(
        rule.categories.map(
          ({ id, action }: { id: string; action: string }) => ({
            id,
            action,
          })
        )
      ).toEqual([
        { id: 'ai-assistants', action: 'allow' },
        { id: 'ai-crawlers', action: 'deny' },
      ]);
    } else {
      const out = client.stderr.getFullOutput();
      expect(out).not.toContain('Mixed');
      expect(out).toMatch(/AI Crawlers\s+Deny/);
      expect(out).toMatch(/AI Assistants\s+Allow/);
      expect(out).toContain(
        'firewall managed-rulesets update ai-bots --group ai-assistants --action deny'
      );
      expect(out).not.toContain(
        'firewall managed-rulesets update ai-bots --action'
      );
      expect(out).not.toContain('If this project offers categories');
    }
  });

  it('lists unknown bot traffic from request counts', async () => {
    useListFirewallConfigs(createConfig(), null);
    client.setArgv('firewall', 'bot-management');
    expect(await firewall(client)).toEqual(0);

    const out = client.stderr.getFullOutput();
    expect(out).toContain('Unknown Bot Traffic');
    expect(out).toContain('ai_scraper');
    expect(out).toContain('headless_chrome');
    expect(out).toContain('firewall traffic inspect unknown-bot <category>');

    const bots = firewallActivity.queries.find(q =>
      (q.groupBy ?? []).includes('botCategory')
    );
    expect(bots?.metric).toEqual('vercel.request.count');
    expect(bots?.filter).toContain('botVerified!="pass"');
    expect(bots?.filter).toContain('botCategory!=""');
  });

  it('keeps the rules when unknown bot traffic is plan-gated', async () => {
    useListFirewallConfigs(createConfig(), null);
    useFirewallActivity({
      byField: { botCategory: { status: 402 } },
    });
    client.setArgv('firewall', 'bot-management');
    expect(await firewall(client)).toEqual(0);

    const out = client.stderr.getFullOutput();
    expect(out).toContain('Bot Protection');
    expect(out).toContain('Unknown Bot Traffic');
    expect(out).toContain('Needs Observability Plus.');
    expect(out).not.toContain(
      'firewall traffic inspect unknown-bot <category>'
    );
  });

  it('outputs JSON with --json', async () => {
    useListFirewallConfigs(createConfig(), null);
    client.setArgv('firewall', 'bot-management', '--json');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);
    const payload = JSON.parse((client.stdout as any).getFullOutput());
    expect(payload.managed).toHaveLength(3);
    expect(payload.managed[0].id).toEqual('bot-protection');
    expect(payload.managed[0]).toMatchObject({
      name: 'Bot Protection',
      action: 'off',
      wafRuleId: 'managed_bot_protection',
    });
    expect(payload.unknownBotTraffic.rows).toEqual([
      { value: 'ai_scraper', total: 1_200 },
      { value: 'headless_chrome', total: 800 },
    ]);
  });

  it('tracks help telemetry', async () => {
    client.setArgv('firewall', 'bot-management', '--help');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'flag:help',
        value: 'firewall:bot-management',
      },
    ]);
  });
});
