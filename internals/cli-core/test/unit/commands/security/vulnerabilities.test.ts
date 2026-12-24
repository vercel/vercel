import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import security from '../../../../src/commands/security';
import { clearDpopStateForTesting } from '../../../../src/util/dpop';
import { printCommandHelp } from '../../../../src/commands/print-command-help';
import type {
  SecurityVulnerabilitiesResponse,
  SecurityVulnerability,
} from '../../../../src/commands/security/types';

const FINDINGS_PATH = '/api/omniagent/v1/security-findings';
const REPOSITORY = { id: 'github:42', name: 'acme/app' };
const PROJECT_ID = '01K6A000000000000000000001';
const REPOSITORY_ID = '01K6A000000000000000000002';
const SCAN_ID = '01K6A000000000000000000009';

function useTeamScope() {
  useUser();
  useTeams('team_dummy');
  client.config.currentTeam = 'team_dummy';
}

function buildVulnerability(
  overrides: Partial<SecurityVulnerability> = {}
): SecurityVulnerability {
  return {
    findingId: PROJECT_ID,
    number: 1,
    vulnerabilityClass: 'idor',
    severity: 'high',
    title: 'Missing tenant authorization',
    description:
      'The records handler returns rows without checking tenant ownership.',
    summary: "Users can read another tenant's records.",
    fix: 'Check tenant ownership before returning records.',
    target: { kind: 'project', id: 'prj_web' },
    environment: 'preview',
    branchRef: 'feature',
    status: 'open',
    dismissalReason: null,
    dismissalDescription: null,
    assignee: null,
    firstSeenDeploymentId: 'dpl_first',
    firstSeenDeploymentUrl: 'web-git-feature.vercel.app',
    foundIn: {
      repository: 'acme/app',
      commitSha: 'abcdef1234567890',
      pullRequestNumber: 57,
    },
    resolvedIn: null,
    relatedFindings: [],
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

const repositoryVulnerability = buildVulnerability({
  findingId: REPOSITORY_ID,
  number: 3,
  title: 'Leaked signing key in CI script',
  target: { kind: 'repository', id: REPOSITORY.id },
  environment: null,
  firstSeenDeploymentId: null,
  firstSeenDeploymentUrl: null,
  foundIn: null,
});

function page(
  findings: SecurityVulnerability[],
  nextCursor: string | null = null
): SecurityVulnerabilitiesResponse {
  return { findings, repositories: [REPOSITORY], nextCursor };
}

/** Serves pages keyed by the `cursor` query param ('' for the first page) and records each query. */
function useVulnerabilities(
  pages: Record<string, SecurityVulnerabilitiesResponse>
) {
  const queries: Record<string, string>[] = [];
  client.scenario.get(FINDINGS_PATH, (req, res) => {
    const query = req.query as Record<string, string>;
    queries.push(query);
    res.json(pages[query.cursor ?? '']);
  });
  return queries;
}

function useWebProject() {
  client.scenario.get('/v9/projects/:idOrName', (req, res) => {
    if (['web-app', 'prj_web'].includes(req.params.idOrName)) {
      res.json({ id: 'prj_web', name: 'web-app' });
    } else {
      res.status(404).json({ error: { code: 'not_found' } });
    }
  });
}

function useStatusChange(status = 200) {
  const requests: { findingId: string; query: unknown; body: unknown }[] = [];
  client.scenario.post(`${FINDINGS_PATH}/:findingId/status`, (req, res) => {
    requests.push({
      findingId: req.params.findingId,
      query: req.query,
      body: req.body,
    });
    res
      .status(status)
      .json(
        status === 200
          ? { finding: { findingId: req.params.findingId, ...req.body } }
          : { error: 'Closed findings cannot be dismissed or reopened' }
      );
  });
  return requests;
}

const JANE = { uid: 'usr_jane', username: 'jane', email: 'jane@acme.com' };

/** Serves the team's members: a search finds Jane by username or email, and a lookup by user ID finds her too. */
function useMembers() {
  const queries: Record<string, string>[] = [];
  client.scenario.get('/v2/teams/:teamId/members', (req, res) => {
    const query = req.query as Record<string, string>;
    queries.push(query);
    const wanted = [query.search, query.filterByUserIds].map(value =>
      value?.toLowerCase()
    );
    const isJane = Object.values(JANE).some(value => wanted.includes(value));
    res.json({ members: isJane ? [JANE] : [] });
  });
  return queries;
}

/** Refuses every lookup of the team's members with `status`. */
function useMembersRefused(status: number) {
  client.scenario.get('/v2/teams/:teamId/members', (_req, res) => {
    res.status(status).json({ error: { code: 'forbidden' } });
  });
}

/**
 * Logs in with DPoP, which Security Review accepts on some of its routes only.
 * The key is a software one: `createDpopKey()` tries the device's security
 * chip first, and where that fails (a Windows CI runner) it warns on stderr,
 * which a test that parses stderr as one JSON document can't have.
 */
function useDpopLogin() {
  clearDpopStateForTesting();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y, d } = privateKey.export({ format: 'jwk' });
  if (!x || !y || !d) throw new Error('Failed to export the DPoP key.');
  client.authConfig = {
    token: 'vca_token',
    dpop: { key: { kty: 'EC', crv: 'P-256', x, y, d } },
  };
}

function useAssigneeChange(status = 200) {
  const requests: { findingId: string; query: unknown; body: unknown }[] = [];
  client.scenario.post(`${FINDINGS_PATH}/:findingId/assignee`, (req, res) => {
    requests.push({
      findingId: req.params.findingId,
      query: req.query,
      body: req.body,
    });
    res
      .status(status)
      .json(
        status === 200
          ? { assignee: req.body.assignee }
          : { error: 'The assignee must be a member of the team' }
      );
  });
  return requests;
}

describe('security vulnerabilities', () => {
  beforeEach(() => {
    client.reset();
    process.env.VERCEL_SECURITY_FINDINGS_API_URL = new URL(
      FINDINGS_PATH,
      client.apiUrl
    ).href;
  });

  afterEach(() => {
    delete process.env.VERCEL_SECURITY_FINDINGS_API_URL;
    vi.unstubAllEnvs();
  });

  describe('list', () => {
    it('lists open project and repository vulnerabilities by default, with the next page', async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': page(
          [buildVulnerability({ number: 7 }), repositoryVulnerability],
          'cursor_2'
        ),
      });
      client.setArgv('security', 'vulnerabilities');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        { teamId: 'team_dummy', status: 'open', limit: '20' },
      ]);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toMatch(
        /Vulnerability\s+Severity\s+Title\s+Environment\s+Branch\s*\n/
      );
      expect(stdout).toMatch(
        /web-app\/7\s+high\s+Missing tenant authorization\s+preview\s+feature\s*\n/
      );
      expect(stdout).not.toContain('Pull Request');
      expect(stdout).not.toContain('#57');
      expect(stdout).toMatch(
        /acme\/app\/3\s+high\s+Leaked signing key in CI script\s+feature/
      );
      expect(stdout).not.toContain('Status');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Next page:');
      expect(stderr).toContain('cursor_2');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:list', value: 'default' },
      ]);
    });

    it('sends every filter and writes a tab-separated table to a non-TTY stdout', async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': page([buildVulnerability({ status: 'closed' })]),
      });
      client.stdout.isTTY = false;
      client.setArgv(
        'security',
        'vulnerability',
        'ls',
        '--project',
        'web-app',
        '--repository',
        'acme/app',
        '-e',
        'production',
        '--git-branch',
        'main',
        '--status',
        'open,closed',
        '--severity',
        'critical,high',
        '-q',
        ' tenant ',
        '-n',
        '5'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          projectId: 'prj_web',
          repository: 'acme/app',
          environment: 'production',
          branchRef: 'main',
          status: 'open,closed',
          severity: 'critical,high',
          search: 'tenant',
          limit: '5',
        },
      ]);
      expect(client.stdout.getFullOutput()).toEqual(
        'Vulnerability\tSeverity\tStatus\tTitle\tEnvironment\tBranch\n' +
          'web-app/1\thigh\tclosed\tMissing tenant authorization\tpreview\tfeature\n'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerability' },
        { key: 'subcommand:list', value: 'ls' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'option:repository', value: '[REDACTED]' },
        { key: 'option:environment', value: '[REDACTED]' },
        { key: 'option:git-branch', value: '[REDACTED]' },
        { key: 'option:status', value: 'open,closed' },
        { key: 'option:severity', value: 'critical,high' },
        { key: 'option:query', value: '[REDACTED]' },
        { key: 'option:limit', value: '5' },
      ]);
    });

    it('says when no vulnerabilities match a --repository filter', async () => {
      useTeamScope();
      const queries = useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', '--repository', 'acme/app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          repository: 'acme/app',
          status: 'open',
          limit: '20',
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'No open vulnerabilities match these filters.'
      );
    });

    it('lists only the vulnerabilities one scan found', async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': page([buildVulnerability({ number: 7 })]),
      });
      client.setArgv('security', 'vulnerabilities', 'list', '--scan', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          scanId: SCAN_ID,
          status: 'open',
          limit: '20',
        },
      ]);
      expect(client.stdout.getFullOutput()).toMatch(
        /web-app\/7\s+high\s+Missing tenant authorization/
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:list', value: 'list' },
        { key: 'option:scan', value: '[REDACTED]' },
      ]);
    });

    it('says when no vulnerabilities match a --scan filter', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', '--scan', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'No open vulnerabilities match these filters.'
      );
    });

    it('rejects a --scan that is not a scan ID', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.setArgv(
        'security',
        'vulnerabilities',
        '--scan',
        'not a scan',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: '--scan must be a scan ID.',
      });
    });

    it('keeps --scan in the command that fetches the next page', async () => {
      useTeamScope();
      useWebProject();
      useVulnerabilities({
        '': page([buildVulnerability({ number: 7 })], 'cursor_2'),
      });
      client.setArgv('security', 'vulnerabilities', 'list', '--scan', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        `security vulnerabilities list --scan ${SCAN_ID} --next=cursor_2`
      );
    });

    it('lists the vulnerabilities assigned to a team member, found by username', async () => {
      useTeamScope();
      useWebProject();
      const members = useMembers();
      const queries = useVulnerabilities({
        '': page([buildVulnerability({ number: 7, assignee: JANE.uid })]),
      });
      client.setArgv('security', 'vulnerabilities', '--assignee', 'Jane');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(members).toEqual([
        { teamId: 'team_dummy', limit: '100', search: 'Jane' },
      ]);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          assignee: JANE.uid,
          status: 'open',
          limit: '20',
        },
      ]);
      expect(client.stdout.getFullOutput()).toMatch(/web-app\/7\s+high/);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:list', value: 'default' },
        { key: 'option:assignee', value: '[REDACTED]' },
      ]);
    });

    it('lists the vulnerabilities assigned to the signed-in user with --assignee me', async () => {
      const user = useUser();
      useTeams('team_dummy');
      client.config.currentTeam = 'team_dummy';
      const members = useMembers();
      const queries = useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', '--assignee', 'me');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(members).toEqual([]);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          assignee: user.id,
          status: 'open',
          limit: '20',
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'No open vulnerabilities match these filters.'
      );
    });

    it('lists the vulnerabilities with no assignee with --unassigned', async () => {
      useTeamScope();
      const queries = useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', 'list', '--unassigned');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          assignee: 'unassigned',
          status: 'open',
          limit: '20',
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'No open vulnerabilities match these filters.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:list', value: 'list' },
        { key: 'flag:unassigned', value: 'TRUE' },
      ]);
    });

    it('rejects --assignee with --unassigned before any request', async () => {
      useTeamScope();
      const members = useMembers();
      const queries = useVulnerabilities({});
      client.setArgv(
        'security',
        'vulnerabilities',
        '--assignee',
        'jane',
        '--unassigned',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(members).toHaveLength(0);
      expect(queries).toHaveLength(0);
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "--assignee can't be combined with --unassigned.",
      });
    });

    it("fails when --assignee names nobody on the team, without listing anyone's vulnerabilities", async () => {
      useTeamScope();
      useMembers();
      const queries = useVulnerabilities({});
      client.setArgv('security', 'vulnerabilities', '--assignee', 'jnae');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(queries).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Couldn't find team member jnae");
      expect(stderr).toContain('teams members list');
    });

    it('finds the --assignee whose exact match is past the first page of the member search', async () => {
      useTeamScope();
      useWebProject();
      const members: Record<string, string>[] = [];
      client.scenario.get('/v2/teams/:teamId/members', (req, res) => {
        const query = req.query as Record<string, string>;
        members.push(query);
        res.json(
          query.until === '1700000000000'
            ? { members: [JANE], pagination: { next: null } }
            : {
                members: Array.from({ length: 100 }, (_, i) => ({
                  uid: `usr_jane${i}`,
                  username: `jane${i}`,
                })),
                pagination: { next: 1700000000000 },
              }
        );
      });
      const queries = useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', '--assignee', 'jane');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(members).toEqual([
        { teamId: 'team_dummy', limit: '100', search: 'jane' },
        {
          teamId: 'team_dummy',
          limit: '100',
          search: 'jane',
          until: '1700000000000',
        },
      ]);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          assignee: JANE.uid,
          status: 'open',
          limit: '20',
        },
      ]);
    });

    it('says the team member lookup was denied, not the list, and points to the filters that need no lookup', async () => {
      useTeamScope();
      useMembersRefused(403);
      const queries = useVulnerabilities({});
      client.setArgv('security', 'vulnerabilities', '--assignee', 'jane');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(queries).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Couldn't find team member jane. You can't look up team members in"
      );
      expect(stderr).toContain('security vulnerabilities list --assignee me');
      expect(stderr).toContain('security vulnerabilities list --unassigned');
      expect(stderr).not.toContain("You can't list vulnerabilities");
    });

    it('reports a denied team member lookup as JSON with both commands in next', async () => {
      useTeamScope();
      useMembersRefused(403);
      useVulnerabilities({});
      client.setArgv(
        'security',
        'vulnerabilities',
        '--assignee',
        'jane',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
      });
      expect(
        error.next.map(({ command }: { command: string }) => command)
      ).toEqual([
        expect.stringContaining('security vulnerabilities list --assignee me'),
        expect.stringContaining('security vulnerabilities list --unassigned'),
      ]);
    });

    it('reports a refused login apart from a role denial', async () => {
      useTeamScope();
      client.scenario.get(FINDINGS_PATH, (_req, res) => {
        res.status(401).json({ error: 'Unauthorized' });
      });
      client.setArgv('security', 'vulnerabilities', 'list', '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error).toMatchObject({
        reason: 'not_authorized',
        message:
          "Couldn't list vulnerabilities. Vercel didn't accept your credentials.",
      });
      expect(error.next[0].command).toContain('login');
    });

    it('rejects a --repository that is not <owner>/<repo>', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.setArgv(
        'security',
        'vulnerabilities',
        '--repository',
        'acme',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: '--repository must be <owner>/<repo>.',
      });
    });

    it('outputs a JSON page without long text fields', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([repositoryVulnerability]) });
      client.setArgv('security', 'vulnerabilities', '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.repositories).toEqual([REPOSITORY]);
      expect(json.pagination).toEqual({ next: null });
      expect(json.vulnerabilities[0]).toMatchObject({ number: 3 });
      expect(json.vulnerabilities[0]).not.toHaveProperty('description');
      expect(json.vulnerabilities[0]).not.toHaveProperty('fix');
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it('says when no open vulnerabilities exist', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'No open vulnerabilities in'
      );
      expect(client.stdout.getFullOutput()).toEqual('');
    });

    it('reports an unknown option as a JSON error with --json', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.setArgv('security', 'vulnerabilities', '--bogus', '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    });

    it("doesn't name the status-change roles when listing is denied", async () => {
      useTeamScope();
      client.scenario.get(FINDINGS_PATH, (_req, res) => {
        res.status(403).json({ error: 'Forbidden' });
      });
      client.setArgv('security', 'vulnerabilities', 'list');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("You can't list vulnerabilities in");
      expect(stderr).not.toContain('requires the Owner');
    });

    it('rejects a positional, pointing to inspect', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.setArgv('security', 'vulnerabilities', 'web-app/12');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        'security vulnerabilities inspect <vulnerability>'
      );
    });
  });

  describe('inspect', () => {
    it('shows a vulnerability by <project>/<number> in any status, with its change, related vulnerabilities and link', async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': page([
          buildVulnerability({
            number: 12,
            title: 'Stored XSS\u001b[2J in comments',
            fix: 'Check tenant ownership before returning records.\n\n```ts\nassertOwner(record, user);\n```',
            status: 'dismissed',
            dismissalReason: 'accepted-risk',
            dismissalDescription: 'Behind admin auth',
            relatedFindings: [
              {
                findingId: REPOSITORY_ID,
                number: 3,
                title: 'Leaked signing key in CI script',
                severity: 'high',
                status: 'open',
                environment: null,
                branchRef: 'feature',
                target: { kind: 'repository', id: REPOSITORY.id },
              },
            ],
          }),
        ]),
      });
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app/12');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        {
          teamId: 'team_dummy',
          projectId: 'prj_web',
          number: '12',
          limit: '100',
        },
      ]);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('Stored XSS in comments');
      expect(stdout).not.toContain('\u001b[2J');
      expect(stdout).toContain(`  ${'Vulnerability'.padEnd(17)}web-app/12\n`);
      expect(stdout).toMatch(/Status\s+dismissed \(accepted-risk\)\n/);
      expect(stdout).toMatch(/Message\s+Behind admin auth\n/);
      expect(stdout).toMatch(/Found In\s+acme\/app@abcdef1 \(#57\)\n/);
      expect(stdout).toMatch(/Related\s+acme\/app\/3\n/);
      expect(stdout).toMatch(
        /Deployment\s+https:\/\/web-git-feature\.vercel\.app\n/
      );
      expect(stdout).toMatch(
        /Dashboard\s+https:\/\/vercel\.com\/.+\/~\/security\/vulnerabilities\/01K6A000000000000000000001\n/
      );
      expect(stdout).toContain(
        `  ${'Vulnerability ID'.padEnd(17)}01K6A000000000000000000001\n`
      );
      expect(stdout).toContain(
        '  Check tenant ownership before returning records.\n\n  ```ts\n  assertOwner(record, user);\n  ```\n'
      );
      expect(stdout).not.toContain('\\n');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:inspect', value: 'inspect' },
        { key: 'argument:vulnerability', value: '[REDACTED]' },
      ]);
    });

    it("finds a repository's vulnerability by <owner>/<repo>/<number> across pages", async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': {
          findings: [buildVulnerability({ number: 3 })],
          repositories: [],
          nextCursor: 'cursor_2',
        },
        cursor_2: page([repositoryVulnerability]),
      });
      client.setArgv(
        'security',
        'vulnerabilities',
        'inspect',
        'Acme/App/3',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        { teamId: 'team_dummy', number: '3', limit: '100' },
        { teamId: 'team_dummy', number: '3', limit: '100', cursor: 'cursor_2' },
      ]);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        vulnerability: repositoryVulnerability,
      });
    });

    it('shows a vulnerability by ID', async () => {
      useTeamScope();
      useWebProject();
      const queries = useVulnerabilities({
        '': page([
          buildVulnerability({
            status: 'closed',
            resolvedIn: {
              repository: 'acme/app',
              commitSha: '1234567890abcdef',
              pullRequestNumber: 58,
            },
          }),
        ]),
      });
      client.setArgv(
        'security',
        'vulnerabilities',
        'inspect',
        PROJECT_ID.toLowerCase()
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        { teamId: 'team_dummy', findingId: PROJECT_ID, limit: '100' },
      ]);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toMatch(/Vulnerability\s+web-app\/1\n/);
      expect(stdout).toMatch(/Closed In\s+acme\/app@1234567 \(#58\)\n/);
    });

    it("names a vulnerability's assignee", async () => {
      useTeamScope();
      useWebProject();
      const members = useMembers();
      useVulnerabilities({
        '': page([buildVulnerability({ assignee: JANE.uid })]),
      });
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app/1');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(members).toEqual([
        { teamId: 'team_dummy', limit: '100', filterByUserIds: JANE.uid },
      ]);
      expect(client.stdout.getFullOutput()).toMatch(/Assignee\s+jane\n/);
    });

    it("shows the assignee's user ID when they are no longer on the team, and no row without an assignee", async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({
        '': page([buildVulnerability({ assignee: 'usr_gone' })]),
      });
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app/1');

      expect(await security(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).toMatch(/Assignee\s+usr_gone\n/);

      client.reset();
      useTeamScope();
      useWebProject();
      useVulnerabilities({ '': page([buildVulnerability()]) });
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app/1');

      expect(await security(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).not.toContain('Assignee');
    });

    it('fails when no vulnerability matches, suggesting every status', async () => {
      useTeamScope();
      useWebProject();
      useVulnerabilities({ '': page([]) });
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app/99');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Couldn't find vulnerability web-app/99");
      expect(stderr).toContain('security vulnerabilities list --status all');
    });

    it('rejects a malformed vulnerability before any request', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.setArgv('security', 'vulnerabilities', 'inspect', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain('Pass one vulnerability');
    });
  });

  describe('dismiss', () => {
    it('dismisses a vulnerability with a reason and message', async () => {
      useTeamScope();
      useWebProject();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'web-app/12',
        '--reason',
        'false-positive',
        '--message',
        'Input is validated upstream'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          findingId: PROJECT_ID,
          query: { teamId: 'team_dummy' },
          body: {
            status: 'dismissed',
            dismissalReason: 'false-positive',
            dismissalDescription: 'Input is validated upstream',
          },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain('✓ Dismissed web-app/12');
      expect(client.stderr.getFullOutput()).not.toContain('Success!');
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:dismiss', value: 'dismiss' },
        { key: 'argument:vulnerability', value: '[REDACTED]' },
        { key: 'option:reason', value: 'false-positive' },
        { key: 'option:message', value: '[REDACTED]' },
      ]);
    });

    it('returns the vulnerability and outcome as JSON', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([repositoryVulnerability]) });
      useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'acme/app/3',
        '--reason',
        'accepted-risk',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        vulnerability: {
          findingId: REPOSITORY_ID,
          status: 'dismissed',
          dismissalReason: 'accepted-risk',
          dismissalDescription: null,
        },
        outcome: 'dismissed',
      });
    });

    it('reports an already dismissed vulnerability as unchanged without a request', async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([
          {
            ...repositoryVulnerability,
            status: 'dismissed',
            dismissalReason: 'false-positive',
          },
        ]),
      });
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'acme/app/3',
        '--reason',
        'false-positive',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toEqual(
        'unchanged'
      );
    });

    it('refuses a new reason for a dismissed vulnerability, pointing to reopen', async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([
          {
            ...repositoryVulnerability,
            status: 'dismissed',
            dismissalReason: 'false-positive',
          },
        ]),
      });
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'acme/app/3',
        '--reason',
        'accepted-risk',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toEqual([]);
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error.reason).toEqual('conflict');
      expect(error.message).toEqual(
        "Can't dismiss vulnerability acme/app/3. It's already dismissed as false-positive."
      );
      expect(error.next[0].command).toContain(
        'security vulnerabilities reopen acme/app/3'
      );
    });

    it('names the roles a status change requires when it is denied', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([repositoryVulnerability]) });
      useStatusChange(403);
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'acme/app/3',
        '--reason',
        'accepted-risk'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Changing a vulnerability's status requires the Owner, Member, Developer, or Security role."
      );
    });

    it('asks for the reason, then an optional message, in a terminal', async () => {
      useTeamScope();
      useWebProject();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useStatusChange();
      client.setArgv('security', 'vulnerabilities', 'dismiss', 'web-app/12');
      vi.stubEnv('CI', '');

      const exitCodePromise = security(client);
      await expect(client.stderr).toOutput('Why is it dismissed?');
      client.stdin.write('\x1B[B');
      client.stdin.write('\r');
      await expect(client.stderr).toOutput(
        'Message? (optional, press Enter to skip)'
      );
      client.stdin.write('Behind admin auth\r');

      expect(await exitCodePromise).toEqual(0);
      expect(requests.map(request => request.body)).toEqual([
        {
          status: 'dismissed',
          dismissalReason: 'accepted-risk',
          dismissalDescription: 'Behind admin auth',
        },
      ]);
    });

    it('asks nothing in a terminal when --reason is passed', async () => {
      useTeamScope();
      useWebProject();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'web-app/12',
        '--reason',
        'false-positive'
      );

      expect(await security(client)).toEqual(0);
      expect(requests.map(request => request.body)).toEqual([
        {
          status: 'dismissed',
          dismissalReason: 'false-positive',
          dismissalDescription: null,
        },
      ]);
      expect(client.stderr.getFullOutput()).not.toContain('Message?');
    });

    it("doesn't prompt when stderr isn't a terminal", async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      client.stderr.isTTY = false;
      vi.stubEnv('CI', '');
      client.setArgv('security', 'vulnerabilities', 'dismiss', 'web-app/12');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't dismiss without a reason in non-interactive mode."
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'Why is it dismissed?'
      );
    });

    it('requires --reason when it cannot prompt', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'dismiss',
        'web-app/12',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(requests).toHaveLength(0);
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
      });
      expect(error.next[0].command).toContain(
        'security vulnerabilities dismiss web-app/12 --reason'
      );
    });
  });

  describe('reopen', () => {
    it('reopens a dismissed vulnerability', async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([{ ...repositoryVulnerability, status: 'dismissed' }]),
      });
      const requests = useStatusChange();
      client.setArgv('security', 'vulnerabilities', 'reopen', 'acme/app/3');
      client.stdout.isTTY = false;

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          findingId: REPOSITORY_ID,
          query: { teamId: 'team_dummy' },
          body: { status: 'open' },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain('✓ Reopened acme/app/3');
      expect(client.stdout.getFullOutput()).toEqual('acme/app/3\n');
    });

    it('reports an open vulnerability as unchanged without a request', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([repositoryVulnerability]) });
      const requests = useStatusChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'reopen',
        'acme/app/3',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toEqual(
        'unchanged'
      );
    });

    it("explains that a closed vulnerability can't be reopened", async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([{ ...repositoryVulnerability, status: 'closed' }]),
      });
      useStatusChange(409);
      client.setArgv('security', 'vulnerabilities', 'reopen', 'acme/app/3');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Closed vulnerabilities can't be dismissed or reopened."
      );
    });
  });

  describe('assign', () => {
    it('assigns a vulnerability to a team member', async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane@acme.com'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          findingId: PROJECT_ID,
          query: { teamId: 'team_dummy' },
          body: { assignee: JANE.uid },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        '✓ Assigned web-app/12 to jane'
      );
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:assign', value: 'assign' },
        { key: 'argument:vulnerability', value: '[REDACTED]' },
        { key: 'option:assignee', value: '[REDACTED]' },
      ]);
    });

    it('assigns a vulnerability to the signed-in user and returns it with its outcome as JSON', async () => {
      const user = useUser();
      useTeams('team_dummy');
      client.config.currentTeam = 'team_dummy';
      useWebProject();
      useVulnerabilities({
        '': page([buildVulnerability({ number: 12, assignee: JANE.uid })]),
      });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'me',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests.map(({ body }) => body)).toEqual([{ assignee: user.id }]);
      expect(client.stderr.getFullOutput()).toEqual('');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        vulnerability: { findingId: PROJECT_ID, assignee: user.id },
        outcome: 'assigned',
      });
    });

    it('reports a vulnerability already assigned to that member as unchanged without a request', async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({
        '': page([buildVulnerability({ number: 12, assignee: JANE.uid })]),
      });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('web-app/12 is already assigned to jane.');
      expect(stderr).not.toContain('✓');
    });

    it('requires --assignee, before any request', async () => {
      useTeamScope();
      const queries = useVulnerabilities({});
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(requests).toHaveLength(0);
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
      });
      expect(error.next[0].command).toContain(
        'security vulnerabilities assign web-app/12 --assignee <USER>'
      );
    });

    it("doesn't assign to someone who isn't on the team", async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jnae'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        "Couldn't find team member jnae"
      );
    });

    it('says only confirmed members can be assigned when Security Review refuses the member', async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      useAssigneeChange(400);
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't assign vulnerability web-app/12.");
      expect(stderr).toContain('Only confirmed members of');
      expect(stderr).not.toContain('The assignee must be a member');
    });

    it("doesn't blame the member when the vulnerability lookup is the request that fails", async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      client.scenario.get(FINDINGS_PATH, (_req, res) => {
        res.status(400).json({ error: 'Invalid query' });
      });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Failed to assign vulnerability web-app/12.');
      expect(stderr).not.toContain('confirmed members');
    });

    it("doesn't blame the member when the team member lookup is the request that fails", async () => {
      useTeamScope();
      useWebProject();
      useMembersRefused(400);
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Failed to look up team member jane.');
      expect(stderr).not.toContain('confirmed members');
    });

    it('points to assigning it to yourself when the team member lookup is denied', async () => {
      useTeamScope();
      useWebProject();
      useMembersRefused(403);
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("You can't look up team members in");
      expect(stderr).toContain(
        'security vulnerabilities assign web-app/12 --assignee me'
      );
      expect(stderr).not.toContain('requires the Owner');
    });

    it("says a DPoP login can't assign, with the dashboard page, and never names a role", async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useDpopLogin();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      useAssigneeChange(401);
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't assign vulnerability web-app/12 with a DPoP login."
      );
      expect(stderr).toContain('Assign it in the dashboard:');
      expect(stderr).toContain(`/~/security/vulnerabilities/${PROJECT_ID}`);
      expect(stderr).not.toContain('requires the Owner');
      expect(stderr).not.toContain("You can't assign");
    });

    it('reports a refused login that is not DPoP apart from a role denial', async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      useAssigneeChange(401);
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Couldn't assign vulnerability web-app/12. Vercel didn't accept your credentials."
      );
      expect(stderr).not.toContain('DPoP');
      expect(stderr).not.toContain('requires the Owner');
    });

    it('names the roles assigning requires when it is denied', async () => {
      useTeamScope();
      useWebProject();
      useMembers();
      useVulnerabilities({ '': page([buildVulnerability({ number: 12 })]) });
      useAssigneeChange(403);
      client.setArgv(
        'security',
        'vulnerabilities',
        'assign',
        'web-app/12',
        '--assignee',
        'jane'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Assigning a vulnerability requires the Owner, Member, Developer, or Security role.'
      );
    });
  });

  describe('unassign', () => {
    it("removes a vulnerability's assignee", async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([{ ...repositoryVulnerability, assignee: JANE.uid }]),
      });
      const requests = useAssigneeChange();
      client.setArgv('security', 'vulnerabilities', 'unassign', 'acme/app/3');
      client.stdout.isTTY = false;

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          findingId: REPOSITORY_ID,
          query: { teamId: 'team_dummy' },
          body: { assignee: null },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        '✓ Unassigned acme/app/3'
      );
      expect(client.stdout.getFullOutput()).toEqual('acme/app/3\n');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:vulnerabilities', value: 'vulnerabilities' },
        { key: 'subcommand:unassign', value: 'unassign' },
        { key: 'argument:vulnerability', value: '[REDACTED]' },
      ]);
    });

    it("reports that a DPoP login can't unassign as JSON, with the dashboard page", async () => {
      useTeamScope();
      useDpopLogin();
      useVulnerabilities({
        '': page([{ ...repositoryVulnerability, assignee: JANE.uid }]),
      });
      useAssigneeChange(401);
      client.setArgv(
        'security',
        'vulnerabilities',
        'unassign',
        'acme/app/3',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error).toMatchObject({
        status: 'error',
        reason: 'not_authorized',
      });
      expect(error.message).toContain(
        "Can't unassign vulnerability acme/app/3 with a DPoP login."
      );
      expect(error.data.url).toContain(
        `/~/security/vulnerabilities/${REPOSITORY_ID}`
      );
    });

    it('names the roles unassigning requires when it is denied', async () => {
      useTeamScope();
      useVulnerabilities({
        '': page([{ ...repositoryVulnerability, assignee: JANE.uid }]),
      });
      useAssigneeChange(403);
      client.setArgv('security', 'vulnerabilities', 'unassign', 'acme/app/3');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Assigning a vulnerability requires the Owner, Member, Developer, or Security role.'
      );
    });

    it('reports a vulnerability with no assignee as unchanged without a request', async () => {
      useTeamScope();
      useVulnerabilities({ '': page([repositoryVulnerability]) });
      const requests = useAssigneeChange();
      client.setArgv(
        'security',
        'vulnerabilities',
        'unassign',
        'acme/app/3',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        vulnerability: { assignee: null },
        outcome: 'unchanged',
      });
    });
  });

  it('answers --help for the group and its commands from the metadata', () => {
    expect(
      printCommandHelp(client, 'security', ['vulnerabilities', '--help'])
    ).toEqual(0);
    const groupHelp = client.stdout.getFullOutput();
    for (const verb of [
      'list',
      'inspect',
      'dismiss',
      'reopen',
      'assign',
      'unassign',
    ]) {
      expect(groupHelp).toContain(verb);
    }

    client.reset();
    expect(
      printCommandHelp(client, 'security', [
        'vulnerabilities',
        'dismiss',
        '--help',
      ])
    ).toEqual(0);
    expect(client.stdout.getFullOutput()).toContain('--reason');
  });
});
