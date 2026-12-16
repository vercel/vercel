import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useGetBypass,
  useGetBypassFiltered,
  useAddBypass,
  useRemoveBypass,
  capturedRequests,
  createBypassRule,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall system-bypass', () => {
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

  describe('list', () => {
    it('should show no bypass rules when empty', async () => {
      useGetBypass([]);
      client.setArgv('firewall', 'system-bypass', 'list');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('No system bypass rules configured');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should list bypass rules', async () => {
      useGetBypass([createBypassRule(1), createBypassRule(2)]);
      client.setArgv('firewall', 'system-bypass', 'list');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('192.168.1.2');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should output JSON with --json flag', async () => {
      useGetBypass([createBypassRule(1)]);
      client.setArgv('firewall', 'system-bypass', 'list', '--json');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);
    });

    it('tracks help telemetry', async () => {
      client.setArgv('firewall', 'system-bypass', 'list', '--help');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);
    });
  });

  describe('add', () => {
    it('should add a bypass rule with --yes', async () => {
      useAddBypass();
      client.setArgv('firewall', 'system-bypass', 'add', '10.0.0.1', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Added system bypass');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.addBypass).toBeDefined();
      expect(capturedRequests.addBypass?.sourceIp).toBe('10.0.0.1');
    });

    it('should add a bypass rule with --domain', async () => {
      useAddBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'add',
        '10.0.0.1',
        '--domain',
        'example.com',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Added system bypass');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.addBypass?.sourceIp).toBe('10.0.0.1');
      expect(capturedRequests.addBypass?.domain).toBe('example.com');
    });

    it('should error when ip is missing', async () => {
      client.setArgv('firewall', 'system-bypass', 'add', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Missing required argument');
      expect(await exitCodePromise).toEqual(2);
    });

    it('should reject invalid IP address', async () => {
      client.setArgv('firewall', 'system-bypass', 'add', 'not-an-ip', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('valid IP address or CIDR');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should reject CIDR with mask less than /16', async () => {
      client.setArgv('firewall', 'system-bypass', 'add', '10.0.0.0/8', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('net mask less than /16');
      expect(await exitCodePromise).toEqual(1);
    });

    it('should accept valid CIDR', async () => {
      useAddBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'add',
        '10.0.0.0/24',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Added system bypass');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.addBypass?.sourceIp).toBe('10.0.0.0/24');
    });

    it('should reject invalid domain', async () => {
      client.setArgv(
        'firewall',
        'system-bypass',
        'add',
        '10.0.0.1',
        '--domain',
        'not a valid domain!',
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
        'system-bypass',
        'add',
        '10.0.0.1',
        '--notes',
        longNote,
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('500 characters or less');
      expect(await exitCodePromise).toEqual(1);
    });
  });

  describe('remove', () => {
    const projectRule = {
      ...createBypassRule(1),
      Ip: '10.0.0.1',
      Domain: '*',
      Note: 'office',
    };
    const domainRule = {
      ...createBypassRule(2),
      Ip: '10.0.0.1',
      Domain: 'example.com',
      Note: 'staging',
    };

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    const effects = [
      'Removes the system bypass for 10.0.0.1 on all domains (office) from firewall-test, so its traffic goes through system mitigations again.',
      'It takes effect immediately, with no publish.',
    ];

    /** Counts list requests; people and scripts remove by address as before. */
    function countBypassLists(status = 500) {
      const calls: number[] = [];
      client.scenario.get(
        '/v1/security/firewall/bypass',
        (_req: any, res: any) => {
          calls.push(1);
          res
            .status(status)
            .json({ error: { code: 'internal_error', message: 'boom' } });
        }
      );
      return calls;
    }

    it('should remove a bypass rule with --yes', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--yes'
      );
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Removed system bypass');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.removeBypass).toEqual({
        sourceIp: '10.0.0.1',
        domain: undefined,
        projectScope: true,
      });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name 10.0.0.1.'
      );
    });

    it('removes with --confirm-name naming the address', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--confirm-name',
        '10.0.0.1'
      );

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.removeBypass?.sourceIp).toBe('10.0.0.1');
    });

    it('removes the rule on the --domain given', async () => {
      useGetBypass([projectRule, domainRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--domain',
        'example.com'
      );

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.effects[0]).toBe(
        'Removes the system bypass for 10.0.0.1 on example.com (staging) from firewall-test, so its traffic goes through system mitigations again.'
      );
      expect(payload.next[0].command).toBe(
        'vercel firewall system-bypass remove 10.0.0.1 --domain example.com --confirm-name 10.0.0.1'
      );
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('asks a person by address without listing rules, and removes nothing on no', async () => {
      const lists = countBypassLists();
      useRemoveBypass();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Remove system bypass 10.0.0.1?');
      expect(client.stderr.getFullOutput()).toContain(
        'Removes the system bypass for 10.0.0.1 on all domains from firewall-test'
      );
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(lists).toEqual([]);
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('removes by address when a person answers yes, without listing rules', async () => {
      const lists = countBypassLists();
      useRemoveBypass();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Remove system bypass 10.0.0.1?');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(lists).toEqual([]);
      expect(capturedRequests.removeBypass?.sourceIp).toBe('10.0.0.1');
    });

    it.each([
      [['--yes']],
      [['--confirm-name', '10.0.0.1']],
    ])('removes by address for a script passing %j, even when rules cannot be listed', async flags => {
      const lists = countBypassLists(403);
      useRemoveBypass();
      (client.stdin as any).isTTY = false;
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        ...flags
      );

      expect(await firewall(client)).toEqual(0);
      expect(lists).toEqual([]);
      expect(capturedRequests.removeBypass?.sourceIp).toBe('10.0.0.1');
      expect(client.stderr.getFullOutput()).not.toContain(
        'No bypass rule found'
      );
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      client.nonInteractive = true;
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--non-interactive'
      );

      expect(await firewall(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(JSON.stringify(payload.next)).not.toContain('--yes');
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        ...flags
      );

      expect(await firewall(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'system bypass',
          target: '10.0.0.1',
          effects,
        },
        next: [
          {
            command:
              'vercel firewall system-bypass remove 10.0.0.1 --confirm-name 10.0.0.1',
          },
        ],
      });
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('removes for an agent with --confirm-name', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--confirm-name',
        '10.0.0.1'
      );

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.removeBypass?.sourceIp).toBe('10.0.0.1');
    });

    it('removes nothing when --confirm-name names another address', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--confirm-name',
        '10.0.0.2'
      );

      expect(await firewall(client)).toEqual(2);
      expect(capturedRequests.removeBypass).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "10.0.0.2", not the system bypass address "10.0.0.1". Nothing was changed.'
      );
    });

    it('reports a missing rule before asking for approval', async () => {
      useGetBypass([domainRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');

      expect(await firewall(client)).toEqual(1);
      expect(client.stdout.getFullOutput()).not.toContain(
        'confirmation_required'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'No bypass rule found for 10.0.0.1.'
      );
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('asks for this address on all domains in one request', async () => {
      // More rules than the API returns for all domains (200), none of them
      // the one asked for, so only the filtered request can find it.
      const others = Array.from({ length: 250 }, (_, i) => ({
        ...createBypassRule(i + 10),
        Ip: `10.1.${Math.floor(i / 250)}.${i}`,
        Domain: '*',
      }));
      const queries = useGetBypassFiltered([...others, projectRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');

      expect(await firewall(client)).toEqual(2);
      expect(queries).toEqual([
        expect.objectContaining({ sourceIp: '10.0.0.1', projectScope: 'true' }),
      ]);
      expect(queries[0].domain).toBeUndefined();
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('confirmation_required');
      expect(payload.data.effects).toEqual(effects);
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('asks for this address on the given domain in one request', async () => {
      const queries = useGetBypassFiltered([projectRule, domainRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--domain',
        'example.com'
      );

      expect(await firewall(client)).toEqual(2);
      expect(queries).toEqual([
        expect.objectContaining({
          sourceIp: '10.0.0.1',
          domain: 'example.com',
        }),
      ]);
      expect(queries[0].projectScope).toBeUndefined();
      expect(
        JSON.parse(client.stdout.getFullOutput()).data.effects[0]
      ).toContain('on example.com (staging)');
    });

    it('reports a rule the filtered request finds no match for', async () => {
      const queries = useGetBypassFiltered([domainRule]);
      useRemoveBypass();
      asAgent();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');

      expect(await firewall(client)).toEqual(1);
      expect(queries).toHaveLength(1);
      expect(client.stdout.getFullOutput()).not.toContain(
        'confirmation_required'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'No bypass rule found for 10.0.0.1.'
      );
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('stops an agent before approving when the lookup fails', async () => {
      useGetBypassFiltered(500);
      useRemoveBypass();
      client.isAgent = true;
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--confirm-name',
        '10.0.0.1'
      );

      expect(await firewall(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain('List failed');
      expect(client.stderr.getFullOutput()).not.toContain(
        'Removed system bypass'
      );
      expect(capturedRequests.removeBypass).toBeUndefined();
    });

    it('keeps terminal controls in a rule note out of the preview', async () => {
      useGetBypass([{ ...projectRule, Note: 'x & calc.exe\u001b[2J\u0007' }]);
      useRemoveBypass();
      asAgent();
      client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.effects[0]).not.toContain('\u001b');
      expect(payload.data.effects[0]).not.toContain('\u0007');
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('records the approval in telemetry', async () => {
      useGetBypass([projectRule]);
      useRemoveBypass();
      client.setArgv(
        'firewall',
        'system-bypass',
        'remove',
        '10.0.0.1',
        '--confirm-name',
        '10.0.0.1'
      );

      expect(await firewall(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:system-bypass', value: 'system-bypass' },
        { key: 'subcommand:system-bypass:remove', value: 'remove' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('should error when ip is missing', async () => {
      client.setArgv('firewall', 'system-bypass', 'remove', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('Missing required argument');
      expect(await exitCodePromise).toEqual(2);
    });

    it('should reject invalid IP on remove', async () => {
      client.setArgv('firewall', 'system-bypass', 'remove', 'garbage', '--yes');
      const exitCodePromise = firewall(client);
      await expect(client.stderr).toOutput('valid IP address or CIDR');
      expect(await exitCodePromise).toEqual(1);
    });
  });
});
