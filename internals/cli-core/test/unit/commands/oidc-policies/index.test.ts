import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import oidcPolicies from '../../../../src/commands/oidc-policies';
import { introspectToken } from '../../../../src/util/introspect-token';
import type { OidcPolicy } from '../../../../src/util/oidc-policies/api';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const introspectTokenMock = vi.mocked(introspectToken);

const VERCEL_CLI = 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp';
const TURBOREPO_CLI = 'cl_kyUx2zVvA4MGptBohkmtYHJly2XltXzD';
const VCR = 'cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0';
const GITHUB = 'https://token.actions.githubusercontent.com';

const cliPolicy: OidcPolicy = {
  policyId: 'pol_cli',
  appId: VERCEL_CLI,
  clientId: VERCEL_CLI,
  issuerUrl: GITHUB,
  teamId: 'team_acme',
  name: 'deploy-from-ci',
  claims: [
    {
      name: 'aud',
      values: [{ value: 'https://github.com/acme', wildcards: false }],
    },
    { name: 'repository', values: [{ value: 'acme/web', wildcards: false }] },
  ],
  permissions: ['read-write:deployment', 'read:project'],
  commands: ['deploy'],
  resources: { projectIds: ['prj_web'] },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const vcrPolicy: OidcPolicy = {
  ...cliPolicy,
  policyId: 'pol_vcr',
  appId: VCR,
  clientId: VCR,
  name: null,
  permissions: ['read-write:vcr'],
  commands: null,
  resources: null,
};

const turboPolicy: OidcPolicy = {
  ...vcrPolicy,
  policyId: 'pol_turbo',
  appId: TURBOREPO_CLI,
  clientId: TURBOREPO_CLI,
  permissions: ['*'],
  resources: { projectIds: ['*'] },
};

function run(...args: string[]) {
  client.setArgv('oidc-policies', ...args);
  return oidcPolicies(client);
}

function stdoutJson() {
  return JSON.parse(client.stdout.getFullOutput());
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

function captureCreate() {
  const bodies: unknown[] = [];
  client.scenario.post('/v1/oidc-policies', (req, res) => {
    bodies.push(req.body);
    res.status(201).json({ ...cliPolicy, ...req.body, policyId: 'pol_new' });
  });
  return bodies;
}

const githubClaims = [
  '--issuer',
  GITHUB,
  '--claim',
  'aud=https://github.com/acme',
  '--claim',
  'repository=acme/web',
];

describe('oidc-policies', () => {
  it('rejects an unknown subcommand', async () => {
    expect(await run('frobnicate')).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unknown command frobnicate'
    );
  });

  it('records option values only from closed sets', async () => {
    useUser();
    const bodies = captureCreate();
    expect(
      await run(
        'create',
        '--app',
        'vercel-container-registry',
        ...githubClaims,
        '--access',
        'read-write',
        '--json'
      )
    ).toBe(0);
    expect(bodies).toHaveLength(1);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'option:app', value: 'vercel-container-registry' },
      { key: 'option:issuer', value: '[REDACTED]' },
      { key: 'option:claim', value: '[REDACTED],[REDACTED]' },
      { key: 'option:access', value: 'read-write' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'output:oidc-policy-id', value: 'pol_new' },
    ]);
  });

  describe('list', () => {
    beforeEach(() => {
      useUser();
    });

    it('lists policies as JSON', async () => {
      client.scenario.get('/v1/oidc-policies', (req, res) => {
        expect(req.query.limit).toBe('100');
        res.json({ policies: [cliPolicy, vcrPolicy], pagination: {} });
      });
      expect(await run('ls', '--json')).toBe(0);
      expect(stdoutJson()).toEqual({
        oidcPolicies: [cliPolicy, vcrPolicy],
        pagination: { next: null },
      });
    });

    it('follows the next page cursor', async () => {
      client.scenario.get('/v1/oidc-policies', (req, res) => {
        if (req.query.nextPageCursor === 'page-2') {
          res.json({ policies: [vcrPolicy], pagination: {} });
          return;
        }
        res.json({
          policies: [cliPolicy],
          pagination: { nextPageCursor: 'page-2' },
        });
      });
      expect(await run('list', '--json')).toBe(0);
      expect(stdoutJson().oidcPolicies).toHaveLength(2);
    });

    it('filters by app', async () => {
      client.scenario.get('/v1/oidc-policies', (req, res) => {
        expect(req.query.appId).toBe(VCR);
        res.json({ policies: [vcrPolicy], pagination: {} });
      });
      expect(await run('list', '--app', 'vercel-container-registry')).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('pol_vcr');
      expect(output).toContain('read-write:vcr');
    });

    function listPolicies(...policies: OidcPolicy[]) {
      client.scenario.get('/v1/oidc-policies', (_req, res) =>
        res.json({ policies, pagination: {} })
      );
    }

    function setColumns(columns: number) {
      Object.defineProperty(client.stdout, 'columns', { value: columns });
    }

    it('summarizes access and projects in a table', async () => {
      setColumns(200);
      listPolicies(
        { ...cliPolicy, commands: ['deploy', 'env pull (production)'] },
        vcrPolicy,
        turboPolicy
      );
      expect(await run('list')).toBe(0);
      const lines = client.stdout.getFullOutput().trim().split('\n');
      expect(lines[1]).toMatch(
        /deploy-from-ci +pol_cli +vercel-cli +token\.actions\.githubusercontent\.com +2 commands +1 project$/
      );
      expect(lines[2]).toMatch(/read-write:vcr +all$/);
      expect(lines[3]).toMatch(/turborepo-cli .* all +-$/);
    });

    it('drops the issuer, then cuts the name, to fit the terminal', async () => {
      setColumns(110);
      listPolicies({ ...cliPolicy, name: 'a'.repeat(60) });
      expect(await run('list')).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).not.toContain('Issuer');
      expect(output).toContain('…');
      expect(output).toContain('pol_cli');
      expect(output).toContain('1 project');
      for (const line of output.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(110);
      }
    });

    it('prints one block per policy when the table cannot fit', async () => {
      setColumns(40);
      listPolicies(cliPolicy);
      expect(await run('list')).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        [
          '  deploy-from-ci',
          '  pol_cli',
          '  vercel-cli  deploy  projects: 1 project',
          '',
        ].join('\n')
      );
    });

    it('prints every value in tab-separated rows on a non-TTY stdout', async () => {
      client.stdout.isTTY = false;
      listPolicies(
        { ...cliPolicy, commands: ['deploy', 'env pull (production)'] },
        turboPolicy
      );
      expect(await run('list')).toBe(0);
      expect(
        client.stdout
          .getFullOutput()
          .trim()
          .split('\n')
          .map(line => line.split('\t'))
      ).toEqual([
        ['Name', 'OIDC Policy ID', 'App', 'Issuer', 'Access', 'Projects'],
        [
          'deploy-from-ci',
          'pol_cli',
          'vercel-cli',
          GITHUB,
          'deploy, env pull (production)',
          'prj_web',
        ],
        ['-', 'pol_turbo', 'turborepo-cli', GITHUB, 'all', '-'],
      ]);
    });

    it('shows the empty state', async () => {
      client.scenario.get('/v1/oidc-policies', (_req, res) =>
        res.json({ policies: [], pagination: {} })
      );
      expect(await run('list')).toBe(0);
      expect(client.stderr.getFullOutput()).toContain('No OIDC policies under');
    });

    it('rejects an unknown app before any request', async () => {
      expect(await run('list', '--app', 'turbo', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    });
  });

  describe('inspect', () => {
    beforeEach(() => {
      useUser();
    });

    it('prints the policy as JSON', async () => {
      client.scenario.get('/v1/oidc-policies/pol_cli', (_req, res) =>
        res.json(cliPolicy)
      );
      expect(await run('inspect', 'pol_cli', '--json')).toBe(0);
      expect(stdoutJson()).toEqual({ oidcPolicy: cliPolicy });
    });

    it('prints the claims, commands, permissions, and projects', async () => {
      client.scenario.get('/v1/oidc-policies/pol_cli', (_req, res) =>
        res.json(cliPolicy)
      );
      expect(await run('inspect', 'pol_cli')).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('repository=acme/web');
      expect(output).toContain(
        [
          '  Commands        deploy',
          '  Permissions     read-write:deployment',
          '                  read:project',
          '  Projects        prj_web',
        ].join('\n')
      );
    });

    it('marks wildcard claim values', async () => {
      client.scenario.get('/v1/oidc-policies/pol_cli', (_req, res) =>
        res.json({
          ...cliPolicy,
          claims: [
            ...cliPolicy.claims,
            {
              name: 'workflow_ref',
              values: [{ value: 'acme/web/ci.yml@*', wildcards: true }],
            },
          ],
        })
      );
      expect(await run('inspect', 'pol_cli')).toBe(0);
      expect(client.stdout.getFullOutput()).toContain(
        'workflow_ref=acme/web/ci.yml@* (wildcard)'
      );
    });

    it('lists the first 5 commands and how to see the rest', async () => {
      const commands = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
      client.scenario.get('/v1/oidc-policies/pol_cli', (_req, res) =>
        res.json({ ...cliPolicy, commands })
      );
      expect(await run('inspect', 'pol_cli')).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('                  e\n');
      expect(output).not.toContain('                  f\n');
      expect(output).toContain('and 2 more');
      expect(output).toContain('vercel oidc-policies inspect pol_cli --json');
    });

    it('shows no projects for a Turborepo CLI policy', async () => {
      client.scenario.get('/v1/oidc-policies/pol_turbo', (_req, res) =>
        res.json(turboPolicy)
      );
      expect(await run('inspect', 'pol_turbo')).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('  Permissions     all');
      expect(output).not.toContain('Projects');
    });

    it('reports a missing policy', async () => {
      client.scenario.get('/v1/oidc-policies/pol_gone', (_req, res) =>
        res
          .status(404)
          .json({ error: { code: 'not_found', message: 'Policy not found.' } })
      );
      expect(await run('inspect', 'pol_gone', '--json')).toBe(1);
      expect(stderrJson()).toMatchObject({ reason: 'not_found' });
    });

    it('requires an OIDC policy ID', async () => {
      expect(await run('inspect', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({ reason: 'missing_arguments' });
    });

    it('rejects an ID without the pol_ prefix', async () => {
      expect(await run('inspect', 'cli-commands', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    });
  });

  describe('create', () => {
    beforeEach(() => {
      useUser();
    });

    it('creates a Vercel CLI policy for named projects', async () => {
      client.scenario.get('/v9/projects/:name', (req, res) =>
        res.json({ id: `prj_${req.params.name}`, name: req.params.name })
      );
      const bodies = captureCreate();
      expect(
        await run(
          'create',
          '--name',
          'deploy-from-ci',
          ...githubClaims,
          '--claim',
          'repository=acme/docs',
          '--command',
          'deploy',
          '--command',
          'env pull (production)',
          '--project',
          'web,docs',
          '--json'
        )
      ).toBe(0);
      expect(bodies).toEqual([
        {
          appId: VERCEL_CLI,
          name: 'deploy-from-ci',
          issuerUrl: GITHUB,
          claims: [
            {
              name: 'aud',
              values: [{ value: 'https://github.com/acme', wildcards: false }],
            },
            {
              name: 'repository',
              values: [
                { value: 'acme/web', wildcards: false },
                { value: 'acme/docs', wildcards: false },
              ],
            },
          ],
          commands: ['deploy', 'env pull (production)'],
          resources: { projectIds: ['prj_web', 'prj_docs'] },
        },
      ]);
      expect(stdoutJson()).toMatchObject({
        oidcPolicy: { policyId: 'pol_new' },
        outcome: 'created',
        next: [{ command: 'vercel oidc-policies inspect pol_new' }],
      });
    });

    it('gives Vercel Container Registry read access by default', async () => {
      const bodies = captureCreate();
      expect(
        await run(
          'create',
          '--app',
          'vercel-container-registry',
          ...githubClaims,
          '--json'
        )
      ).toBe(0);
      expect(bodies[0]).toMatchObject({
        appId: VCR,
        permissions: ['read:vcr'],
      });
    });

    it('gives Turborepo CLI its full access', async () => {
      const bodies = captureCreate();
      expect(
        await run('create', '--app', 'turborepo-cli', ...githubClaims, '--json')
      ).toBe(0);
      expect(bodies[0]).toMatchObject({
        appId: TURBOREPO_CLI,
        permissions: ['*'],
        resources: { projectIds: ['*'] },
      });
    });

    it('applies a policy to every project when --project is omitted', async () => {
      const bodies = captureCreate();
      expect(
        await run('create', ...githubClaims, '--command', 'deploy', '--json')
      ).toBe(0);
      expect(bodies[0]).toMatchObject({ resources: { projectIds: ['*'] } });
    });

    it('leaves the claims an issuer needs besides aud to the API', async () => {
      const bodies = captureCreate();
      expect(
        await run(
          'create',
          '--issuer',
          GITHUB,
          '--claim',
          'aud=https://github.com/acme',
          '--command',
          'deploy',
          '--json'
        )
      ).toBe(0);
      expect(bodies[0]).toMatchObject({
        claims: [
          {
            name: 'aud',
            values: [{ value: 'https://github.com/acme', wildcards: false }],
          },
        ],
      });
    });

    it('prints the policy ID on a non-TTY stdout', async () => {
      client.stdout.isTTY = false;
      captureCreate();
      expect(await run('create', ...githubClaims, '--command', 'deploy')).toBe(
        0
      );
      expect(client.stdout.getFullOutput().trim()).toBe('pol_new');
      expect(client.stderr.getFullOutput()).toContain(
        'Created OIDC policy pol_new'
      );
    });

    it.each([
      [['--command', 'deploy'], 'missing_arguments', 'without --issuer'],
      [
        [
          '--issuer',
          GITHUB,
          '--claim',
          'repository=acme/web',
          '--command',
          'deploy',
        ],
        'invalid_arguments',
        'without an aud claim',
      ],
      [
        [
          '--issuer',
          'http://issuer.example.com',
          '--claim',
          'aud=x',
          '--claim',
          'sub=y',
          '--command',
          'deploy',
        ],
        'invalid_arguments',
        'with an http issuer',
      ],
      [githubClaims, 'missing_arguments', 'for Vercel CLI without --command'],
      [
        [...githubClaims, '--command', 'deploy', '--access', 'read'],
        'invalid_arguments',
        'with --access for Vercel CLI',
      ],
      [
        [
          '--app',
          'vercel-container-registry',
          ...githubClaims,
          '--command',
          'deploy',
        ],
        'invalid_arguments',
        'with --command for Vercel Container Registry',
      ],
      [
        [
          '--app',
          'vercel-container-registry',
          ...githubClaims,
          '--access',
          'admin',
        ],
        'invalid_arguments',
        'with an unknown access level',
      ],
      [
        ['--app', 'turborepo-cli', ...githubClaims, '--project', 'web'],
        'invalid_arguments',
        'with --project for Turborepo CLI',
      ],
      [
        [...githubClaims, '--command', 'deploy', '--claim', 'repository'],
        'invalid_arguments',
        'with a claim missing its value',
      ],
    ])('stops before any request %#: %s %s', async (args, reason) => {
      const bodies = captureCreate();
      expect(await run('create', ...args, '--json')).toBe(2);
      expect(bodies).toEqual([]);
      expect(stderrJson()).toMatchObject({ reason });
    });

    it('rejects an empty --project before any request', async () => {
      const bodies = captureCreate();
      expect(
        await run(
          'create',
          ...githubClaims,
          '--command',
          'deploy',
          '--project',
          '',
          '--json'
        )
      ).toBe(2);
      expect(bodies).toEqual([]);
      expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('never retries a failed create', async () => {
      let calls = 0;
      client.scenario.post('/v1/oidc-policies', (_req, res) => {
        calls++;
        res.status(500).json({ error: { code: 'internal', message: 'boom' } });
      });
      expect(
        await run('create', ...githubClaims, '--command', 'deploy', '--json')
      ).toBe(1);
      expect(calls).toBe(1);
      expect(stderrJson()).toMatchObject({
        reason: 'unknown_outcome',
        next: [{ command: 'vercel oidc-policies list' }],
      });
    });

    it('leaves the claims out of the receipt', async () => {
      captureCreate();
      expect(await run('create', ...githubClaims, '--command', 'deploy')).toBe(
        0
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Created OIDC policy pol_new');
      expect(stderr).not.toContain('acme/web');
    });

    it('reports a project that does not exist', async () => {
      client.scenario.get('/v9/projects/:name', (_req, res) =>
        res.status(404).json({ error: { code: 'not_found' } })
      );
      const bodies = captureCreate();
      expect(
        await run(
          'create',
          ...githubClaims,
          '--command',
          'deploy',
          '--project',
          'nope',
          '--json'
        )
      ).toBe(1);
      expect(bodies).toEqual([]);
      expect(stderrJson()).toMatchObject({ reason: 'not_found' });
    });

    it('explains a forbidden create', async () => {
      client.scenario.post('/v1/oidc-policies', (_req, res) =>
        res
          .status(403)
          .json({ error: { code: 'forbidden', message: 'Not authorized' } })
      );
      expect(
        await run('create', ...githubClaims, '--command', 'deploy', '--json')
      ).toBe(1);
      expect(stderrJson()).toMatchObject({ reason: 'permission_denied' });
    });
  });

  describe('update', () => {
    beforeEach(() => {
      useUser();
    });

    function capturePatch(policy = cliPolicy) {
      const bodies: unknown[] = [];
      client.scenario.get(`/v1/oidc-policies/${policy.policyId}`, (_req, res) =>
        res.json(policy)
      );
      client.scenario.patch(
        `/v1/oidc-policies/${policy.policyId}`,
        (req, res) => {
          bodies.push(req.body);
          res.json({ ...policy, ...req.body });
        }
      );
      return bodies;
    }

    it('replaces the claims and commands', async () => {
      const bodies = capturePatch();
      expect(
        await run(
          'update',
          'pol_cli',
          '--claim',
          'aud=https://github.com/acme',
          '--claim',
          'repository=acme/web',
          '--claim',
          'ref=refs/heads/main',
          '--command',
          'deploy',
          '--command',
          'promote',
          '--json'
        )
      ).toBe(0);
      expect(bodies).toEqual([
        {
          claims: [
            {
              name: 'aud',
              values: [{ value: 'https://github.com/acme', wildcards: false }],
            },
            {
              name: 'repository',
              values: [{ value: 'acme/web', wildcards: false }],
            },
            {
              name: 'ref',
              values: [{ value: 'refs/heads/main', wildcards: false }],
            },
          ],
          commands: ['deploy', 'promote'],
        },
      ]);
      expect(stdoutJson()).toMatchObject({ outcome: 'updated' });
    });

    it('keeps wildcard values that are passed again', async () => {
      const glob = 'acme/web/.github/workflows/ci.yml@*';
      const bodies = capturePatch({
        ...cliPolicy,
        claims: [
          ...cliPolicy.claims,
          { name: 'workflow_ref', values: [{ value: glob, wildcards: true }] },
        ],
      });
      expect(
        await run(
          'update',
          'pol_cli',
          '--claim',
          'aud=https://github.com/acme',
          '--claim',
          `workflow_ref=${glob}`,
          '--claim',
          'workflow_ref=acme/web/.github/workflows/release.yml@*',
          '--json'
        )
      ).toBe(0);
      expect(bodies).toEqual([
        {
          claims: [
            {
              name: 'aud',
              values: [{ value: 'https://github.com/acme', wildcards: false }],
            },
            {
              name: 'workflow_ref',
              values: [
                { value: glob, wildcards: true },
                {
                  value: 'acme/web/.github/workflows/release.yml@*',
                  wildcards: false,
                },
              ],
            },
          ],
        },
      ]);
    });

    it('applies a policy to all projects', async () => {
      const bodies = capturePatch();
      expect(await run('update', 'pol_cli', '--all-projects', '--json')).toBe(
        0
      );
      expect(bodies).toEqual([{ resources: { projectIds: ['*'] } }]);
    });

    it('changes Vercel Container Registry access', async () => {
      const bodies = capturePatch(vcrPolicy);
      expect(await run('update', 'pol_vcr', '--access', 'read', '--json')).toBe(
        0
      );
      expect(bodies).toEqual([{ permissions: ['read:vcr'] }]);
    });

    it('rejects an option that does not fit the policy app', async () => {
      const bodies = capturePatch();
      expect(await run('update', 'pol_cli', '--access', 'read', '--json')).toBe(
        2
      );
      expect(bodies).toEqual([]);
      expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('requires an option to change', async () => {
      expect(await run('update', 'pol_cli', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({ reason: 'missing_arguments' });
    });

    it('rejects an empty --project before any request', async () => {
      const bodies = capturePatch();
      expect(await run('update', 'pol_cli', '--project', ' , ', '--json')).toBe(
        2
      );
      expect(bodies).toEqual([]);
      expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('rejects --project with --all-projects', async () => {
      expect(
        await run(
          'update',
          'pol_cli',
          '--project',
          'web',
          '--all-projects',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    });
  });

  describe('delete', () => {
    beforeEach(() => {
      useUser();
    });

    function captureDelete() {
      const deleted: string[] = [];
      client.scenario.get('/v1/oidc-policies/pol_cli', (_req, res) =>
        res.json(cliPolicy)
      );
      client.scenario.delete('/v1/oidc-policies/pol_cli', (_req, res) => {
        deleted.push('pol_cli');
        res.status(204).end();
      });
      return deleted;
    }

    it('deletes with --confirm-name', async () => {
      const deleted = captureDelete();
      const confirm = vi.spyOn(client.input, 'confirm');
      expect(
        await run('rm', 'pol_cli', '--confirm-name', 'pol_cli', '--json')
      ).toBe(0);
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted).toEqual(['pol_cli']);
      expect(stdoutJson()).toMatchObject({
        oidcPolicy: { policyId: 'pol_cli', name: 'deploy-from-ci' },
        outcome: 'deleted',
        next: [{ command: 'vercel oidc-policies list' }],
      });
    });

    it('stops an agent without --confirm-name', async () => {
      const deleted = captureDelete();
      client.isAgent = true;
      client.nonInteractive = true;
      expect(await run('delete', 'pol_cli')).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        next: [
          {
            command:
              'vercel oidc-policies delete pol_cli --confirm-name pol_cli',
          },
        ],
      });
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      const deleted = captureDelete();
      client.stdin.isTTY = false;
      expect(await run('delete', 'pol_cli', '--yes')).toBe(0);
      expect(deleted).toEqual(['pol_cli']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name pol_cli.'
      );
    });

    it("doesn't let an agent approve with --yes", async () => {
      const deleted = captureDelete();
      client.isAgent = true;
      client.nonInteractive = true;
      expect(await run('delete', 'pol_cli', '--yes', '--json')).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
        hint: expect.stringContaining("--yes doesn't approve this command."),
      });
    });

    it('does nothing when the prompt is declined', async () => {
      const deleted = captureDelete();
      const exitCode = run('delete', 'pol_cli');
      await expect(client.stderr).toOutput('Delete');
      client.stdin.write('n\n');
      expect(await exitCode).toBe(130);
      expect(deleted).toEqual([]);
    });
  });
  describe('with an app token that cannot read its team', () => {
    beforeEach(() => {
      client.scenario.get('/v2/user', (_req, res) => {
        res
          .status(403)
          .json({ error: { code: 'forbidden', message: 'forbidden' } });
      });
      client.scenario.get('/teams/:id', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'team_unauthorized',
            message: 'You are not authorized',
          },
        });
      });
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: VERCEL_CLI,
        client_name: 'Vercel CLI',
        team: { id: 'team_acme' },
      });
    });

    afterEach(() => {
      introspectTokenMock.mockReset();
    });

    it('lists the policies of the token team', async () => {
      client.scenario.get('/v1/oidc-policies', (req, res) => {
        expect(req.query.teamId).toBe('team_acme');
        res.json({ policies: [cliPolicy], pagination: {} });
      });
      expect(await run('list')).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('pol_cli');
    });

    it('creates a policy in the token team', async () => {
      client.scenario.post('/v1/oidc-policies', (req, res) => {
        expect(req.query.teamId).toBe('team_acme');
        res.status(201).json({ ...cliPolicy, policyId: 'pol_new' });
      });
      expect(
        await run('create', ...githubClaims, '--command', 'deploy', '--json')
      ).toBe(0);
      expect(stdoutJson()).toMatchObject({ outcome: 'created' });
    });

    it('inspects, updates, and deletes in the token team', async () => {
      client.scenario.get('/v1/oidc-policies/pol_cli', (req, res) => {
        expect(req.query.teamId).toBe('team_acme');
        res.json(cliPolicy);
      });
      client.scenario.patch('/v1/oidc-policies/pol_cli', (req, res) => {
        expect(req.query.teamId).toBe('team_acme');
        res.json({ ...cliPolicy, ...req.body });
      });
      client.scenario.delete('/v1/oidc-policies/pol_cli', (req, res) => {
        expect(req.query.teamId).toBe('team_acme');
        res.status(204).end();
      });
      expect(await run('inspect', 'pol_cli', '--json')).toBe(0);
      expect(
        await run('update', 'pol_cli', '--name', 'renamed', '--json')
      ).toBe(0);
      expect(
        await run('delete', 'pol_cli', '--confirm-name', 'pol_cli', '--json')
      ).toBe(0);
    });
  });
});
