import { describe, it, expect } from 'vitest';
import domains from '../../../../src/commands/domains';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { useUser } from '../../../mocks/user';
import { useDomain, useProjectDomains } from '../../../mocks/domains';
import { defaultProject, useProject } from '../../../mocks/project';

describe('domains rm', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'domains';
      const subcommand = 'rm';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = domains(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('should track subcommand usage', async () => {
    client.setArgv('domains', 'rm');
    const exitCode = await domains(client);
    expect(exitCode, 'exit code for "domains"').toEqual(2);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:remove',
        value: 'rm',
      },
    ]);
  });

  describe('[domain]', () => {
    it('should track the redacted [domain] positional argument', async () => {
      useUser();
      const domain = useDomain('one');
      useProjectDomains(domain.name, []);
      client.scenario.delete(`/v3/domains/${domain.name}`, (_req, res) => {
        res.json({});
      });
      useProject({
        ...defaultProject,
        id: 'vercel-domains-rm',
        name: 'vercel-domains-rm',
      });
      client.setArgv('domains', 'rm', 'example-one.com');
      const exitCodePromise = domains(client);
      await expect(client.stderr).toOutput('Remove domain example-one.com?');
      client.stdin.write('y\n');
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:remove',
          value: 'rm',
        },
        {
          key: 'argument:domain',
          value: '[REDACTED]',
        },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    });

    describe('--yes', () => {
      it('should track usage of the `--yes` flag', async () => {
        useUser();
        const domain = useDomain('one');
        useProjectDomains(domain.name, []);
        client.scenario.delete(`/v3/domains/${domain.name}`, (_req, res) => {
          res.json({});
        });
        useProject({
          ...defaultProject,
          id: 'vercel-domains-rm',
          name: 'vercel-domains-rm',
        });
        client.setArgv('domains', 'rm', 'example-one.com', '--yes');
        const exitCode = await domains(client);
        expect(exitCode, 'exit code for "domains"').toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:remove',
            value: 'rm',
          },
          {
            key: 'argument:domain',
            value: '[REDACTED]',
          },
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
          { key: 'approval', value: 'destructive:yes' },
        ]);
      });
    });
  });

  describe('--json', () => {
    function useRemovableDomain() {
      useUser();
      const domain = useDomain('one');
      useProjectDomains(domain.name, []);
      let removed = false;
      client.scenario.delete(`/v3/domains/${domain.name}`, (_req, res) => {
        removed = true;
        res.json({});
      });
      useProject({
        ...defaultProject,
        id: 'vercel-domains-rm',
        name: 'vercel-domains-rm',
      });
      return { domain, wasRemoved: () => removed };
    }

    it('returns the removed domain', async () => {
      const { domain, wasRemoved } = useRemovableDomain();
      client.setArgv(
        'domains',
        'rm',
        domain.name,
        '--confirm-name',
        domain.name,
        '--json'
      );

      expect(await domains(client)).toEqual(0);
      expect(wasRemoved()).toBe(true);
      expect(readJsonResult(client)).toEqual({
        domain: { id: domain.id, name: domain.name },
        outcome: 'removed',
        next: [
          {
            command: 'vercel domains list',
            argv: ['vercel', 'domains', 'list'],
            when: 'List the remaining domains',
          },
        ],
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:remove', value: 'rm' },
        { key: 'argument:domain', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('needs approval, without prompting', async () => {
      const { domain, wasRemoved } = useRemovableDomain();
      client.setArgv('domains', 'rm', domain.name, '--json');

      // Exit 1 and `action_required`, as before, for everyone but agents.
      expect(await domains(client)).toEqual(1);
      expect(wasRemoved()).toBe(false);
      expect(readJsonError(client)).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        next: [
          {
            command: `vercel domains rm ${domain.name} --json --confirm-name ${domain.name}`,
          },
        ],
      });
    });

    it('lists the deprecated --yes in warnings', async () => {
      const { domain, wasRemoved } = useRemovableDomain();
      client.setArgv('domains', 'rm', domain.name, '--yes', '--json');

      expect(await domains(client)).toEqual(0);
      expect(wasRemoved()).toBe(true);
      expect(readJsonResult(client)).toMatchObject({
        outcome: 'removed',
        warnings: [
          {
            reason: 'deprecated',
            message: `--yes is deprecated for this command. Use --confirm-name ${domain.name}.`,
          },
        ],
      });
    });
  });

  describe('approval', () => {
    /** A domain whose first removal reports aliases and certificates. */
    function useDomainSetup({ conflict = false } = {}) {
      useUser();
      const domain = useDomain('one');
      useProjectDomains(domain.name, conflict ? ['prj_1'] : []);
      const removed: string[] = [];
      let attempts = 0;
      client.scenario.delete(`/v3/domains/${domain.name}`, (_req, res) => {
        attempts++;
        if (conflict && attempts === 1) {
          res.status(409).json({
            error: {
              code: 'domain_removal_conflict',
              message: 'Conflicts',
              aliases: ['al_1'],
              certs: ['cert_1'],
              suffix: false,
              transferring: false,
              pendingAsyncPurchase: false,
              resolvable: true,
            },
          });
          return;
        }
        removed.push('domain');
        res.json({});
      });
      client.scenario.delete('/now/aliases/:id', (req, res) => {
        removed.push(req.params.id);
        res.json({});
      });
      client.scenario.delete('/v5/certs/:id', (req, res) => {
        removed.push(req.params.id);
        res.json({});
      });
      useProject({
        ...defaultProject,
        id: 'vercel-domains-rm',
        name: 'vercel-domains-rm',
      });
      return { domain, removed };
    }

    it('shows a person what it removes, and exits 0 when they answer no', async () => {
      const { domain, removed } = useDomainSetup();
      client.setArgv('domains', 'rm', domain.name);
      const exitCode = domains(client);

      await expect(client.stderr).toOutput(`Remove domain ${domain.name}?`);
      expect(client.stderr.getFullOutput()).toContain(
        `Removes the domain ${domain.name} from`
      );
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(removed).toEqual([]);
    });

    it('still asks a person about conflicts found while removing', async () => {
      const { domain, removed } = useDomainSetup({ conflict: true });
      client.setArgv('domains', 'rm', domain.name);
      const exitCode = domains(client);

      await expect(client.stderr).toOutput(`Remove domain ${domain.name}?`);
      expect(client.stderr.getFullOutput()).toContain(
        'The domain is currently used by 1 project.'
      );
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput(
        'Remove conflicts associated with domain?'
      );
      client.stdin.write('y\n');

      expect(await exitCode).toEqual(0);
      expect(removed).toEqual(['al_1', 'cert_1', 'domain']);
    });

    it('keeps --yes working for scripts, conflicts included', async () => {
      const { domain, removed } = useDomainSetup({ conflict: true });
      client.stdin.isTTY = false;
      client.setArgv('domains', 'rm', domain.name, '--yes');

      expect(await domains(client)).toEqual(0);
      expect(removed).toEqual(['al_1', 'cert_1', 'domain']);
      expect(client.stderr.getFullOutput()).toContain(
        `--yes is deprecated for this command. Use --confirm-name ${domain.name}.`
      );
    });

    it.each([
      ['y', ['domain']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      const { domain, removed } = useDomainSetup();
      client.stdin.isTTY = false;
      client.setArgv('domains', 'rm', domain.name);
      const exitCode = domains(client);

      await expect(client.stderr).toOutput(
        `Remove domain ${domain.name}? (y/N)`
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(0);
      expect(removed).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      const { domain, removed } = useDomainSetup({ conflict: true });
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('domains', 'rm', domain.name, ...flags);

      expect(await domains(client)).toEqual(2);
      expect(removed).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'domain',
          target: domain.name,
        },
        next: [
          {
            command: `vercel domains rm ${domain.name} --confirm-name ${domain.name}`,
          },
        ],
      });
      expect(payload.data.effects).toEqual([
        expect.stringContaining(
          'with any aliases, certificates, and custom suffix it has.'
        ),
        'The domain is currently used by 1 project.',
      ]);
    });

    it('removes the domain and its conflicts for an agent with --confirm-name', async () => {
      const { domain, removed } = useDomainSetup({ conflict: true });
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'domains',
        'rm',
        domain.name,
        '--confirm-name',
        domain.name
      );

      expect(await domains(client)).toEqual(0);
      expect(removed).toEqual(['al_1', 'cert_1', 'domain']);
    });

    it('removes nothing when --confirm-name names another domain', async () => {
      const { domain, removed } = useDomainSetup();
      client.setArgv(
        'domains',
        'rm',
        domain.name,
        '--confirm-name',
        'other.com'
      );

      expect(await domains(client)).toEqual(2);
      expect(removed).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        `--confirm-name is "other.com", not the domain name "${domain.name}". Nothing was changed.`
      );
    });
  });
});
