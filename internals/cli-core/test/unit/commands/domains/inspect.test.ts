import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import domains from '../../../../src/commands/domains';
import { useUser } from '../../../mocks/user';
import { useDomain, useProjectDomains } from '../../../mocks/domains';
import { defaultProject, useProject } from '../../../mocks/project';

function useDomainInspectScenario(
  domain: { name: string },
  config: {
    misconfigured?: boolean;
    conflicts?: { name: string; type: 'A' | 'AAAA' | 'CAA'; value: string }[];
  } = {},
  certs: Record<string, 'missing' | 'error'> = {}
) {
  client.scenario.get(`/v6/domains/${domain.name}/config`, (_req, res) => {
    res.json(config);
  });
  // One certificate for the apex and its wildcard, minus whatever `certs`
  // marks as missing. A missing subdomain drops the wildcard.
  client.scenario.get('/v5/certs', (req, res) => {
    expect(req.query.domain).toBe(domain.name);
    if (Object.values(certs).includes('error')) {
      res.status(403).json({
        error: { code: 'forbidden', message: 'Not authorized' },
      });
      return;
    }
    const missing = Object.keys(certs).filter(
      name => certs[name] === 'missing'
    );
    const cns = [
      ...(missing.includes(domain.name) ? [] : [domain.name]),
      ...(missing.some(name => name !== domain.name)
        ? []
        : [`*.${domain.name}`]),
    ];
    res.json({
      certs:
        cns.length > 0
          ? [
              {
                uid: 'cert_active',
                cns,
                expiration: '2027-01-01T00:00:00.000Z',
              },
            ]
          : [],
      pagination: { count: 1, next: null, prev: null },
    });
  });
  client.scenario.get(
    `/v1/registrar/domains/${encodeURIComponent(domain.name)}/price`,
    (_req, res) => {
      res.json({
        purchasePrice: null,
        renewalPrice: 12,
        transferPrice: null,
        years: 1,
      });
    }
  );
}

describe('domains inspect', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'domains';
      const subcommand = 'inspect';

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

  describe('machine-readable output', () => {
    it.each([
      ['--format', 'json'],
      ['--format=json'],
      ['-F', 'json'],
      ['--json'],
    ])('prints clean JSON for %s %s', async (...formatArgs: string[]) => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name, ...formatArgs);
      await expect(domains(client)).resolves.toEqual(0);

      const stdout = client.stdout.getFullOutput();
      const parsed = JSON.parse(stdout);
      // With --json, no progress line goes to stderr.
      expect(client.stderr.getFullOutput()).not.toContain('Fetching Domain');
      expect(parsed.domain).toMatchObject({
        name: domain.name,
        creator: domain.creator.username,
        edgeNetwork: true,
        renewalPrice: 12,
      });
      expect(parsed.nameservers).toEqual({
        intended: domain.intendedNameservers,
        current: domain.nameservers,
      });
      expect(parsed.projects).toEqual([
        { name: defaultProject.name, domains: [domain.name], redirects: [] },
      ]);
      expect(parsed.configuration).toEqual({
        misconfigured: null,
        conflicts: [],
      });
      expect(parsed.certificates).toEqual([
        {
          name: domain.name,
          covered: true,
          id: 'cert_active',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      ]);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it.each([
      true,
      false,
    ])('preserves misconfigured=%s', async misconfigured => {
      const domain = useDomain('9');
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain, { misconfigured });
      client.setArgv('domains', 'inspect', domain.name, '--format', 'json');
      await expect(domains(client)).resolves.toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).configuration).toEqual({
        misconfigured,
        conflicts: [],
      });
    });

    it('reports conflicting records and certificate coverage', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      const conflicts = [
        { name: domain.name, type: 'A' as const, value: '192.0.2.10' },
        { name: domain.name, type: 'AAAA' as const, value: '2001:db8::1' },
      ];
      useDomainInspectScenario(
        domain,
        { misconfigured: true, conflicts },
        { [domain.name]: 'missing' }
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);

      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.configuration).toEqual({ misconfigured: true, conflicts });
      expect(parsed.certificates).toEqual([
        { name: domain.name, covered: false, id: null, expiresAt: null },
      ]);
      expect(parsed.warnings).toEqual([
        {
          reason: 'dns_change_required',
          message: `${domain.name} is not configured properly and has DNS records that conflict with Vercel.`,
        },
      ]);
      expect(parsed.next).toEqual([
        {
          command: `vercel domains verify ${domain.name}`,
          argv: ['vercel', 'domains', 'verify', domain.name],
          when: 'Re-check after removing the conflicting DNS records',
        },
      ]);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('reports unknown configuration and certificate coverage as null', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      // Registered first so it wins over the scenario's config handler.
      client.scenario.get(`/v6/domains/${domain.name}/config`, (_req, res) => {
        res.status(403).json({
          error: { code: 'forbidden', message: 'Not authorized' },
        });
      });
      useDomainInspectScenario(domain, {}, { [domain.name]: 'error' });

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);

      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.configuration).toEqual({
        misconfigured: null,
        conflicts: null,
      });
      expect(parsed.certificates).toEqual([
        { name: domain.name, covered: null, id: null, expiresAt: null },
      ]);
      expect(parsed.warnings).toEqual([
        {
          reason: 'certificate_check_failed',
          message: `Couldn't check SSL certificate coverage for ${domain.name}.`,
        },
      ]);
      expect(parsed.next[0].command).toBe(
        `vercel domains inspect ${domain.name} --debug`
      );
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('does not emit a success payload when the domain is missing', async () => {
      useUser();
      client.scenario.get('/v5/domains/missing.example.com', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Domain not found' },
        });
      });
      useDomainInspectScenario({ name: 'missing.example.com' });
      client.setArgv('domains', 'inspect', 'missing.example.com', '--json');

      await expect(domains(client)).resolves.toEqual(1);
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('names the commands that check and price a domain it does not find', async () => {
      useUser();
      client.scenario.get('/v5/domains/missing.example.com', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Domain not found' },
        });
      });
      useDomainInspectScenario({ name: 'missing.example.com' });
      client.setArgv('domains', 'inspect', 'missing.example.com', '--json');

      await expect(domains(client)).resolves.toEqual(1);
      // stderr carries only the error document: no human error or hints.
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Error:');
      expect(stderr).not.toContain('To find out if you can buy it');
      const payload = JSON.parse(stderr);
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'domain_not_found',
      });
      expect(
        payload.next.map((step: { command: string }) => step.command)
      ).toEqual([
        expect.stringContaining('domains check missing.example.com'),
        expect.stringContaining('domains price missing.example.com'),
        expect.stringContaining('domains list'),
      ]);
    });

    it('keeps the human error and says how to check and price a domain it does not find', async () => {
      useUser();
      client.scenario.get('/v5/domains/missing.example.com', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Domain not found' },
        });
      });
      useDomainInspectScenario({ name: 'missing.example.com' });
      client.setArgv('domains', 'inspect', 'missing.example.com');

      await expect(domains(client)).resolves.toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Domain not found by "missing.example.com"');
      expect(stderr).toContain(
        'To find out if you can buy it, run `vercel domains check missing.example.com`.'
      );
      expect(stderr).toContain(
        'To get its price, run `vercel domains price missing.example.com`.'
      );
      expect(stderr).toContain('To see your domains, run `vercel domains ls`.');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each([
      {
        name: 'a verified registrant',
        respond: (res: any) => res.json({ verified: true }),
        expected: { status: 'verified' },
      },
      {
        name: 'an unverified registrant',
        respond: (res: any) =>
          res.json({
            verified: false,
            email: 'jane@example.com',
            verifyBy: '2026-11-14T00:00:00.000Z',
          }),
        expected: {
          status: 'unverified',
          email: 'jane@example.com',
          verifyBy: Date.parse('2026-11-14T00:00:00.000Z'),
        },
      },
      {
        // Not the same as nothing to verify: it may be unverified.
        name: 'a status it was refused as unknown',
        respond: (res: any) =>
          res.status(403).json({ error: { code: 'forbidden' } }),
        expected: { status: 'unknown' },
      },
      {
        name: 'a registrant the registrar has no record of as nothing to verify',
        respond: (res: any) =>
          res.status(404).json({ error: { code: 'not_found' } }),
        expected: null,
      },
    ])('reports $name', async ({ respond, expected }) => {
      const domain = useDomain('9');
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain);
      client.scenario.get(
        `/v1/registrar/domains/${domain.name}/contact-verification`,
        (_req, res) => respond(res)
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).registrantVerification
      ).toEqual(expected);
    });

    it('reports a registration too recent to verify as pending, with when to check again', async () => {
      const domain = useDomain('9');
      // Bought 10 minutes ago: the status is readable in about 20 minutes.
      Object.assign(domain, { boughtAt: Date.now() - 10 * 60 * 1000 });
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain);
      client.scenario.get(
        `/v1/registrar/domains/${domain.name}/contact-verification`,
        (_req, res) => {
          res.status(400).json({
            error: {
              code: 'bought_too_recently',
              message: `Domain ${domain.name} was bought too recently to determine verification status`,
            },
          });
        }
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);
      const { registrantVerification } = JSON.parse(
        client.stdout.getFullOutput()
      );
      expect(registrantVerification.status).toBe('pending');
      expect(registrantVerification.retryAfter).toBeGreaterThan(19 * 60);
      expect(registrantVerification.retryAfter).toBeLessThanOrEqual(20 * 60);
    });

    it('shows a pending registrant verification as a wait, not an error', async () => {
      const domain = useDomain('9');
      Object.assign(domain, { boughtAt: Date.now() });
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain);
      client.scenario.get(
        `/v1/registrar/domains/${domain.name}/contact-verification`,
        (_req, res) => {
          res.status(400).json({ error: { code: 'bought_too_recently' } });
        }
      );

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);
      await expect(client.stderr).toOutput(
        'Pending: the registrar reports it 30 minutes after purchase. Check again in 30 minutes'
      );
    });

    it('skips registrant verification for a domain registered elsewhere', async () => {
      const domain = useDomain('9');
      Object.assign(domain, { boughtAt: null });
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain);
      let asked = false;
      client.scenario.get(
        `/v1/registrar/domains/${domain.name}/contact-verification`,
        (_req, res) => {
          asked = true;
          res.json({ verified: true });
        }
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).registrantVerification
      ).toBeNull();
      expect(asked).toBe(false);
    });

    it('shows where a project domain redirects', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useDomainInspectScenario(domain);
      client.scenario.get(
        `/v1/domains/${domain.name}/project-domains`,
        (_req, res) => {
          res.json({
            projectDomains: [
              {
                name: `www.${domain.name}`,
                apexName: domain.name,
                projectId: defaultProject.id,
                redirect: domain.name,
                redirectStatusCode: 308,
                verified: true,
              },
            ],
            pagination: { count: 1, next: null, prev: null },
          });
        }
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).projects).toEqual([
        {
          name: defaultProject.name,
          domains: [`www.${domain.name}`],
          redirects: [
            {
              domain: `www.${domain.name}`,
              redirect: domain.name,
              redirectStatusCode: 308,
            },
          ],
        },
      ]);

      client.reset();
      useDomain('9');
      useUser();
      useProject();
      useDomainInspectScenario(domain);
      client.scenario.get(
        `/v1/domains/${domain.name}/project-domains`,
        (_req, res) => {
          res.json({
            projectDomains: [
              {
                name: `www.${domain.name}`,
                apexName: domain.name,
                projectId: defaultProject.id,
                redirect: domain.name,
                redirectStatusCode: 308,
                verified: true,
              },
            ],
            pagination: { count: 1, next: null, prev: null },
          });
        }
      );
      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);
      await expect(client.stderr).toOutput(
        `www.${domain.name} -> ${domain.name} (308)`
      );
    });

    it('rejects an unsupported output format before fetching', async () => {
      client.setArgv('domains', 'inspect', 'example.com', '--format', 'table');
      await expect(domains(client)).resolves.toEqual(2);
      expect(client.stdout.getFullOutput()).toBe('');
      await expect(client.stderr).toOutput('Invalid output format');
    });
  });

  describe('[name]', () => {
    it('tracks use of argument', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name);
      const exitCodePromise = domains(client);
      await expect(exitCodePromise).resolves.toEqual(null);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:inspect',
          value: 'inspect',
        },
        {
          key: 'argument:domain',
          value: '[REDACTED]',
        },
      ]);
    });

    it('lists projects referenced by the domain project-domains', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name);
      const exitCodePromise = domains(client);
      await expect(client.stderr).toOutput('Projects');
      await expect(client.stderr).toOutput(defaultProject.name);
      await expect(exitCodePromise).resolves.toEqual(null);
      expect(client.stderr.getFullOutput()).not.toContain('domains verify');
    });

    it('skips project-domain references whose project cannot be fetched', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      // Second reference points at a project the token cannot read
      // (stale reference / no read access) — inspect must not fail on it.
      useProjectDomains(domain.name, [
        defaultProject.id,
        'prj_inaccessible404',
      ]);
      client.scenario.get('/v9/projects/prj_inaccessible404', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name);
      const exitCodePromise = domains(client);
      await expect(client.stderr).toOutput(defaultProject.name);
      await expect(exitCodePromise).resolves.toEqual(null);
    });

    it('renders the assigned project-domain names, not production aliases', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      // A branch-specific assignment: the subdomain appears only in the
      // project-domains listing, never in the project's production aliases.
      useProjectDomains(
        domain.name,
        [defaultProject.id],
        `staging.${domain.name}`
      );
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name);
      const exitCodePromise = domains(client);
      await expect(client.stderr).toOutput(`staging.${domain.name}`);
      await expect(exitCodePromise).resolves.toEqual(null);
    });

    it('points a misconfigured domain to domains verify', async () => {
      const domain = useDomain('9');
      domain.name = `new.staging.${domain.name}`;
      client.scenario.get(
        `/v5/domains/${encodeURIComponent(domain.name)}`,
        (_req, res) => res.json({ domain })
      );
      useUser();
      useProjectDomains(domain.name, []);
      useDomainInspectScenario(domain, { misconfigured: true });

      client.setArgv('domains', 'inspect', domain.name);
      const exitCodePromise = domains(client);
      await expect(exitCodePromise).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(`${domain.name} is not configured properly.`);
      expect(output).toContain(
        `See the DNS records it needs:\n    vercel domains verify ${domain.name}`
      );
      expect(output).not.toContain('WARNING!');
      expect(output).not.toContain('76.76.21.21');
      expect(output).not.toContain('[recommended]');
      expect(output).not.toContain('Change your Domains');
      expect(output).not.toContain('We will run a verification');
    });

    it('lists conflicting DNS records without the generic warning when the domain is configured', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(domain, {
        misconfigured: false,
        conflicts: [{ name: domain.name, type: 'CAA', value: '0 issue ";"' }],
      });

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(
        `${domain.name} has DNS records that conflict with Vercel.`
      );
      expect(output).not.toContain('is not configured properly');
    });

    it('reports a misconfigured domain and its conflicting DNS records in one warning', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(domain, {
        misconfigured: true,
        conflicts: [
          { name: domain.name, type: 'A', value: '192.0.2.10' },
          { name: domain.name, type: 'AAAA', value: '2001:db8::1' },
        ],
      });

      client.setArgv('domains', 'inspect', domain.name, '--scope', 'my-team');
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(
        `${domain.name} is not configured properly and has DNS records that conflict with Vercel.`
      );
      expect(output).toMatch(
        new RegExp(`A\\s+${domain.name}\\s+192\\.0\\.2\\.10`)
      );
      expect(output).toMatch(
        new RegExp(`AAAA\\s+${domain.name}\\s+2001:db8::1`)
      );
      expect(output).toContain(
        `vercel domains verify ${domain.name} --scope my-team`
      );
      expect(output).toContain(
        'Remove them at your DNS provider, then see the records it still needs:'
      );
      expect(output.match(/is not configured properly/g)).toHaveLength(1);
      expect(output).not.toContain('No active SSL certificate');
    });

    it('warns when no certificate covers an assigned domain', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(
        domain,
        { misconfigured: false },
        { [domain.name]: 'missing' }
      );

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(
        `No active SSL certificate covers ${domain.name}`
      );
      expect(output).toContain(`vercel certs issue ${domain.name}`);
    });

    it('reports a failed certificate lookup without claiming a missing certificate', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      useDomainInspectScenario(
        domain,
        { misconfigured: false },
        { [domain.name]: 'error' }
      );

      client.setArgv('domains', 'inspect', domain.name, '--scope', 'my-team');
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(
        `Couldn't check SSL certificate coverage for ${domain.name}.`
      );
      expect(output).toContain(
        `vercel domains inspect ${domain.name} --debug --scope my-team`
      );
      expect(output).not.toContain('No active SSL certificate');
      expect(output).not.toContain('certs issue');
    });

    it('points another hostname without a certificate to domains verify, without looking up its DNS', async () => {
      const domain = useDomain('9');
      const name = `www.${domain.name}`;
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id], name);
      useDomainInspectScenario(
        domain,
        { misconfigured: false },
        { [name]: 'missing' }
      );
      let hostnameDnsLookups = 0;
      client.scenario.get(`/v6/domains/${name}/config`, (_req, res) => {
        hostnameDnsLookups += 1;
        res.json({ misconfigured: false });
      });

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).toContain(
        `No active SSL certificate covers ${name} on Vercel.`
      );
      expect(output).toContain(
        `Check its DNS configuration:\n    vercel domains verify ${name}`
      );
      expect(output).not.toContain('certs issue');
      expect(hostnameDnsLookups).toBe(0);
    });

    it('does not recommend issuance when DNS configuration is unknown', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      client.scenario.get(`/v6/domains/${domain.name}/config`, (_req, res) => {
        res.status(403).json({
          error: { code: 'forbidden', message: 'Not authorized' },
        });
      });
      useDomainInspectScenario(domain, {}, { [domain.name]: 'missing' });

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);

      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('certs issue');
      // The missing certificate is still reported, with the DNS check as the
      // next step.
      expect(output).toContain(
        `No active SSL certificate covers ${domain.name} on Vercel. Its DNS configuration couldn't be checked.`
      );
      expect(output).toContain(`vercel domains verify ${domain.name}`);
    });

    it('accepts wildcard certificate coverage for a subdomain', async () => {
      const domain = useDomain('9');
      const name = `www.${domain.name}`;
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id], name);
      useDomainInspectScenario(domain);

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).certificates).toEqual([
        {
          name,
          covered: true,
          id: 'cert_active',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      ]);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('quotes wildcard names and preserves scope in suggested commands', async () => {
      const domain = useDomain('9');
      const name = `*.${domain.name}`;
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id], name);
      useDomainInspectScenario(domain, {}, { [name]: 'missing' });
      client.setArgv('domains', 'inspect', domain.name, '--scope', 'my-team');
      await expect(domains(client)).resolves.toEqual(null);
      expect(client.stderr.getFullOutput()).toContain(
        `vercel domains verify '${name}' --scope my-team`
      );
    });

    it.each([
      { changed: 'createdAt', minutesAgo: 3, pending: true },
      { changed: 'updatedAt', minutesAgo: 3, pending: true },
      { changed: 'createdAt', minutesAgo: 45, pending: false },
    ])('says a certificate is still being issued for a hostname with $changed $minutesAgo minutes ago: $pending', async ({
      changed,
      minutesAgo,
      pending,
    }) => {
      const domain = useDomain('9');
      useUser();
      useProject();
      client.scenario.get(
        `/v1/domains/${domain.name}/project-domains`,
        (_req, res) => {
          res.json({
            projectDomains: [
              {
                name: domain.name,
                projectId: defaultProject.id,
                createdAt: Date.now() - 24 * 60 * 60_000,
                [changed]: Date.now() - minutesAgo * 60_000,
              },
            ],
            pagination: { next: null },
          });
        }
      );
      useDomainInspectScenario(
        domain,
        { misconfigured: false },
        { [domain.name]: 'missing' }
      );

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);

      const { warnings, next } = JSON.parse(client.stdout.getFullOutput());
      expect(warnings).toEqual([
        pending
          ? {
              reason: 'certificate_pending',
              message: `No SSL certificate covers ${domain.name} yet. It was added 3 minutes ago and Vercel is still issuing one.`,
            }
          : {
              reason: 'certificate_missing',
              message: `No active SSL certificate covers ${domain.name} on Vercel.`,
            },
      ]);
      expect(next?.[0].command).toBe(
        pending ? undefined : `vercel certs issue ${domain.name}`
      );
    });

    it('summarizes many hostnames without a certificate in one warning', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      const names = [
        ...Array.from({ length: 12 }, (_, i) => `sub${i}.${domain.name}`),
        domain.name,
      ];
      client.scenario.get(
        `/v1/domains/${domain.name}/project-domains`,
        (_req, res) => {
          res.json({
            projectDomains: names.map(name => ({
              name,
              projectId: defaultProject.id,
            })),
            pagination: { next: null },
          });
        }
      );
      let certRequests = 0;
      client.scenario.get('/v5/certs', (_req, _res, next) => {
        certRequests += 1;
        next?.();
      });
      useDomainInspectScenario(
        domain,
        { misconfigured: false },
        { [domain.name]: 'missing', [names[0]]: 'missing' }
      );

      client.setArgv('domains', 'inspect', domain.name);
      await expect(domains(client)).resolves.toEqual(null);

      expect(certRequests).toBe(1);
      const output = client.stderr.getFullOutput();
      expect(output).toContain(`vercel certs issue ${domain.name}`);
      expect(output).toContain(
        [
          '12 assigned domains have no active SSL certificate on Vercel.',
          ...names.slice(0, 5).map(name => `  ${name}`),
          '  and 7 more',
        ].join('\n')
      );
      expect(output).toContain(
        `Check the DNS configuration of one:\n    vercel domains verify ${names[0]}`
      );
    });

    it('checks only the inspected domain by name when the certificate listing is partial', async () => {
      const domain = useDomain('9');
      const name = `www.${domain.name}`;
      useUser();
      useProject();
      client.scenario.get(
        `/v1/domains/${domain.name}/project-domains`,
        (_req, res) => {
          res.json({
            projectDomains: [domain.name, name].map(assigned => ({
              name: assigned,
              projectId: defaultProject.id,
            })),
            pagination: { next: null },
          });
        }
      );
      const certQueries: string[] = [];
      client.scenario.get('/v5/certs', (req, res) => {
        certQueries.push(req.query.cn ? `cn=${req.query.cn}` : 'domain');
        res.json({
          certs: req.query.cn
            ? []
            : [
                {
                  uid: 'cert_other',
                  cns: [`other.${domain.name}`],
                  expiration: '2027-01-01T00:00:00.000Z',
                },
              ],
          pagination: { count: 1, next: req.query.cn ? null : 1, prev: null },
        });
      });
      useDomainInspectScenario(domain, { misconfigured: false });

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);

      expect(certQueries).toEqual(['domain', `cn=${domain.name}`]);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.certificates).toEqual([
        { name: domain.name, covered: false, id: null, expiresAt: null },
        { name, covered: null, id: null, expiresAt: null },
      ]);
      expect(parsed.warnings).toEqual([
        {
          reason: 'certificate_missing',
          message: `No active SSL certificate covers ${domain.name} on Vercel.`,
        },
      ]);
    });

    it('reports a failed lookup of the inspected domain when the certificate listing is partial', async () => {
      const domain = useDomain('9');
      useUser();
      useProject();
      useProjectDomains(domain.name, [defaultProject.id]);
      client.scenario.get('/v5/certs', (req, res) => {
        if (req.query.cn) {
          res.status(403).json({
            error: { code: 'forbidden', message: 'Not authorized' },
          });
          return;
        }
        res.json({ certs: [], pagination: { count: 0, next: 1, prev: null } });
      });
      useDomainInspectScenario(domain, { misconfigured: false });

      client.setArgv('domains', 'inspect', domain.name, '--json');
      await expect(domains(client)).resolves.toEqual(0);

      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.certificates).toEqual([
        { name: domain.name, covered: null, id: null, expiresAt: null },
      ]);
      expect(parsed.warnings).toEqual([
        {
          reason: 'certificate_check_failed',
          message: `Couldn't check SSL certificate coverage for ${domain.name}.`,
        },
      ]);
    });
  });
});
