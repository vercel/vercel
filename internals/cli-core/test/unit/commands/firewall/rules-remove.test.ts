import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  useActivateConfig,
  usePatchDraft,
  capturedRequests,
  createConfig,
  createRule,
  lastPatchBody,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall rules remove', () => {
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
    for (const key of Object.keys(capturedRequests)) {
      delete (capturedRequests as Record<string, unknown>)[key];
    }
  });

  it('should remove a rule with --yes', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Removed');
    expect(await exitCodePromise).toEqual(0);

    expect(lastPatchBody.action).toBe('rules.remove');
    expect(lastPatchBody.id).toBe('rule_001');
    expect(lastPatchBody.value).toBeNull();
  });

  it('should work with rm alias', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'rm', 'Test Rule 1', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Removed');
    expect(await exitCodePromise).toEqual(0);
    expect(lastPatchBody.action).toBe('rules.remove');
  });

  it('should warn that the delete alias is deprecated', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'delete', 'Test Rule 1', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput(
      '`vercel firewall rules delete` is deprecated. Use `vercel firewall rules remove`.'
    );
    await expect(client.stderr).toOutput('Removed');
    expect(await exitCodePromise).toEqual(0);
    expect(lastPatchBody.action).toBe('rules.remove');
  });

  it('should show summary before confirming', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Test Rule 1');
    expect(await exitCodePromise).toEqual(0);
  });

  describe('approval', () => {
    function useOneRule() {
      useListFirewallConfigs(createConfig({ rules: [createRule(1)] }), null);
      usePatchDraft();
      useActivateConfig();
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    it('stages with --confirm-name and no prompt', async () => {
      useOneRule();
      client.setArgv(
        'firewall',
        'rules',
        'remove',
        'Test Rule 1',
        '--confirm-name',
        'rule_001'
      );

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.remove',
        id: 'rule_001',
      });
      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('Remove firewall rule rule_001?');
      expect(output).not.toContain('Publish to production now?');
    });

    it('warns that --yes is deprecated', async () => {
      useOneRule();
      client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1', '--yes');

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.remove',
        id: 'rule_001',
      });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name rule_001.'
      );
    });

    it('asks in a terminal and says what is staged', async () => {
      useOneRule();
      client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Remove firewall rule rule_001?');
      expect(client.stderr.getFullOutput()).toContain(
        'Stages the removal of firewall rule "Test Rule 1" (rule_001) for project firewall-test.'
      );
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(lastPatchBody).toBeNull();
    });

    it('stages after a yes, then offers to publish', async () => {
      useOneRule();
      client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Remove firewall rule rule_001?');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.remove',
        id: 'rule_001',
      });
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useOneRule();
      client.nonInteractive = true;
      client.setArgv(
        'firewall',
        'rules',
        'remove',
        'Test Rule 1',
        '--non-interactive'
      );

      expect(await firewall(client)).toEqual(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(lastPatchBody).toBeNull();
    });

    it('stops a script without a terminal, with exit 1', async () => {
      useOneRule();
      (client.stdin as any).isTTY = false;
      client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1');

      expect(await firewall(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't remove firewall rule rule_001 without approval."
      );
      expect(lastPatchBody).toBeNull();
    });

    it('stops an agent, even with --yes, and stages nothing', async () => {
      useOneRule();
      asAgent();
      client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1', '--yes');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message: "Can't remove firewall rule rule_001 without approval.",
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'firewall rule',
          target: 'rule_001',
          effects: [
            'Stages the removal of firewall rule "Test Rule 1" (rule_001) for project firewall-test.',
            'Nothing is live until the draft is published.',
          ],
        },
      });
      expect(payload.next[0].command).toContain('--confirm-name rule_001');
      expect(payload.next[0].command).not.toContain('--yes');
      expect(lastPatchBody).toBeNull();
    });

    it('stages for an agent with --confirm-name', async () => {
      useOneRule();
      asAgent();
      client.setArgv(
        'firewall',
        'rules',
        'remove',
        'Test Rule 1',
        '--confirm-name',
        'rule_001'
      );

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.remove',
        id: 'rule_001',
      });
    });

    it('refuses a --confirm-name that names something else', async () => {
      useOneRule();
      asAgent();
      client.setArgv(
        'firewall',
        'rules',
        'remove',
        'Test Rule 1',
        '--confirm-name',
        'other'
      );

      expect(await firewall(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t remove firewall rule rule_001. --confirm-name is "other", not the firewall rule ID "rule_001". Nothing was changed.',
      });
      expect(lastPatchBody).toBeNull();
    });

    it('never puts the rule name in the command it suggests', async () => {
      const ruleName = 'pwn" & calc & "';
      useListFirewallConfigs(
        createConfig({ rules: [{ ...createRule(1), name: ruleName }] }),
        null
      );
      usePatchDraft();
      asAgent();
      client.setArgv('firewall', 'rules', 'remove', 'rule_001');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel firewall rules remove rule_001 --confirm-name rule_001'
      );
      // A person approving still sees which rule it is.
      expect(payload.data.effects[0]).toContain(ruleName);
      expect(lastPatchBody).toBeNull();
    });
  });

  it('should error when rule not found', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);

    client.setArgv('firewall', 'rules', 'remove', 'nonexistent', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('No rule found');
    expect(await exitCodePromise).toEqual(1);
  });

  it('should error when no identifier provided in non-TTY', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);

    client.setArgv('firewall', 'rules', 'remove');
    (client.stdin as any).isTTY = false;
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Rule name or ID is required');
    expect(await exitCodePromise).toEqual(2);
  });

  it('should show interactive picker when no identifier', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'remove', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Select a rule to remove');
    client.stdin.write('\n'); // select first rule
    await expect(client.stderr).toOutput('Removed');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should error when no rules exist', async () => {
    const active = createConfig({ rules: [] });
    useListFirewallConfigs(active, null);

    client.setArgv('firewall', 'rules', 'remove', 'Test Rule 1', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('No custom rules configured');
    expect(await exitCodePromise).toEqual(1);
  });

  it('refuses to remove a managed bot rule', async () => {
    useListFirewallConfigs(createConfig({ rules: [createRule(1)] }), null);
    client.setArgv('firewall', 'rules', 'remove', 'bot-protection', '--yes');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(2);
    expect(client.stderr.getFullOutput()).toContain("Can't remove");
    expect(client.stderr.getFullOutput()).toContain(
      'firewall rules update bot-protection --action'
    );
  });
});
