import { describe, expect, it, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  useActivateConfig,
  usePatchDraft,
  capturedRequests,
  createConfig,
  createIpRule,
  createChange,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall ip-blocks', () => {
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

  describe('list', () => {
    it('should show no rules when empty', async () => {
      useListFirewallConfigs(createConfig(), null);
      client.setArgv('firewall', 'ip-blocks', 'list');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('No IP blocking rules configured');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should list active rules with live status', async () => {
      const active = createConfig({
        ips: [createIpRule(1), createIpRule(2)],
      });
      useListFirewallConfigs(active, null);
      client.setArgv('firewall', 'ip-blocks', 'list');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Showing live configuration');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should annotate draft additions with +', async () => {
      const active = createConfig({
        ips: [createIpRule(1)],
      });
      const draft = createConfig({
        id: 'draft',
        ips: [createIpRule(1), createIpRule(2)],
        changes: [
          createChange('ip.insert', {
            id: 'ip_002',
            value: { ip: '10.0.0.2' },
          }),
        ],
      });
      useListFirewallConfigs(active, draft);
      client.setArgv('firewall', 'ip-blocks', 'list');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('unpublished IP block change');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should output JSON with --json flag', async () => {
      const active = createConfig({
        ips: [createIpRule(1)],
      });
      useListFirewallConfigs(active, null);
      client.setArgv('firewall', 'ip-blocks', 'list', '--json');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);
    });

    it('tracks help telemetry', async () => {
      client.setArgv('firewall', 'ip-blocks', 'list', '--help');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);
    });
  });

  describe('block', () => {
    it('should stage an IP block with --yes', async () => {
      // No existing draft
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput(
        'IP block for 10.0.0.1 on all hosts staged'
      );
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.insert');
      expect(capturedRequests.patchDraft?.value).toMatchObject({
        ip: '10.0.0.1',
        hostname: '*',
        action: 'deny',
      });
    });

    it('exits 1 when publishing from the prompt fails', async () => {
      client.stdin.isTTY = true;
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      client.scenario.post(
        '/v1/security/firewall/config/:version/activate',
        (_req, res) => {
          res.status(500).json({ error: { message: 'Internal error' } });
        }
      );

      client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Stage a block for IP 10.0.0.1?');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Publish to production now?');
      client.stdin.write('y\n');
      expect(await exitCodePromise).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Failed to publish to production'
      );
    });

    describe('approval', () => {
      function useEmptyConfig() {
        useListFirewallConfigs(createConfig(), null);
        usePatchDraft();
        useActivateConfig();
      }

      function asAgent() {
        client.isAgent = true;
        client.nonInteractive = true;
        (client.stdin as any).isTTY = false;
      }

      it('stages with --confirm-name and no prompt', async () => {
        useEmptyConfig();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'block',
          '10.0.0.1',
          '--confirm-name',
          '10.0.0.1'
        );

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.insert',
          value: { ip: '10.0.0.1', hostname: '*', action: 'deny' },
        });
        const output = client.stderr.getFullOutput();
        expect(output).not.toContain('Stage a block for IP 10.0.0.1?');
        expect(output).not.toContain('Publish to production now?');
      });

      it('warns that --yes is deprecated', async () => {
        useEmptyConfig();
        client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1', '--yes');

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.insert',
          value: { ip: '10.0.0.1', hostname: '*', action: 'deny' },
        });
        expect(client.stderr.getFullOutput()).toContain(
          '--yes is deprecated for this command. Use --confirm-name 10.0.0.1.'
        );
      });

      it('asks in a terminal and says what is staged', async () => {
        useEmptyConfig();
        client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1');
        const exitCodePromise = firewall(client);

        await expect(client.stderr).toOutput('Stage a block for IP 10.0.0.1?');
        expect(client.stderr.getFullOutput()).toContain(
          'Stages a block of 10.0.0.1 on all hosts for project firewall-test.'
        );
        client.stdin.write('n\n');

        // People keep the exit code they had before.
        expect(await exitCodePromise).toEqual(0);
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stages after a yes, then offers to publish', async () => {
        useEmptyConfig();
        client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1');
        const exitCodePromise = firewall(client);

        await expect(client.stderr).toOutput('Stage a block for IP 10.0.0.1?');
        client.stdin.write('y\n');
        await expect(client.stderr).toOutput('Publish to production now?');
        client.stdin.write('n\n');

        expect(await exitCodePromise).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.insert',
          value: { ip: '10.0.0.1', hostname: '*', action: 'deny' },
        });
        expect(capturedRequests.activate).toBeUndefined();
      });

      it('keeps the JSON error a script got with --non-interactive', async () => {
        useEmptyConfig();
        client.nonInteractive = true;
        client.setArgv(
          'firewall',
          'ip-blocks',
          'block',
          '10.0.0.1',
          '--non-interactive'
        );

        expect(await firewall(client)).toEqual(1);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
        });
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stops a script without a terminal, with exit 1', async () => {
        useEmptyConfig();
        (client.stdin as any).isTTY = false;
        client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1');

        expect(await firewall(client)).toEqual(1);
        expect(client.stderr.getFullOutput()).toContain(
          "Can't stage a block for IP 10.0.0.1 without approval."
        );
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stops an agent, even with --yes, and stages nothing', async () => {
        useEmptyConfig();
        asAgent();
        client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1', '--yes');

        expect(await firewall(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          message: "Can't stage a block for IP 10.0.0.1 without approval.",
          data: {
            consequence: 'destructive',
            kind: 'change',
            noun: 'IP',
            target: '10.0.0.1',
            effects: [
              'Stages a block of 10.0.0.1 on all hosts for project firewall-test.',
              'Nothing is live until the draft is published.',
            ],
          },
        });
        expect(payload.next[0].command).toContain('--confirm-name 10.0.0.1');
        expect(payload.next[0].command).not.toContain('--yes');
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stages for an agent with --confirm-name', async () => {
        useEmptyConfig();
        asAgent();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'block',
          '10.0.0.1',
          '--confirm-name',
          '10.0.0.1'
        );

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.insert',
          value: { ip: '10.0.0.1', hostname: '*', action: 'deny' },
        });
      });

      it('refuses a --confirm-name that names something else', async () => {
        useEmptyConfig();
        asAgent();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'block',
          '10.0.0.1',
          '--confirm-name',
          'other'
        );

        expect(await firewall(client)).toEqual(2);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'invalid_arguments',
          message:
            'Can\'t stage a block for IP 10.0.0.1. --confirm-name is "other", not the IP address "10.0.0.1". Nothing was changed.',
        });
        expect(capturedRequests.patchDraft).toBeUndefined();
      });
    });

    it('should stage a CIDR block', async () => {
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.0/24', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput(
        'IP block for 10.0.0.0/24 on all hosts staged'
      );
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.insert');
      expect(capturedRequests.patchDraft?.value).toMatchObject({
        ip: '10.0.0.0/24',
      });
    });

    it('should accept --hostname flag', async () => {
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv(
        'firewall',
        'ip-blocks',
        'block',
        '10.0.0.1',
        '--hostname',
        'example.com',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('staged');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.value).toMatchObject({
        ip: '10.0.0.1',
        hostname: 'example.com',
      });
    });

    it('should reject invalid IP', async () => {
      client.setArgv('firewall', 'ip-blocks', 'block', 'not-an-ip', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('valid IP address or CIDR');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should reject 0.0.0.0/0', async () => {
      client.setArgv('firewall', 'ip-blocks', 'block', '0.0.0.0/0', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('net mask less than /16');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should reject too-wide CIDR', async () => {
      client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.0/8', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('net mask less than /16');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should warn about other draft changes', async () => {
      // Existing draft with changes
      const draft = createConfig({
        id: 'draft',
        changes: [
          createChange('rules.insert', {
            value: { name: 'Existing rule' },
          }),
        ],
      });
      useListFirewallConfigs(createConfig(), draft);
      usePatchDraft();

      client.setArgv('firewall', 'ip-blocks', 'block', '10.0.0.1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('other draft changes');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should error when ip is missing', async () => {
      client.setArgv('firewall', 'ip-blocks', 'block', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Missing required argument');
      expect(await exitCodePromise).toEqual(2);
    });

    it('should include notes in request body', async () => {
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv(
        'firewall',
        'ip-blocks',
        'block',
        '10.0.0.1',
        '--notes',
        'Suspicious activity',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('staged');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.value).toMatchObject({
        ip: '10.0.0.1',
        notes: 'Suspicious activity',
      });
    });

    it('should reject invalid hostname', async () => {
      client.setArgv(
        'firewall',
        'ip-blocks',
        'block',
        '10.0.0.1',
        '--hostname',
        'not a valid host!',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('valid domain');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should reject note over 500 characters', async () => {
      const longNote = 'a'.repeat(501);
      client.setArgv(
        'firewall',
        'ip-blocks',
        'block',
        '10.0.0.1',
        '--notes',
        longNote,
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('500 characters or less');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should block an IPv6 address', async () => {
      useListFirewallConfigs(createConfig(), null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'block', '2001:db8::1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('staged');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.value).toMatchObject({
        ip: '2001:db8::1',
      });
    });
  });

  describe('unblock', () => {
    it('should stage IP block removal by IP with --yes', async () => {
      const active = createConfig({
        ips: [createIpRule(1)],
      });
      useListFirewallConfigs(active, null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'unblock', '10.0.0.1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput(
        'IP block removal for 10.0.0.1 staged'
      );
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.remove');
      expect(capturedRequests.patchDraft?.id).toBe('ip_001');
    });

    it('warns that the rm alias is deprecated', async () => {
      const active = createConfig({
        ips: [createIpRule(1)],
      });
      useListFirewallConfigs(active, null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'rm', '10.0.0.1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput(
        '`vercel firewall ip-blocks rm` is deprecated. Use `vercel firewall ip-blocks unblock`.'
      );
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.remove');
    });

    it('should stage IP block removal by ID with --yes', async () => {
      const active = createConfig({
        ips: [createIpRule(1)],
      });
      useListFirewallConfigs(active, null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('staged');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.remove');
      expect(capturedRequests.patchDraft?.id).toBe('ip_001');
    });

    describe('approval', () => {
      function useOneBlock() {
        useListFirewallConfigs(createConfig({ ips: [createIpRule(1)] }), null);
        usePatchDraft();
        useActivateConfig();
      }

      function asAgent() {
        client.isAgent = true;
        client.nonInteractive = true;
        (client.stdin as any).isTTY = false;
      }

      it('stages with --confirm-name and no prompt', async () => {
        useOneBlock();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'unblock',
          'ip_001',
          '--confirm-name',
          '10.0.0.1'
        );

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.remove',
          id: 'ip_001',
        });
        const output = client.stderr.getFullOutput();
        expect(output).not.toContain('Remove IP block 10.0.0.1?');
        expect(output).not.toContain('Publish to production now?');
      });

      it('warns that --yes is deprecated', async () => {
        useOneBlock();
        client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001', '--yes');

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.remove',
          id: 'ip_001',
        });
        expect(client.stderr.getFullOutput()).toContain(
          '--yes is deprecated for this command. Use --confirm-name 10.0.0.1.'
        );
      });

      it('asks in a terminal and says what is staged', async () => {
        useOneBlock();
        client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001');
        const exitCodePromise = firewall(client);

        await expect(client.stderr).toOutput('Remove IP block 10.0.0.1?');
        expect(client.stderr.getFullOutput()).toContain(
          'Stages the removal of the block of 10.0.0.1 on all hosts for project firewall-test.'
        );
        client.stdin.write('n\n');

        // People keep the exit code they had before.
        expect(await exitCodePromise).toEqual(0);
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stages after a yes, then offers to publish', async () => {
        useOneBlock();
        client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001');
        const exitCodePromise = firewall(client);

        await expect(client.stderr).toOutput('Remove IP block 10.0.0.1?');
        client.stdin.write('y\n');
        await expect(client.stderr).toOutput('Publish to production now?');
        client.stdin.write('n\n');

        expect(await exitCodePromise).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.remove',
          id: 'ip_001',
        });
        expect(capturedRequests.activate).toBeUndefined();
      });

      it('keeps the JSON error a script got with --non-interactive', async () => {
        useOneBlock();
        client.nonInteractive = true;
        client.setArgv(
          'firewall',
          'ip-blocks',
          'unblock',
          'ip_001',
          '--non-interactive'
        );

        expect(await firewall(client)).toEqual(1);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
        });
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stops a script without a terminal, with exit 1', async () => {
        useOneBlock();
        (client.stdin as any).isTTY = false;
        client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001');

        expect(await firewall(client)).toEqual(1);
        expect(client.stderr.getFullOutput()).toContain(
          "Can't remove IP block 10.0.0.1 without approval."
        );
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stops an agent, even with --yes, and stages nothing', async () => {
        useOneBlock();
        asAgent();
        client.setArgv('firewall', 'ip-blocks', 'unblock', 'ip_001', '--yes');

        expect(await firewall(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          message: "Can't remove IP block 10.0.0.1 without approval.",
          data: {
            consequence: 'destructive',
            kind: 'remove',
            noun: 'IP block',
            target: '10.0.0.1',
            effects: [
              'Stages the removal of the block of 10.0.0.1 on all hosts for project firewall-test.',
              'Nothing is live until the draft is published.',
            ],
          },
        });
        expect(payload.next[0].command).toContain('--confirm-name 10.0.0.1');
        expect(payload.next[0].command).not.toContain('--yes');
        expect(capturedRequests.patchDraft).toBeUndefined();
      });

      it('stages for an agent with --confirm-name', async () => {
        useOneBlock();
        asAgent();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'unblock',
          'ip_001',
          '--confirm-name',
          '10.0.0.1'
        );

        expect(await firewall(client)).toEqual(0);
        expect(capturedRequests.patchDraft).toMatchObject({
          action: 'ip.remove',
          id: 'ip_001',
        });
      });

      it('refuses a --confirm-name that names something else', async () => {
        useOneBlock();
        asAgent();
        client.setArgv(
          'firewall',
          'ip-blocks',
          'unblock',
          'ip_001',
          '--confirm-name',
          'other'
        );

        expect(await firewall(client)).toEqual(2);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'invalid_arguments',
          message:
            'Can\'t remove IP block 10.0.0.1. --confirm-name is "other", not the IP block address "10.0.0.1". Nothing was changed.',
        });
        expect(capturedRequests.patchDraft).toBeUndefined();
      });
    });

    it('reads the draft again after a prompt, before offering to publish', async () => {
      let draft: ReturnType<typeof createConfig> | null = null;
      client.scenario.get(
        '/v1/security/firewall/config',
        (_req: any, res: any) => {
          res.json({
            active: createConfig({ ips: [createIpRule(1)] }),
            draft,
            versions: [],
          });
        }
      );
      usePatchDraft();
      useActivateConfig();

      client.setArgv('firewall', 'ip-blocks', 'unblock', '10.0.0.1');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Remove IP block 10.0.0.1?');
      // Someone else stages a change while the prompt is open.
      draft = createConfig({
        id: 'draft',
        ips: [createIpRule(1)],
        changes: [
          createChange('rules.insert', { value: { name: 'Their rule' } }),
        ],
      });
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.remove');
      const output = client.stderr.getFullOutput();
      expect(output).toContain('other draft changes');
      expect(output).not.toContain('Publish to production now?');
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('should error when IP not found', async () => {
      useListFirewallConfigs(createConfig({ ips: [] }), null);
      client.setArgv(
        'firewall',
        'ip-blocks',
        'unblock',
        '99.99.99.99',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('No IP block found');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should error when identifier is missing', async () => {
      client.setArgv('firewall', 'ip-blocks', 'unblock', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Missing required argument');
      expect(await exitCodePromise).toEqual(2);
    });

    it('should disambiguate with --hostname when same IP on multiple hosts', async () => {
      const active = createConfig({
        ips: [
          {
            id: 'ip_all',
            ip: '10.0.0.1',
            hostname: '*',
            action: 'deny',
            notes: 'All hosts',
          },
          {
            id: 'ip_example',
            ip: '10.0.0.1',
            hostname: 'example.com',
            action: 'deny',
            notes: 'Example only',
          },
        ],
      });
      useListFirewallConfigs(active, null);
      usePatchDraft();
      useActivateConfig();

      client.setArgv(
        'firewall',
        'ip-blocks',
        'unblock',
        '10.0.0.1',
        '--hostname',
        'example.com',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('staged');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.patchDraft?.action).toBe('ip.remove');
      expect(capturedRequests.patchDraft?.id).toBe('ip_example');
    });

    it('should error when same IP on multiple hosts without --hostname', async () => {
      const active = createConfig({
        ips: [
          {
            id: 'ip_all',
            ip: '10.0.0.1',
            hostname: '*',
            action: 'deny',
          },
          {
            id: 'ip_example',
            ip: '10.0.0.1',
            hostname: 'example.com',
            action: 'deny',
          },
        ],
      });
      useListFirewallConfigs(active, null);

      client.setArgv('firewall', 'ip-blocks', 'unblock', '10.0.0.1', '--yes');
      (client.stdin as any).isTTY = false;
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Multiple IP blocks match');
      expect(await exitCodePromise).toEqual(1);
    });

    it('quotes a stored hostname in suggested unblock commands', async () => {
      const hostname = '$(touch /tmp/pwned).example.com';
      const active = createConfig({
        ips: [
          { id: 'ip_all', ip: '10.0.0.1', hostname: '*', action: 'deny' },
          { id: 'ip_evil', ip: '10.0.0.1', hostname, action: 'deny' },
        ],
      });
      useListFirewallConfigs(active, null);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);

      client.nonInteractive = true;
      client.setArgv(
        'firewall',
        'ip-blocks',
        'unblock',
        '10.0.0.1',
        '--non-interactive'
      );
      await firewall(client);

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      const commands = payload.next.map((n: { command: string }) => n.command);
      expect(commands).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            `firewall ip-blocks unblock 10.0.0.1 --hostname '${hostname}'`
          ),
        ])
      );
      expect(commands.join('\n')).not.toContain('--yes');
      expect(commands.join('\n')).not.toContain(`"${hostname}"`);
      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });
  });
});
