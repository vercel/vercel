import { describe, expect, it, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { help } from '../../../../src/commands/help';
import {
  firewallCommand,
  rulesReorderSubcommand,
  rulesSubcommand,
} from '../../../../src/commands/firewall/command';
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

describe('firewall rules reorder', () => {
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

  it('should move a rule to --first', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 3',
      '--first',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Moved');
    expect(await exitCodePromise).toEqual(0);

    expect(lastPatchBody.action).toBe('rules.priority');
    expect(lastPatchBody.id).toBe('rule_003');
    expect(lastPatchBody.value).toBe(0);
  });

  it('should move a rule to --last', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--last',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Moved');
    expect(await exitCodePromise).toEqual(0);

    expect(lastPatchBody.action).toBe('rules.priority');
    expect(lastPatchBody.id).toBe('rule_001');
    expect(lastPatchBody.value).toBe(2);
  });

  it('should move a rule to --position N', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--position',
      '2',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Moved');
    expect(await exitCodePromise).toEqual(0);

    expect(lastPatchBody.action).toBe('rules.priority');
    expect(lastPatchBody.id).toBe('rule_001');
    expect(lastPatchBody.value).toBe(1); // 1-based 2 → 0-based 1
  });

  it('should detect already at target position', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--first',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('already at position 1');
    expect(await exitCodePromise).toEqual(0);
  });

  it('should error with fewer than 2 rules', async () => {
    const active = createConfig({ rules: [createRule(1)] });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--first',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('at least 2 rules');
    expect(await exitCodePromise).toEqual(1);
  });

  it('should error with invalid position 0', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--position',
      '0',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('at least 1');
    expect(await exitCodePromise).toEqual(2);
  });

  it('should error with position exceeding rule count', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--position',
      '5',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('exceeds');
    expect(await exitCodePromise).toEqual(1);
  });

  it('should error with mutually exclusive flags', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'Test Rule 1',
      '--first',
      '--last',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Cannot use');
    expect(await exitCodePromise).toEqual(1);
  });

  it('should error when rule not found', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      'nonexistent',
      '--first',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('No rule found');
    expect(await exitCodePromise).toEqual(1);
  });

  it('should error when no identifier provided in non-TTY', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv('firewall', 'rules', 'reorder');
    (client.stdin as any).isTTY = false;
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Rule name or ID is required');
    expect(await exitCodePromise).toEqual(2);
  });

  it('should error when no position flag provided in non-TTY', async () => {
    const rules = [createRule(1), createRule(2)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);

    client.setArgv('firewall', 'rules', 'reorder', 'Test Rule 1', '--yes');
    (client.stdin as any).isTTY = false;
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('position option is required');
    expect(await exitCodePromise).toEqual(2);
  });

  it('uses the rule ID in move suggestions', async () => {
    const ruleName = 'pwn"; echo pwned; echo "';
    const rules = [createRule(1), { ...createRule(2), name: ruleName }];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    client.nonInteractive = true;
    client.setArgv(
      'firewall',
      'rules',
      'reorder',
      ruleName,
      '--non-interactive'
    );
    await firewall(client);

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.next[0].command).toContain(
      'firewall rules move rule_002 --first'
    );
    expect(payload.next[0].command).not.toContain('--yes');
    expect(payload.next[0].command).not.toContain('echo pwned');
    logSpy.mockRestore();
    exitSpy.mockRestore();
    client.nonInteractive = false;
  });

  it('should show interactive position prompt when no flags', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv('firewall', 'rules', 'reorder', 'Test Rule 3', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('position (1-3)');
    client.stdin.write('1\n');
    await expect(client.stderr).toOutput('Moved');
    expect(await exitCodePromise).toEqual(0);
  });

  describe('approval', () => {
    function useThreeRules() {
      const rules = [createRule(1), createRule(2), createRule(3)];
      useListFirewallConfigs(createConfig({ rules }), null);
      usePatchDraft();
      useActivateConfig();
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    it('stages with --confirm-name and no prompt', async () => {
      useThreeRules();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--confirm-name',
        'rule_003'
      );

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.priority',
        id: 'rule_003',
        value: 0,
      });
      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('Stage a move for firewall rule rule_003?');
      expect(output).not.toContain('Publish to production now?');
    });

    it('warns that --yes is deprecated', async () => {
      useThreeRules();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--yes'
      );

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.priority',
        id: 'rule_003',
        value: 0,
      });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name rule_003.'
      );
    });

    it('asks in a terminal and says what is staged', async () => {
      useThreeRules();
      client.setArgv('firewall', 'rules', 'move', 'Test Rule 3', '--first');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput(
        'Stage a move for firewall rule rule_003?'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Stages a move of firewall rule "Test Rule 3" (rule_003) from position 3 to position 1 for project firewall-test.'
      );
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(lastPatchBody).toBeNull();
    });

    it('stages after a yes, then offers to publish', async () => {
      useThreeRules();
      client.setArgv('firewall', 'rules', 'move', 'Test Rule 3', '--first');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput(
        'Stage a move for firewall rule rule_003?'
      );
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.priority',
        id: 'rule_003',
        value: 0,
      });
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useThreeRules();
      client.nonInteractive = true;
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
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
      useThreeRules();
      (client.stdin as any).isTTY = false;
      client.setArgv('firewall', 'rules', 'move', 'Test Rule 3', '--first');

      expect(await firewall(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't stage a move for firewall rule rule_003 without approval."
      );
      expect(lastPatchBody).toBeNull();
    });

    it('stops an agent, even with --yes, and stages nothing', async () => {
      useThreeRules();
      asAgent();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--yes'
      );

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message:
          "Can't stage a move for firewall rule rule_003 without approval.",
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'firewall rule',
          target: 'rule_003',
          effects: [
            'Stages a move of firewall rule "Test Rule 3" (rule_003) from position 3 to position 1 for project firewall-test.',
            'Nothing is live until the draft is published.',
          ],
        },
      });
      expect(payload.next[0].command).toContain('--confirm-name rule_003');
      expect(payload.next[0].command).not.toContain('--yes');
      expect(lastPatchBody).toBeNull();
    });

    it('stages for an agent with --confirm-name', async () => {
      useThreeRules();
      asAgent();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--confirm-name',
        'rule_003'
      );

      expect(await firewall(client)).toEqual(0);
      expect(lastPatchBody).toMatchObject({
        action: 'rules.priority',
        id: 'rule_003',
        value: 0,
      });
    });

    it('refuses a --confirm-name that names something else', async () => {
      useThreeRules();
      asAgent();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--confirm-name',
        'other'
      );

      expect(await firewall(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t stage a move for firewall rule rule_003. --confirm-name is "other", not the firewall rule ID "rule_003". Nothing was changed.',
      });
      expect(lastPatchBody).toBeNull();
    });

    it('never puts the rule name in the command it suggests', async () => {
      const ruleName = 'pwn" & calc & "';
      const rules = [createRule(1), { ...createRule(2), name: ruleName }];
      useListFirewallConfigs(createConfig({ rules }), null);
      usePatchDraft();
      asAgent();
      client.setArgv('firewall', 'rules', 'move', 'rule_002', '--first');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel firewall rules move rule_002 --first --confirm-name rule_002'
      );
      // A person approving still sees which rule it is.
      expect(payload.data.effects[0]).toContain(ruleName);
      expect(lastPatchBody).toBeNull();
    });
  });

  it('should work with move alias', async () => {
    const rules = [createRule(1), createRule(2), createRule(3)];
    const active = createConfig({ rules });
    useListFirewallConfigs(active, null);
    usePatchDraft();
    useActivateConfig();

    client.setArgv(
      'firewall',
      'rules',
      'move',
      'Test Rule 3',
      '--first',
      '--yes'
    );
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Moved');
    expect(await exitCodePromise).toEqual(0);
    expect(lastPatchBody.action).toBe('rules.priority');
    expect(lastPatchBody.id).toBe('rule_003');
    expect(lastPatchBody.value).toBe(0);
  });

  describe('subcommand name', () => {
    function useThreeRules() {
      const rules = [createRule(1), createRule(2), createRule(3)];
      useListFirewallConfigs(createConfig({ rules }), null);
      usePatchDraft();
      useActivateConfig();
    }

    it('warns when invoked as the deprecated reorder name', async () => {
      useThreeRules();
      client.setArgv(
        'firewall',
        'rules',
        'reorder',
        'Test Rule 3',
        '--first',
        '--yes'
      );

      expect(await firewall(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '`vercel firewall rules reorder` is deprecated. Use `vercel firewall rules move`.'
      );
    });

    it('does not warn when invoked as move', async () => {
      useThreeRules();
      client.setArgv(
        'firewall',
        'rules',
        'move',
        'Test Rule 3',
        '--first',
        '--confirm-name',
        'rule_003'
      );

      expect(await firewall(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:rules', value: 'rules' },
        { key: 'subcommand:rules:move', value: 'move' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('asks which rule to move', async () => {
      useThreeRules();
      client.setArgv('firewall', 'rules', 'move', '--first', '--yes');

      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Select a rule to move:');
      client.stdin.write('\n');
      expect(await exitCodePromise).toEqual(0);
    });

    it('teaches move in suggestions', async () => {
      useThreeRules();
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      client.nonInteractive = true;
      client.setArgv('firewall', 'rules', 'reorder', '--non-interactive');
      await firewall(client);
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.next[0].command).toContain(
        'firewall rules move <name-or-id> --first'
      );
      // An agent can't approve with --yes, so no suggestion carries it.
      expect(payload.next[0].command).not.toContain('--yes');
      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('shows only move in help', () => {
      const rulesHelp = help(rulesSubcommand, {
        stream: { isTTY: false },
        parent: firewallCommand,
        columns: 120,
      });
      expect(rulesHelp).toMatch(/^ {2}move\s/m);
      expect(rulesHelp).not.toContain('reorder');

      const moveHelp = help(rulesReorderSubcommand, {
        stream: { isTTY: false },
        parent: { ...firewallCommand, name: 'firewall rules' },
        columns: 120,
      });
      expect(moveHelp).toContain(
        'firewall rules move "My Rule" --first --confirm-name rule_abc123'
      );
      expect(moveHelp).not.toContain('--first --yes');
      expect(moveHelp).not.toContain('reorder');
    });
  });
});
