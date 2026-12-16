import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJSONSync } from 'fs-extra';
import { join } from 'path';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { pageIntegrityCommand } from '../../../../src/commands/page-integrity/command';
import * as pageIntegrityApi from '../../../../src/util/page-integrity/api';
import * as pageIntegrityFormat from '../../../../src/util/page-integrity/format';
import * as projectContext from '../../../../src/util/projects/resolve-project-context';
import { InvalidToken } from '../../../../src/util/errors-ts';
import { PageIntegrityTelemetryClient } from '../../../../src/util/telemetry/commands/page-integrity';
import type {
  PageIntegrityConnectSrcResource,
  PageIntegrityHeaderResource,
  PageIntegrityScriptResource,
} from '../../../../src/util/page-integrity/types';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const base = '/v1/security/page-integrity';
const target = { teamId: 'team_dummy', projectId: 'schedules-test-project' };
const script: PageIntegrityScriptResource = {
  id: 'https://cdn.example.com/checkout.js',
  kind: 'script',
  status: 'pending',
  justification: null,
  modifiedBy: null,
  modifiedAt: null,
  firstSeen: 1_700_000_000_000,
  lastSeen: 1_700_000_100_000,
  lastChecked: 1_700_000_200_000,
  source: 'crawler',
  contentHash: 'sha256-checkout',
  approvalRuleKey: null,
  approvalScope: 'preview',
  decisionHistory: [
    {
      status: 'approved',
      userId: 'user_reviewer',
      justification: 'Reviewed checkout script',
      hash: 'sha256-previous',
      timestamp: 1_699_999_000_000,
      source: 'script-approval-rule',
      approvalRuleKey: 'checkout-rule',
      ruleCreatedAt: 1_699_998_000_000,
    },
  ],
  staticSignals: {
    inputCapture: ['input'],
    networkApis: ['fetch'],
    destinationHosts: ['api.example.com'],
    hasDynamicDestinations: true,
    targetingKeywords: ['checkout'],
    obfuscation: {
      computedMemberRatio: 0.1,
      hexIdentifierRatio: 0.2,
      stringArrayIndirection: 0.3,
      highEntropyLiteralRatio: 0.4,
      encodedExecutionDensity: 0.5,
      indirectExecutionChain: 0.6,
    },
  },
  seenInProduction: true,
  seenInPreview: true,
  seenOnPages: ['/checkout', '/cart'],
};
const header: PageIntegrityHeaderResource = {
  id: 'content-security-policy',
  kind: 'header',
  headerName: 'content-security-policy',
  approved: [
    {
      hash: 'approved-hash',
      value: "default-src 'self'",
      modifiedBy: 'user_reviewer',
      modifiedAt: 1_700_000_100_000,
      decisionHistory: [
        {
          status: 'approved',
          userId: 'user_reviewer',
          justification: 'Reviewed policy',
          hash: 'approved-hash',
          timestamp: 1_700_000_100_000,
        },
      ],
    },
  ],
  rejected: [
    {
      hash: 'rejected-hash',
      value: null,
      modifiedBy: null,
      modifiedAt: null,
    },
  ],
  pending: [
    {
      hash: 'pending-hash',
      value: "default-src 'none'",
      firstSeen: 1_700_000_000_000,
      lastSeen: 1_700_000_100_000,
      observationCount: 5,
      sampleDeploymentId: 'dpl_checkout',
      samplePath: '/checkout',
    },
  ],
};
const connection: PageIntegrityConnectSrcResource = {
  id: 'https://api.example.com',
  kind: 'connectSrc',
  status: 'approved',
  justification: 'Required checkout API',
  modifiedBy: 'user_reviewer',
  modifiedAt: 1_700_000_100_000,
  firstSeen: 1_700_000_000_000,
  lastSeen: 1_700_000_100_000,
  source: 'csp-report',
  approvalScope: 'all',
  seenInProduction: true,
  seenInPreview: false,
  seenOnPages: ['/checkout'],
  decisionHistory: [
    {
      status: 'approved',
      userId: 'user_reviewer',
      justification: 'Required checkout API',
      hash: 'connection-hash',
      timestamp: 1_700_000_100_000,
    },
  ],
  normalization: {
    normalized: true,
    appliedDomain: 'example.com',
    ruleSource: 'default',
    justification: null,
  },
};
const monitoredPath = { match: 'equals', value: '/checkout' };
const monitoringConfig = {
  enabled: true,
  mode: 'report-only',
  enforcementScope: 'all',
  enforcePercentage: 0,
  enabledForPaths: [monitoredPath],
};
const configuration = {
  monitoring: { enabled: true, paths: [monitoredPath] },
  blocking: { enabled: false, percentage: 0, scope: 'all' },
};
const collections = [
  { name: 'scripts', kind: 'script', resource: script },
  { name: 'headers', kind: 'header', resource: header },
  { name: 'connections', kind: 'connectSrc', resource: connection },
] as const;
type Collection = (typeof collections)[number]['name'];
type Request = {
  method: string;
  path: string;
  query: Record<string, unknown>;
};
type Result = { code: number | void; stdout: string; stderr: string };

let requests: Request[];
let configBody: unknown;
let configStatus: number;
let resourcesBody: unknown;
let resourcesStatus: number;
let linkedProject: typeof defaultProject;
let user: ReturnType<typeof useUser>;

function resourceRequests() {
  return requests.filter(request => request.path === `${base}/resources`);
}

function page(items: unknown[], next: string | null = null) {
  return { items, pagination: { next } };
}

async function run(
  collection: Collection,
  flags: string[] = [],
  action = 'list'
): Promise<Result> {
  const stdoutStart = client.stdout.getFullOutput().length;
  const stderrStart = client.stderr.getFullOutput().length;
  client.setArgv('page-integrity', collection, action, ...flags);
  const code = await pageIntegrity(client);
  return {
    code,
    stdout: client.stdout.getFullOutput().slice(stdoutStart),
    stderr: client.stderr.getFullOutput().slice(stderrStart),
  };
}

function successJSON(result: Result) {
  expect(result.code).toBe(0);
  expect(result.stderr).not.toMatch(/"status":\s*"(?:error|action_required)"/);
  expect(result.stdout).not.toContain('\u001b');
  expect(result.stdout.endsWith('\n')).toBe(true);
  return JSON.parse(result.stdout);
}

function errorJSON(result: Result, exitCode: 1 | 2) {
  expect(result.code).toBe(exitCode);
  expect(result.stdout).not.toContain('\u001b');
  expect(result.stderr).not.toMatch(/"status":\s*"(?:error|action_required)"/);
  const error = JSON.parse(result.stdout);
  expect(error).toMatchObject({
    status: expect.stringMatching(/^(error|action_required)$/),
    reason: expect.stringMatching(/^[a-z][a-z_]*$/),
    message: expect.any(String),
  });
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

describe('page-integrity list', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    requests = [];
    configBody = monitoringConfig;
    configStatus = 200;
    resourcesBody = page([]);
    resourcesStatus = 200;
    client.scenario.get('*', (req, _res, next) => {
      requests.push({
        method: req.method,
        path: req.path,
        query: { ...req.query },
      });
      next?.();
    });
    user = useUser();
    useTeams(target.teamId);
    linkedProject = {
      ...defaultProject,
      id: target.projectId,
      name: 'schedules-test',
      accountId: target.teamId,
    };
    useProject(linkedProject);
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (_req, res) => {
      res.status(configStatus).json(configBody);
    });
    client.scenario.get(`${base}/resources`, (req, res) => {
      const body =
        typeof resourcesBody === 'function'
          ? resourcesBody(req)
          : resourcesBody;
      res.status(resourcesStatus).json(body);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  for (const { name, kind, resource } of collections) {
    describe(name, () => {
      it.each([
        'list',
        'ls',
      ])('supports %s with raw resource JSON', async action => {
        resourcesBody = page([resource]);
        const json = successJSON(await run(name, ['--json'], action));
        expect(json).toEqual({
          [name]: [resource],
          configuration,
          pagination: { next: null },
        });
        expect(
          requests.filter(request => request.path === `${base}/config`)
        ).toEqual([{ method: 'GET', path: `${base}/config`, query: target }]);
        expect(resourceRequests()).toEqual([
          {
            method: 'GET',
            path: `${base}/resources`,
            query: {
              ...target,
              kind,
              limit: '20',
              ...(name !== 'headers'
                ? { status: 'pending,approved,rejected' }
                : {}),
            },
          },
        ]);
        expect(requests.every(request => request.method === 'GET')).toBe(true);
      });

      it('writes a human table to stdout and linked project context to stderr', async () => {
        resourcesBody = page([resource]);
        const result = await run(name);
        expect(result.code).toBe(0);
        expect(result.stdout).toContain(resource.id);
        expect(result.stdout).not.toContain('[object Object]');
        expect(result.stdout).not.toMatch(
          /Fetching|Next page|No (?:scripts|headers|connections) in/i
        );
        expect(result.stderr).toContain('schedules-test');
        expect(result.stderr).not.toContain(resource.id);
        if (name === 'headers') {
          expect(result.stdout).toMatch(/header/i);
          expect(result.stdout).toContain('Needs review');
          expect(result.stdout).not.toMatch(/\sPending(?:\s|$)/i);
          expect(result.stdout).toMatch(/approved/i);
          expect(result.stdout).toMatch(/rejected/i);
        } else {
          expect(result.stdout).toMatch(/status/i);
          expect(result.stdout).toContain(
            resource.status === 'pending' ? 'Needs review' : 'Approved'
          );
          expect(result.stdout).not.toMatch(/pending/i);
        }
      });

      it.each([
        true,
        false,
      ])('reports a human empty state on stderr, not as table data (TTY: %s)', async isTTY => {
        client.stdout.isTTY = isTTY;
        const result = await run(name);
        expect(result.code).toBe(0);
        expect(result.stderr).toMatch(
          new RegExp(`No ${name} in \\S*schedules-test\\.`)
        );
        if (name === 'headers') {
          expect(result.stderr).not.toContain('--all');
        } else {
          expect(result.stderr).toContain(`Auto-approved ${name} are hidden.`);
          expect(result.stderr).toMatch(
            new RegExp(
              `Include them:\\n +\\S+ page-integrity ${name} list --all`
            )
          );
        }
        // A pipe gets only the header row.
        expect(result.stdout).toMatch(isTTY ? /^$/ : /^[^\n]*\tLast Seen\n$/);
      });

      if (name !== 'headers') {
        it('does not suggest --all when it is already set', async () => {
          const result = await run(name, ['--all']);
          expect(result.code).toBe(0);
          expect(result.stderr).toMatch(new RegExp(`No ${name} in`));
          expect(result.stderr).not.toMatch(/hidden|Include them/);
        });
      }

      it('returns an empty JSON list successfully', async () => {
        expect(successJSON(await run(name, ['--json']))).toEqual({
          [name]: [],
          configuration,
          pagination: { next: null },
        });
      });

      it.each([
        {
          state: 'disabled',
          body: { ...monitoringConfig, enabled: false, updatedAt: 1000 },
          expected: {
            monitoring: { enabled: false, paths: [] },
            blocking: { enabled: false, percentage: 0, scope: 'all' },
          },
        },
        {
          state: 'blocking',
          body: {
            ...monitoringConfig,
            mode: 'enforce',
            enforcePercentage: 100,
          },
          expected: {
            monitoring: { enabled: true, paths: [monitoredPath] },
            blocking: { enabled: true, percentage: 100, scope: 'all' },
          },
        },
      ])('returns saved inventory when configuration is $state', async ({
        body,
        expected,
      }) => {
        configBody = body;
        resourcesBody = page([resource]);
        const result = await run(name, ['--json']);
        expect(successJSON(result)).toEqual({
          [name]: [resource],
          configuration: expected,
          pagination: { next: null },
        });
        expect(result.stderr).not.toMatch(/Monitoring|Blocking/);
        expect(resourceRequests()).toHaveLength(1);
      });

      it.each(
        [
          {
            body: monitoringConfig,
            monitoring: '1 path',
            blocking: 'Disabled',
          },
          {
            body: {
              ...monitoringConfig,
              mode: 'enforce',
              enforcePercentage: 100,
            },
            monitoring: '1 path',
            blocking: 'Enabled',
          },
          {
            body: { ...monitoringConfig, enabled: false },
            monitoring: 'Disabled',
            blocking: 'Disabled',
          },
        ].flatMap(state => [false, true].map(isTTY => ({ ...state, isTTY })))
      )('shows monitoring as $monitoring and blocking as $blocking alongside saved inventory (TTY: $isTTY)', async ({
        body,
        monitoring,
        blocking,
        isTTY,
      }) => {
        client.stdout.isTTY = isTTY;
        configBody = body;
        resourcesBody = page([resource], 'second-page');
        const result = await run(name, ['--limit', '1']);
        expect(result.code).toBe(0);
        expect(result.stderr).toMatch(
          new RegExp(`Monitoring\\s+${monitoring}`)
        );
        expect(result.stderr).toMatch(new RegExp(`Blocking\\s+${blocking}`));
        expect(result.stderr.indexOf('Project')).toBeLessThan(
          result.stderr.indexOf('Monitoring')
        );
        expect(result.stderr.indexOf('Monitoring')).toBeLessThan(
          result.stderr.indexOf('Blocking')
        );
        expect(result.stderr.indexOf('Blocking')).toBeLessThan(
          result.stderr.indexOf('Next page:')
        );
        expect(result.stderr).not.toMatch(
          /No (?:scripts|headers|connections) in|monitoring is disabled/
        );
        expect(result.stdout).toContain(resource.id);
        expect(result.stdout).not.toContain('Monitoring');
        expect(resourceRequests()).toHaveLength(1);
      });

      it('does not treat unavailable configuration as an empty collection', async () => {
        configStatus = 404;
        configBody = {
          error: {
            code: 'not_found',
            message: 'Page Integrity is not available for this team.',
          },
        };
        expect(errorJSON(await run(name, ['--json']), 1)).toMatchObject({
          reason: 'page_integrity_not_available',
          message: "Page Integrity isn't available for this project.",
          data: {
            apiMessage: 'Page Integrity is not available for this team.',
          },
        });
        expect(resourceRequests()).toHaveLength(0);
      });

      it('sends the API cursor wrapped in --next back to the API', async () => {
        resourcesBody = page([resource], 'second-page');
        const first = successJSON(await run(name, ['--json', '--limit', '1']));
        expect(first.pagination.next).toEqual(expect.any(String));
        expect(first.pagination.next).not.toBe('second-page');

        resourcesBody = page([]);
        const last = successJSON(
          await run(name, [
            '--json',
            '--limit',
            '1',
            '--next',
            first.pagination.next,
          ])
        );
        expect(last).toEqual({
          [name]: [],
          configuration,
          pagination: { next: null },
        });
        expect(resourceRequests()).toHaveLength(2);
        expect(resourceRequests()[1].query).toEqual({
          ...resourceRequests()[0].query,
          cursor: 'second-page',
        });
      });
    });
  }

  it.each([
    'scripts',
    'connections',
  ] as const)('lists %s with unfamiliar statuses and sources', async name => {
    const resource = name === 'scripts' ? script : connection;
    const inventory = [
      resource,
      {
        ...resource,
        id: 'https://example.com/future-resource',
        status: 'future-status',
        source: 'future-source',
      },
    ];
    resourcesBody = page(inventory);
    expect(successJSON(await run(name, ['--json']))[name]).toEqual(inventory);
  });

  it('reports the empty state when header groups have no hashes', async () => {
    resourcesBody = page([
      { ...header, approved: [], rejected: [], pending: [] },
    ]);
    const result = await run('headers');
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/No headers in/);
    expect(result.stdout).toBe('');
  });

  it('includes all three review statuses in the default script filter', async () => {
    const scripts: PageIntegrityScriptResource[] = [
      script,
      { ...script, id: 'https://example.com/approved.js', status: 'approved' },
      { ...script, id: 'https://example.com/rejected.js', status: 'rejected' },
    ];
    resourcesBody = page(scripts);
    expect(successJSON(await run('scripts', ['--json'])).scripts).toEqual(
      scripts
    );
    expect(resourceRequests()[0].query.status).toBe(
      'pending,approved,rejected'
    );
  });

  it.each([
    { name: 'scripts', kind: 'script', resource: script },
    { name: 'connections', kind: 'connectSrc', resource: connection },
  ] as const)('uses --all only to include auto-approved $name', async ({
    name,
    kind,
    resource,
  }) => {
    const autoApproved = {
      ...resource,
      id: 'https://example.com/auto-approved',
      status: 'approved',
      source: 'auto-imported',
      modifiedBy: 'system:first-party-auto-approve',
    };
    resourcesBody = page([autoApproved], 'more-auto-approved');
    const first = successJSON(
      await run(name, ['--all', '--json', '--limit', '1'])
    );
    expect(first[name]).toEqual([autoApproved]);
    expect(resourceRequests()).toHaveLength(1);
    expect(resourceRequests()[0].query).toEqual({
      ...target,
      kind,
      limit: '1',
    });

    resourcesBody = page([]);
    successJSON(
      await run(name, [
        '--all',
        '--json',
        '--limit',
        '1',
        '--next',
        first.pagination.next,
      ])
    );
    expect(resourceRequests()).toHaveLength(2);
    expect(resourceRequests()[1].query).toEqual({
      ...target,
      kind,
      limit: '1',
      cursor: 'more-auto-approved',
    });
  });

  describe('--status', () => {
    it('splits comma-separated statuses and drops duplicates', async () => {
      successJSON(
        await run('scripts', [
          '--status',
          'pending',
          '--status',
          'auto-approved',
          '--status',
          'pending, rejected',
          '--json',
        ])
      );
      expect(resourceRequests()[0].query.status).toBe(
        'pending,auto-approved,rejected'
      );
    });

    it('filters headers, which have no default filter', async () => {
      successJSON(await run('headers', ['--status', 'rejected', '--json']));
      expect(resourceRequests()[0].query.status).toBe('rejected');
    });

    // Removing --status would still hide auto-approved connections.
    it('points a filter that matched nothing at --all', async () => {
      const result = await run('connections', [
        '--status',
        'pending',
        '--status',
        'rejected',
      ]);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        'No connections match this filter. Use --all instead of --status to see all connections.'
      );
      expect(result.stderr).not.toMatch(/hidden|Include them/);
    });

    it('tells headers to remove --status, since they have no default filter', async () => {
      const result = await run('headers', ['--status', 'rejected']);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        'No headers match this filter. Remove --status to see all headers.'
      );
    });

    it.each([
      { name: 'scripts', value: 'review' },
      { name: 'headers', value: 'auto-approved' },
      { name: 'connections', value: '' },
      { name: 'connections', value: ',' },
    ] as const)('rejects "$value" for $name before any remote request', async ({
      name,
      value,
    }) => {
      const error = errorJSON(
        await run(name, ['--status', value, '--json']),
        2
      );
      expect(error.reason).toBe('invalid_arguments');
      expect(error.message).toContain(`Invalid --status "${value}"`);
      expect(requests).toEqual([]);
    });

    it('rejects --status with --all before any remote request', async () => {
      const error = errorJSON(
        await run('scripts', ['--status', 'pending', '--all', '--json']),
        2
      );
      expect(error.message).toBe("Can't use --status with --all.");
      expect(requests).toEqual([]);
    });

    it('keeps --status in the next-page command', async () => {
      resourcesBody = page([script], 'second-page');
      const result = await run('scripts', [
        '--status',
        'pending',
        '--limit',
        '1',
      ]);
      expect(result.code).toBe(0);
      expect(result.stderr).toMatch(/--status[ =]pending/);
      expect(result.stderr).toMatch(/--next=\S+/);
    });
  });

  describe('--next', () => {
    async function firstPage(collection: Collection, flags: string[]) {
      resourcesBody = page([script], 'second-page');
      const first = successJSON(
        await run(collection, [...flags, '--json', '--limit', '1'])
      );
      resourcesBody = page([]);
      requests = [];
      return first.pagination.next as string;
    }

    // The API's cursor is only a position, so the filter has to come from ours.
    it.each([
      { flags: ['--status', 'pending'], status: 'pending' },
      { flags: ['--all'], status: undefined },
      { flags: [], status: 'pending,approved,rejected' },
    ])('keeps the first page filter for $flags when it is left off', async ({
      flags,
      status,
    }) => {
      const next = await firstPage('scripts', flags);
      successJSON(await run('scripts', ['--json', '--next', next]));
      expect(resourceRequests()[0].query.status).toBe(status);
      expect(resourceRequests()[0].query.cursor).toBe('second-page');
    });

    it('accepts the same filter again', async () => {
      const next = await firstPage('scripts', ['--status', 'pending']);
      successJSON(
        await run('scripts', ['--status', 'pending', '--json', '--next', next])
      );
      expect(resourceRequests()[0].query.status).toBe('pending');
    });

    const everyScriptStatus = [
      '--status',
      'pending,approved,rejected,auto-approved',
    ];
    const everyHeaderStatus = ['--status', 'pending,approved,rejected'];
    it.each([
      { collection: 'scripts', first: everyScriptStatus, later: ['--all'] },
      { collection: 'scripts', first: ['--all'], later: everyScriptStatus },
      { collection: 'scripts', first: [], later: everyHeaderStatus },
      { collection: 'headers', first: [], later: everyHeaderStatus },
      { collection: 'headers', first: everyHeaderStatus, later: [] },
    ] as const)('accepts $later on $collection with a cursor from $first, since both select the same statuses', async ({
      collection,
      first,
      later,
    }) => {
      const next = await firstPage(collection, [...first]);
      successJSON(await run(collection, [...later, '--json', '--next', next]));
      expect(resourceRequests()[0].query.cursor).toBe('second-page');
    });

    it.each([
      { first: ['--status', 'pending'], later: ['--status', 'rejected'] },
      { first: ['--status', 'pending'], later: ['--all'] },
      { first: [], later: ['--all'] },
    ])('rejects $later with a cursor from $first', async ({ first, later }) => {
      const next = await firstPage('scripts', first);
      const error = errorJSON(
        await run('scripts', [...later, '--json', '--next', next]),
        2
      );
      expect(error.message).toContain("Can't change --status or --all");
      expect(requests).toEqual([]);
    });

    it.each([
      [['--all']],
      [[]],
      [['--status', 'pending']],
    ])('says there are no more when a later page of %j is empty', async flags => {
      const next = await firstPage('scripts', flags);
      const result = await run('scripts', ['--next', next]);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('No more scripts.');
      expect(result.stderr).not.toMatch(/hidden|Include them|--status|--all/);
    });

    it('does not suggest --all when --status already names every status', async () => {
      resourcesBody = page([]);
      const result = await run('scripts', [
        '--status',
        'pending,approved,rejected,auto-approved',
      ]);
      expect(result.stderr).toMatch(/No scripts in \S*schedules-test\.\n/);
      expect(result.stderr).not.toMatch(/hidden|--all/);
    });

    it('treats an empty --next as the first page', async () => {
      resourcesBody = page([script]);
      const json = successJSON(await run('scripts', ['--json', '--next', '']));
      expect(json.scripts).toEqual([script]);
      expect(resourceRequests()[0].query.cursor).toBeUndefined();
    });

    it('rejects a cursor from another project', async () => {
      const next = await firstPage('scripts', []);
      useProject({
        ...defaultProject,
        id: 'prj_explicit',
        name: 'explicit-project',
        accountId: target.teamId,
      });
      client.config.currentTeam = target.teamId;
      const error = errorJSON(
        await run('scripts', [
          '--json',
          '--project',
          'explicit-project',
          '--next',
          next,
        ]),
        2
      );
      expect(error.message).toContain(
        '--next is a cursor from a different project.'
      );
      expect(resourceRequests()).toEqual([]);
    });

    it('rejects a cursor that does not name its project', async () => {
      const next = Buffer.from(
        JSON.stringify({
          kind: 'script',
          cursor: 'second-page',
          statuses: null,
        })
      ).toString('base64url');
      const error = errorJSON(
        await run('scripts', ['--json', '--next', next]),
        2
      );
      expect(error.message).toContain('--next must be a cursor from');
      expect(requests).toEqual([]);
    });

    it('rejects a cursor from another list or not from the CLI', async () => {
      const next = await firstPage('scripts', []);
      for (const [collection, cursor] of [
        ['connections', next],
        ['scripts', 'second-page'],
      ] as const) {
        const error = errorJSON(
          await run(collection, ['--json', '--next', cursor]),
          2
        );
        expect(error.message).toContain(
          `--next must be a cursor from a previous vercel page-integrity ${collection} list.`
        );
      }
      expect(requests).toEqual([]);
    });
  });

  it('prints a next-page command that keeps the other flags', async () => {
    resourcesBody = page([script], 'second-page');
    const result = await run('scripts', ['--all', '--limit', '1']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('page-integrity scripts list');
    expect(result.stderr).toContain('--all');
    expect(result.stderr).toContain('--limit 1');
    expect(result.stderr).toMatch(/--next=\S+/);
    expect(result.stdout).not.toContain('--next');
  });

  it('uses --project instead of silently falling back to the linked project', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_explicit',
      name: 'explicit-project',
      accountId: target.teamId,
    });
    client.config.currentTeam = target.teamId;
    resourcesBody = page([script]);
    successJSON(
      await run('scripts', ['--json', '--project', 'explicit-project'])
    );
    expect(resourceRequests()[0].query).toMatchObject({
      teamId: target.teamId,
      projectId: 'prj_explicit',
    });
    expect(
      requests.find(request => request.path === `${base}/config`)?.query
    ).toEqual({
      teamId: target.teamId,
      projectId: 'prj_explicit',
    });
  });

  it('lists a personal project when --scope names the personal account', async () => {
    writeJSONSync(join(client.cwd, '.vercel/project.json'), {
      orgId: user.id,
      projectId: target.projectId,
    });
    linkedProject.accountId = user.id;
    client.config.currentTeam = undefined;
    resourcesBody = page([script]);
    const json = successJSON(
      await run('scripts', ['--json', '--scope', user.username])
    );
    expect(json.scripts).toEqual([script]);
    expect(resourceRequests()[0].query).toMatchObject({
      teamId: user.id,
      projectId: target.projectId,
    });
  });

  it('rejects a linked team project when --scope names the personal account', async () => {
    client.config.currentTeam = undefined;
    const error = errorJSON(
      await run('scripts', ['--json', '--scope', user.username]),
      2
    );
    expect(error.message).toContain('belongs to a different team');
    expect(resourceRequests()).toEqual([]);
  });

  it.each([
    { mode: 'redirected stdout' },
    { mode: 'piped stdin' },
    { mode: 'non-interactive' },
    { mode: 'CI' },
    { mode: 'agent' },
  ])('keeps human results on stdout in $mode without implicitly selecting JSON', async ({
    mode,
  }) => {
    if (mode === 'redirected stdout') client.stdout.isTTY = false;
    if (mode === 'piped stdin') client.stdin.isTTY = false;
    if (mode === 'non-interactive') client.nonInteractive = true;
    if (mode === 'CI') vi.stubEnv('CI', '1');
    if (mode === 'agent') {
      client.isAgent = true;
      client.nonInteractive = true;
    }
    resourcesBody = page([script]);
    const result = await run('scripts');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(script.id);
    expect(result.stdout).toMatch(/status/i);
    expect(result.stdout.trim()).not.toMatch(/^\{/);
    expect(result.stderr).toContain('schedules-test');

    resourcesStatus = 403;
    resourcesBody = { error: { code: 'forbidden', message: 'Denied' } };
    const failure = await run('scripts');
    expect(failure.code).toBe(1);
    expect(failure.stdout).toBe('');
    expect(failure.stderr.length).toBeGreaterThan(0);
    expect(failure.stderr.trim()).not.toMatch(/^\{/);
  });

  describe('local validation', () => {
    const invalidFlags = [
      ['unexpected'],
      ['--unknown'],
      ['--lim', '5'],
      ['--limit'],
      ['--limit', '0'],
      ['--limit', '-1'],
      ['--limit', '1.5'],
      ['--limit', 'NaN'],
      ['--limit', 'Infinity'],
      ['--limit='],
      ['--next'],
      ['--project'],
    ];
    for (const { name } of collections) {
      it.each(invalidFlags.map(flags => ({ flags })))(
        'rejects $flags before any remote request for ' + name,
        async ({ flags }) => {
          errorJSON(await run(name, ['--json', ...flags]), 2);
          expect(requests).toEqual([]);
        }
      );
    }

    it('rejects --all on headers before any remote request', async () => {
      errorJSON(await run('headers', ['--all', '--json']), 2);
      expect(requests).toEqual([]);
    });

    it('reports a human usage error on stderr with exit code 2', async () => {
      const result = await run('scripts', ['--unknown']);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('--unknown');
      expect(requests).toEqual([]);
    });

    it.each([
      false,
      true,
    ])('reports an unknown command and points to help (JSON: %s)', async json => {
      client.setArgv('page-integrity', 'unknown', ...(json ? ['--json'] : []));
      expect(await pageIntegrity(client)).toBe(2);
      const message = json
        ? JSON.parse(client.stdout.getFullOutput()).message
        : client.stderr.getFullOutput();
      expect(message).toContain('Unknown Page Integrity command.');
      expect(message).not.toContain('collection');
      if (!json) expect(message).toContain('vercel page-integrity --help');
      expect(requests).toEqual([]);
    });

    it('points an unknown command to help', async () => {
      client.setArgv('page-integrity', 'unknown', '--json');
      expect(await pageIntegrity(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput()).next).toEqual([
        { command: 'vercel page-integrity --help' },
      ]);
    });

    it('does not guess an unknown action', async () => {
      const error = errorJSON(await run('scripts', ['--json'], 'lis'), 2);
      expect(error.next).toEqual([
        { command: 'vercel page-integrity scripts --help' },
      ]);
      expect(requests).toEqual([]);
    });

    it('does not report unexpected errors as usage errors', async () => {
      const unexpected = new Error('telemetry failed');
      vi.spyOn(
        PageIntegrityTelemetryClient.prototype,
        'trackCliFlagJson'
      ).mockImplementation(() => {
        throw unexpected;
      });
      await expect(run('scripts', ['--json'])).rejects.toBe(unexpected);
    });
  });

  describe('help metadata', () => {
    it.each(collections)('documents $name list without invoking the handler', ({
      name,
    }) => {
      const command: Command = pageIntegrityCommand;
      const group = command.subcommands?.find(
        subcommand => subcommand.name === name
      );
      expect(group).toBeDefined();
      const list = group?.subcommands?.find(
        subcommand => subcommand.name === 'list'
      );
      expect(list).toBeDefined();
      expect(list!.aliases).toContain('ls');
      const rendered = help(list!, {
        columns: 120,
        parent: group,
        stream: { isTTY: false },
      });
      expect(rendered).not.toContain('not_configured');
      for (const option of ['--project', '--json', '--limit', '--next']) {
        expect(rendered).toContain(option);
      }
      if (name === 'headers') {
        expect(rendered).not.toContain('--all');
      } else {
        expect(rendered).toContain('--all');
      }
      expect(requests).toEqual([]);
    });
  });

  it('keeps project progress on stderr and JSON results on stdout', async () => {
    const result = await run('scripts', ['--json']);
    expect(successJSON(result).scripts).toEqual([]);
    expect(result.stderr).toContain('Retrieving project');
    expect(result.stdout).not.toContain('Retrieving project');
  });

  it.each(
    collections
  )('reports an empty $name inventory while monitoring is disabled', async ({
    name,
  }) => {
    configBody = { ...monitoringConfig, enabled: false };
    const result = await run(name);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/Monitoring\s+Disabled/);
    expect(result.stderr).toContain(`No ${name} in`);
    expect(result.stderr).not.toContain('Configure monitoring');
    expect(result.stderr).not.toContain('Firewall settings');
    expect(result.stdout).not.toMatch(
      /Monitoring|No (?:scripts|headers|connections) in/
    );
    expect(resourceRequests()).toHaveLength(1);
  });

  describe('operational errors', () => {
    it.each([
      false,
      true,
    ])('keeps API error details out of the headline with JSON=%s', async json => {
      const message = 'The inventory cursor has expired. Start a new listing.';
      resourcesStatus = 400;
      resourcesBody = { error: { code: 'invalid_cursor', message } };
      const result = await run('scripts', json ? ['--json'] : []);
      if (json) {
        expect(errorJSON(result, 1)).toMatchObject({
          message: "Couldn't list Page Integrity scripts.",
          data: { apiMessage: message },
        });
      } else {
        expect(result.code).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(
          new RegExp(`Couldn't list Page Integrity scripts\\.\\n +${message}`)
        );
      }
      expect(result.stderr).not.toContain('Check project access and retry');
    });

    const networkError = new Error('connect ECONNREFUSED api.vercel.com:443');
    it.each([
      {
        name: 'an invalid token from project resolution',
        error: new InvalidToken('env'),
        json: true,
        fail: (error: Error) =>
          vi
            .spyOn(projectContext, 'resolveProjectContext')
            .mockRejectedValue(error),
      },
      {
        name: 'a wrapped project permission failure',
        error: Object.assign(
          new Error('Access to project settings was denied.'),
          { code: 'PROJECT_UNAUTHORIZED' }
        ),
        json: true,
        fail: (error: Error) =>
          vi
            .spyOn(projectContext, 'resolveProjectContext')
            .mockRejectedValue(error),
      },
      {
        name: 'a network error from the config request',
        error: networkError,
        json: true,
        fail: (error: Error) =>
          vi
            .spyOn(pageIntegrityApi, 'getPageIntegrityConfig')
            .mockRejectedValue(error),
      },
      {
        name: 'a network error from the resources request',
        error: networkError,
        json: true,
        fail: (error: Error) =>
          vi
            .spyOn(pageIntegrityApi, 'listPageIntegrityResources')
            .mockRejectedValue(error),
      },
      {
        name: 'a bug while rendering the table',
        error: new TypeError('resource.pending is not iterable'),
        json: false,
        fail: (error: Error) =>
          vi
            .spyOn(pageIntegrityFormat, 'formatPageIntegrityTable')
            .mockImplementation(() => {
              throw error;
            }),
      },
    ])('leaves $name to the CLI error handler', async ({
      error,
      json,
      fail,
    }) => {
      fail(error);
      await expect(run('scripts', json ? ['--json'] : [])).rejects.toBe(error);
    });

    it('leaves project resolution errors to the resolver', async () => {
      vi.spyOn(projectContext, 'resolveProjectContext').mockResolvedValue({
        status: 'error',
        exitCode: 1,
      });
      const result = await run('scripts', ['--json']);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toContain('vercel link');
      expect(requests).toEqual([]);
    });

    it('preserves rate-limit recovery details', async () => {
      vi.spyOn(pageIntegrityApi, 'getPageIntegrityConfig').mockRejectedValue(
        Object.assign(new Error('Inventory request limit reached.'), {
          status: 429,
          serverMessage: 'Inventory request limit reached.',
          retryAfterMs: 2000,
        })
      );
      expect(errorJSON(await run('scripts', ['--json']), 1)).toMatchObject({
        reason: 'rate_limited',
        message: "Couldn't list Page Integrity scripts.",
        data: { apiMessage: 'Inventory request limit reached.' },
        retryAfterMs: 2000,
        retryable: true,
        hint: expect.stringContaining('2 seconds'),
      });
    });

    it('sanitizes remote error details before human rendering', async () => {
      resourcesStatus = 400;
      resourcesBody = {
        error: {
          code: 'invalid_cursor',
          message: '\u001b[31mCursor expired\u001b[0m\nStart again\u202e',
        },
      };
      const result = await run('scripts');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Cursor expired\\nStart again');
      expect(result.stderr).not.toMatch(/[\u001b\u202e]/);
    });

    for (const endpoint of ['config', 'resources'] as const) {
      it.each(
        endpoint === 'config' ? [401, 403, 500] : [401, 403, 404, 500]
      )(`reports ${endpoint} HTTP %s as an error, not an empty result`, async status => {
        const body = {
          error: { code: 'test_error', message: 'Remote service detail' },
        };
        if (endpoint === 'config') {
          configStatus = status;
          configBody = body;
        } else {
          resourcesStatus = status;
          resourcesBody = body;
        }
        errorJSON(await run('scripts', ['--json']), 1);
        if (endpoint === 'config') {
          expect(resourceRequests()).toHaveLength(0);
        }
      });
    }

    it('reports a human operational error on stderr without a success table', async () => {
      resourcesStatus = 403;
      resourcesBody = { error: { code: 'forbidden', message: 'Denied' } };
      const result = await run('scripts');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(result.stderr).not.toMatch(/No scripts|Next page:/);
    });
  });
});
