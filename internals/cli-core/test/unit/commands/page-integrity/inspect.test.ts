import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { pageIntegrityCommand } from '../../../../src/commands/page-integrity/command';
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
// 2026-11-03 08:40 PST
const now = Date.UTC(2026, 10, 3, 16, 40);
const hour = 60 * 60 * 1000;

const script: PageIntegrityScriptResource = {
  id: 'https://js.stripe.com/v3/',
  kind: 'script',
  status: 'pending',
  justification: null,
  modifiedBy: null,
  modifiedAt: null,
  firstSeen: now - 30 * 24 * hour,
  lastSeen: now - 2 * hour,
  lastChecked: now - hour,
  source: 'csp-report',
  contentHash:
    'sha256:2bed2032ed3d8300b7714ff77101e6c43637597977337c699191dd844c86a72d',
  approvalRuleKey: null,
  approvalScope: null,
  decisionHistory: [
    {
      status: 'approved',
      userId: 'user_jane',
      justification: 'Stripe Elements on checkout',
      hash: 'sha256:previous',
      timestamp: now - 48 * hour,
    },
    {
      status: 'rejected',
      userId: 'user_gone',
      justification: '',
      hash: 'sha256:older',
      timestamp: now - 72 * hour,
    },
  ],
  staticSignals: {
    inputCapture: ['card number', 'expiry', 'CVC'],
    networkApis: ['fetch'],
    destinationHosts: ['api.stripe.com'],
    hasDynamicDestinations: true,
    targetingKeywords: [],
  },
  seenInProduction: true,
  seenInPreview: false,
  seenOnPages: ['/a', '/b', '/c', '/d', '/e', '/f', '/g'],
};
const connection: PageIntegrityConnectSrcResource = {
  id: 'https://api.example.com/v1/events',
  kind: 'connectSrc',
  status: 'approved',
  justification: null,
  modifiedBy: 'user_jane',
  modifiedAt: now - 48 * hour,
  firstSeen: now - 30 * 24 * hour,
  lastSeen: now - 2 * hour,
  source: 'crawler',
  approvalScope: 'preview',
  seenInProduction: true,
  seenInPreview: true,
  decisionHistory: [],
  normalization: {
    normalized: true,
    appliedDomain: 'example.com',
    ruleSource: 'default',
    justification: null,
  },
};
const header: PageIntegrityHeaderResource = {
  id: 'content-security-policy',
  kind: 'header',
  headerName: 'content-security-policy',
  pending: [
    {
      hash: 'sha256:9c6bbc2ef5d2aaaa',
      value: "default-src 'self' https://js.stripe.com",
      firstSeen: now - 24 * hour,
      lastSeen: now - hour,
      observationCount: 1284,
      sampleDeploymentId: 'dpl_123',
      samplePath: '/checkout',
    },
  ],
  approved: [
    {
      hash: 'sha256:approved',
      value: "default-src 'self'",
      modifiedBy: 'user_jane',
      modifiedAt: now - 48 * hour,
      decisionHistory: [
        {
          status: 'approved',
          userId: 'user_jane',
          justification: 'Baseline policy',
          hash: 'sha256:approved',
          timestamp: now - 48 * hour,
        },
      ],
    },
  ],
  rejected: [
    {
      hash: 'sha256:absent',
      value: null,
      modifiedBy: 'user_gone',
      modifiedAt: now - 72 * hour,
    },
  ],
};

type Result = { code: number | void; stdout: string; stderr: string };
let resourceQueries: Record<string, unknown>[];
let resourcePages: unknown[][];
let membersStatus: number;
let resourcesStatus: number;

async function run(...args: string[]): Promise<Result> {
  const stdoutStart = client.stdout.getFullOutput().length;
  const stderrStart = client.stderr.getFullOutput().length;
  client.setArgv('page-integrity', ...args);
  const code = await pageIntegrity(client);
  return {
    code,
    stdout: stripVTControlCharacters(
      client.stdout.getFullOutput().slice(stdoutStart)
    ),
    stderr: stripVTControlCharacters(
      client.stderr.getFullOutput().slice(stderrStart)
    ),
  };
}

describe('page-integrity inspect', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.useFakeTimers({ now, toFake: ['Date'] });
    resourceQueries = [];
    resourcePages = [[script, connection, header]];
    membersStatus = 200;
    resourcesStatus = 200;
    client.stdout.isTTY = true;
    useUser();
    useTeams(target.teamId);
    useProject({
      ...defaultProject,
      id: target.projectId,
      name: 'schedules-test',
      accountId: target.teamId,
    });
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (_req, res) => {
      res.json({
        enabled: true,
        mode: 'report-only',
        enforcementScope: 'all',
        enforcePercentage: 0,
        enabledForPaths: [{ match: 'equals', value: '/checkout' }],
      });
    });
    client.scenario.get(`${base}/resources`, (req, res) => {
      resourceQueries.push({ ...req.query });
      const items = resourcePages[resourceQueries.length - 1] ?? [];
      const next =
        resourceQueries.length < resourcePages.length ? 'cursor_next' : null;
      res.status(resourcesStatus).json({ items, pagination: { next } });
    });
    client.scenario.get(`/v2/teams/${target.teamId}/members`, (_req, res) => {
      res.status(membersStatus).json({
        members: [{ uid: 'user_jane', username: 'jane' }],
      });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shows a script with its signals and review history', async () => {
    const result = await run('scripts', 'inspect', script.id);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Project         ');
    expect(result.stdout).toBe(`
  Script          https://js.stripe.com/v3/
  Status          Needs review
  Observed In     Production
  Seen On         /a, /b, /c, /d, /e and 2 more
                  vercel page-integrity scripts inspect https://js.stripe.com/v3/ --json
  First Seen      2026-10-04 09:40 PDT (30d ago)
  Last Seen       2026-11-03 06:40 PST (2h ago)
  Content Hash    sha256:2bed2032ed3d8300b7714ff77101e6c43637597977337c699191dd844c86a72d
  Source          CSP report

  Signals
  Input Capture   card number, expiry, CVC
  Network APIs    fetch
  Destinations    api.stripe.com, plus dynamic destinations

  Review History
  2026-11-01 08:40 PST  jane approved this script
                        "Stripe Elements on checkout"
  2026-10-31 09:40 PDT  a former team member (user_gone) rejected this script
`);
    expect(resourceQueries).toEqual([
      { ...target, kind: 'script', limit: '200', q: script.id },
    ]);
  });

  it('shows a connection with its scope, normalization, and last reviewer', async () => {
    const result = await run('connections', 'inspect', connection.id);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`
  Connection      https://api.example.com/v1/events
  Status          Approved (non-production only)
  Observed In     Both
  First Seen      2026-10-04 09:40 PDT (30d ago)
  Last Seen       2026-11-03 06:40 PST (2h ago)
  Normalized      Yes, by the default example.com pattern
  Source          Crawler

  Review History
  2026-11-01 08:40 PST  jane approved this connection
`);
  });

  it('shows each header value with how it was reviewed', async () => {
    const result = await run('headers', 'inspect', 'Content-Security-Policy');
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`
  Header          content-security-policy
  Values          3 (1 needs review)

  Value           default-src 'self' https://js.stripe.com
  Status          Needs review
  Hash            sha256:9c6bbc2ef5d2aaaa
  Seen            1,284 times, last on /checkout
  First Seen      2026-11-02 08:40 PST (1d ago)
  Last Seen       2026-11-03 07:40 PST (1h ago)
  Deployment ID   dpl_123

  Value           default-src 'self'
  Status          Approved
  Hash            sha256:approved
  Approved By     jane on 2026-11-01 08:40 PST
  Justification   "Baseline policy"

  Value           (absent)
  Status          Rejected
  Hash            sha256:absent
  Rejected By     a former team member (user_gone) on 2026-10-31 09:40 PDT
`);
  });

  it('uses ISO timestamps when stdout is not a terminal', async () => {
    client.stdout.isTTY = false;
    const result = await run('scripts', 'inspect', script.id);
    expect(result.stdout).toContain(
      `Last Seen       ${new Date(script.lastSeen).toISOString()}\n`
    );
    expect(result.stdout).toContain(
      `  ${new Date(now - 48 * hour).toISOString()}  jane approved this script`
    );
  });

  it('shows progress while it looks up the resource, except with --json', async () => {
    const human = await run('scripts', 'inspect', script.id);
    expect(human.stderr).toContain(`Finding script ${script.id}…`);
    const json = await run('scripts', 'inspect', script.id, '--json');
    expect(json.stderr).not.toContain('Finding script');
  });

  it('ignores spaces around the identifier', async () => {
    const result = await run('scripts', 'inspect', ` ${script.id} `, '--json');
    expect(result.code).toBe(0);
    expect(resourceQueries[0]).toMatchObject({ q: script.id });
  });

  it('labels reviewers as unknown when the member lookup fails', async () => {
    membersStatus = 500;
    const result = await run('scripts', 'inspect', script.id);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('an unknown user (user_jane) approved');
  });

  it('names who approved a header value, not who last rejected it', async () => {
    const [approved] = header.approved;
    resourcePages = [
      [
        {
          ...header,
          approved: [
            {
              ...approved,
              decisionHistory: [
                ...approved.decisionHistory!,
                {
                  status: 'rejected',
                  userId: 'user_gone',
                  justification: 'Too broad',
                  hash: approved.hash,
                  timestamp: now - 24 * hour,
                },
                {
                  status: 'approved',
                  userId: 'user_gone',
                  justification: 'Other value',
                  hash: 'sha256:other',
                  timestamp: now - hour,
                },
              ],
            },
          ],
        },
      ],
    ];
    const result = await run('headers', 'inspect', header.id);
    expect(result.stdout).toContain(
      'Approved By     jane on 2026-11-01 08:40 PST\n  Justification   "Baseline policy"'
    );
  });

  it.each([
    ['scripts', 'script', script],
    ['connections', 'connection', connection],
    ['headers', 'header', header],
  ] as const)('prints the raw %s as JSON', async (collection, noun, resource) => {
    const result = await run(collection, 'inspect', resource.id, '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ [noun]: resource });
  });

  it('reports a missing resource as not_found JSON', async () => {
    resourcePages = [[]];
    const result = await run('scripts', 'inspect', script.id, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'not_found',
      message: expect.stringMatching(
        /^Couldn.t find script https:\/\/js\.stripe\.com\/v3\/ in .+\/schedules-test\.$/
      ),
      next: [
        { command: 'vercel page-integrity scripts list', when: 'List scripts' },
      ],
    });
  });

  it('reports an API error from the lookup', async () => {
    resourcesStatus = 403;
    const result = await run('scripts', 'inspect', script.id, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'permission_denied',
      message: `Couldn't inspect Page Integrity script ${script.id}.`,
    });
  });

  it('says when a script has no signals', async () => {
    resourcePages = [
      [
        {
          ...script,
          staticSignals: {
            inputCapture: [],
            networkApis: [],
            destinationHosts: [],
            hasDynamicDestinations: false,
            targetingKeywords: [],
          },
        },
      ],
    ];
    const result = await run('scripts', 'inspect', script.id);
    expect(result.stdout).toContain('  Signals\n  None detected.\n');
  });

  it('shows "just now" for a timestamp under a second old', async () => {
    resourcePages = [[{ ...script, lastSeen: now }]];
    const result = await run('scripts', 'inspect', script.id);
    expect(result.stdout).toContain(
      'Last Seen       2026-11-03 08:40 PST (just now)\n'
    );
  });

  it('points a flag inspect does not accept to inspect help', async () => {
    const result = await run(
      'scripts',
      'inspect',
      script.id,
      '--limit',
      '5',
      '--json'
    );
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      next: [{ command: 'vercel page-integrity scripts inspect --help' }],
    });
    expect(resourceQueries).toEqual([]);
  });

  it('points to list when the resource is not found', async () => {
    resourcePages = [[]];
    const result = await run('connections', 'inspect', 'https://nope.test');
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      /Couldn.t find connection https:\/\/nope\.test in .+\/schedules-test\./
    );
    expect(result.stderr).toContain(
      'List connections:\n    vercel page-integrity connections list'
    );
  });

  it('strips control characters from remote values', async () => {
    resourcePages = [
      [
        {
          ...script,
          decisionHistory: [
            { ...script.decisionHistory![0], justification: 'ok\u001b[2Jbad' },
          ],
        },
      ],
    ];
    const result = await run('scripts', 'inspect', script.id);
    expect(result.stdout).toContain('"okbad"');
  });

  it.each([
    [['scripts', 'inspect'], 'missing_arguments', 'A script URL is required.'],
    [
      ['scripts', 'inspect', '  '],
      'missing_arguments',
      'A script URL is required.',
    ],
    [
      ['headers', 'inspect', 'a', 'b'],
      'invalid_arguments',
      'Pass one header name.',
    ],
  ])('rejects %j with %s', async (args, reason, message) => {
    const result = await run(...args, '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason,
      message,
    });
    expect(resourceQueries).toEqual([]);
  });

  it.each([
    'scripts',
    'headers',
    'connections',
  ])('documents %s inspect', name => {
    const command: Command = pageIntegrityCommand;
    const group = command.subcommands?.find(
      subcommand => subcommand.name === name
    );
    const inspect = group?.subcommands?.find(
      subcommand => subcommand.name === 'inspect'
    );
    expect(inspect).toBeDefined();
    const rendered = help(inspect!, {
      columns: 120,
      parent: group,
      stream: { isTTY: false },
    });
    const argument = `<${name.slice(0, -1)}>`;
    expect(rendered).toContain(
      `vercel page-integrity ${name} inspect ${argument} [options]`
    );
    expect(rendered).toContain(
      `Show details about a specific ${name.slice(0, -1)} resource`
    );
    expect(rendered).toContain('-p, --project');
  });
});
