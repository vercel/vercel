import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  createConfig,
  createRule,
  createRateLimitRule,
  createMultiGroupRule,
  createRedirectRule,
  createEmptyConditionRule,
  createChange,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall rules list', () => {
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
            action: 'challenge',
            ruleGroups: {
              ai_crawlers: { active: true, action: 'deny' },
            },
          },
        },
      })
    );
    client.setArgv('firewall', 'rules', 'list', ...(asJson ? ['--json'] : []));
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
      ).toEqual([{ id: 'ai-crawlers', action: 'deny' }]);
    } else {
      const out = client.stderr.getFullOutput();
      expect(out).not.toMatch(/AI Bots\s+Deny/);
      expect(out).toMatch(/AI Crawlers\s+Deny/);
      expect(out).not.toContain('AI Assistants');
    }
  });

  it('should show managed bot rules when custom rules are empty', async () => {
    useListFirewallConfigs(createConfig(), null);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('No custom rules configured');
    expect(await exitCodePromise).toEqual(0);

    const fullOutput = client.stderr.getFullOutput();
    expect(fullOutput).toContain('Managed');
    expect(fullOutput).toContain('bot-protection');
    expect(fullOutput).toContain('Custom');
  });

  it('should list active rules in table format', async () => {
    const active = createConfig({
      rules: [createRule(1), createRule(2), createRule(3)],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Showing live configuration');
    expect(await exitCodePromise).toEqual(0);

    const fullOutput = client.stderr.getFullOutput();
    expect(fullOutput).toContain('Managed');
    expect(fullOutput).toContain('Custom');
    expect(fullOutput).toContain('Test Rule 1');
    expect(fullOutput).toContain('Test Rule 2');
    expect(fullOutput).toContain('Test Rule 3');
    expect(fullOutput).toContain('Challenge');
    expect(fullOutput).toContain('Deny');
  });

  it('should list rules with various action types', async () => {
    const active = createConfig({
      rules: [
        createRule(1),
        createRateLimitRule(),
        createMultiGroupRule(),
        createRedirectRule(),
      ],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Showing live configuration');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should annotate draft additions', async () => {
    const active = createConfig({
      rules: [createRule(1)],
    });
    const draft = createConfig({
      id: 'draft',
      rules: [createRule(1), createRule(2)],
      changes: [
        createChange('rules.insert', {
          id: 'rule_002',
          value: { name: 'Test Rule 2' },
        }),
      ],
    });
    useListFirewallConfigs(active, draft);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('unpublished rule change');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should count a staged AI Bots category edit as unpublished', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('managedRuleGroup.update', {
          id: 'ai_bots',
          value: { ai_crawlers: { active: true, action: 'deny' } },
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('1 unpublished rule change');
    expect(await exitCodePromise).toEqual(0);
  });

  it('does not count a staged WAF managed ruleset change as a rule change', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('managedRuleGroup.update', {
          id: 'owasp',
          value: { sqli: { active: true, action: 'deny' } },
        }),
        createChange('managedRules.update', {
          id: 'traffic_sources',
          value: { active: true },
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    client.setArgv('firewall', 'rules', 'list');
    expect(await firewall(client)).toEqual(0);
    expect(client.stderr.getFullOutput()).not.toContain('unpublished rule');
  });

  it('still counts a staged managed rules change with no id', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('managedRules.update', { value: { active: true } }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    client.setArgv('firewall', 'rules', 'list');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('1 unpublished rule change');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should show expanded view with --expand', async () => {
    const active = createConfig({
      rules: [createMultiGroupRule(), createRateLimitRule()],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list', '--expand');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Showing live configuration');
    expect(await exitCodePromise).toEqual(0);

    const fullOutput = client.stderr.getFullOutput();
    expect(fullOutput).toContain('Conditions:');
    expect(fullOutput).toContain('Action:');
  });

  it('should show expand with draft annotations', async () => {
    const active = createConfig({
      rules: [createRule(1)],
    });
    const draft = createConfig({
      id: 'draft',
      rules: [createRule(1), createRule(2)],
      changes: [
        createChange('rules.insert', {
          id: 'rule_002',
          value: { name: 'Test Rule 2' },
        }),
      ],
    });
    useListFirewallConfigs(active, draft);
    client.setArgv('firewall', 'rules', 'list', '--expand');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('unpublished rule change');
    expect(await exitCodePromise).toEqual(0);

    const fullOutput = client.stderr.getFullOutput();
    expect(fullOutput).toContain('Test Rule 2');
  });

  it('should output valid JSON with --json flag', async () => {
    const active = createConfig({
      rules: [createRule(1), createRateLimitRule()],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list', '--json');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);

    // Verify JSON shape from stdout
    const jsonOutput = (client.stdout as any).getFullOutput();
    const parsed = JSON.parse(jsonOutput);
    expect(parsed).toHaveProperty('rules');
    expect(parsed).toHaveProperty('managed');
    expect(parsed.managed).toHaveLength(3);
    expect(parsed.managed[0]).toMatchObject({
      id: 'bot-protection',
      name: 'Bot Protection',
    });
    expect(parsed).toHaveProperty('hasDraft');
    expect(parsed).toHaveProperty('pendingChanges');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.rules[0]).toHaveProperty('_status', 'live');
    expect(parsed.rules[0]).toHaveProperty('name');
    expect(parsed.rules[0]).toHaveProperty('action');
  });

  it('should handle rules with empty conditionGroup', async () => {
    const active = createConfig({
      rules: [createEmptyConditionRule()],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list', '--expand');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('No conditions');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should show _status added and removed in JSON with draft', async () => {
    const active = createConfig({
      rules: [createRule(1), createRule(2)],
    });
    const draft = createConfig({
      id: 'draft',
      rules: [createRule(1), createRule(3)],
      changes: [
        createChange('rules.insert', {
          id: 'rule_003',
          value: { name: 'Test Rule 3' },
        }),
        createChange('rules.remove', {
          id: 'rule_002',
        }),
      ],
    });
    useListFirewallConfigs(active, draft);
    client.setArgv('firewall', 'rules', 'list', '--json');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);

    const jsonOutput = (client.stdout as any).getFullOutput();
    const parsed = JSON.parse(jsonOutput);
    expect(parsed.hasDraft).toBe(true);
    expect(parsed.pendingChanges).toBe(2);

    const statuses = parsed.rules.map((r: { _status: string }) => r._status);
    expect(statuses).toContain('live');
    expect(statuses).toContain('added');
    expect(statuses).toContain('removed');
  });

  it('should show redirect rule in expanded view', async () => {
    const active = createConfig({
      rules: [createRedirectRule()],
    });
    useListFirewallConfigs(active, null);
    client.setArgv('firewall', 'rules', 'list', '--expand');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Redirect');
    expect(await exitCodePromise).toEqual(0);
  });

  it('tracks help telemetry', async () => {
    client.setArgv('firewall', 'rules', 'list', '--help');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);
  });
});
