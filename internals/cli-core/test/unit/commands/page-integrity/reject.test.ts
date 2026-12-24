import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rulesAddSubcommand } from '../../../../src/commands/firewall/command';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { pageIntegrityCommand } from '../../../../src/commands/page-integrity/command';
import { parseConditionFlag } from '../../../../src/util/firewall/parse-conditions';
import { parseArguments } from '../../../../src/util/get-args';
import { getFlagsSpecification } from '../../../../src/util/get-flags-specification';
import type {
  PageIntegrityConnectSrcResource,
  PageIntegrityHeaderResource,
  PageIntegrityScriptResource,
} from '../../../../src/util/page-integrity/types';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const base = '/v1/security/page-integrity';
const target = { teamId: 'team_dummy', projectId: 'schedules-test-project' };
const now = Date.UTC(2026, 10, 3, 16, 40);

// What a suggested command adds once the project is resolved: the project and
// its team, whether or not they were typed.
const pinned = '--project schedules-test --scope acme';

const script: PageIntegrityScriptResource = {
  id: 'https://cdn.example.com/tracker.js',
  kind: 'script',
  status: 'pending',
  justification: null,
  modifiedBy: null,
  modifiedAt: null,
  firstSeen: now,
  lastSeen: now,
  lastChecked: now,
  source: 'csp-report',
  contentHash: 'sha256:2bed2032',
  approvalScope: null,
};
const rejectedScript: PageIntegrityScriptResource = {
  ...script,
  status: 'rejected',
  justification: 'Not used on checkout',
  modifiedBy: 'user_jane',
  modifiedAt: now,
};
const connection: PageIntegrityConnectSrcResource = {
  id: 'https://api.example.com/v1/events',
  kind: 'connectSrc',
  status: 'approved',
  justification: 'Checkout analytics events',
  modifiedBy: 'user_jane',
  modifiedAt: now,
  firstSeen: now,
  lastSeen: now,
  source: 'csp-report',
  approvalScope: 'all',
  seenInProduction: true,
  seenInPreview: true,
};
const pendingValue = {
  hash: 'sha256:9c6bbc2ef5d2aaaa',
  value: "default-src 'self' https://evil.test",
  firstSeen: now,
  lastSeen: now,
  observationCount: 12,
  sampleDeploymentId: null,
  samplePath: '/checkout',
};
const header: PageIntegrityHeaderResource = {
  id: 'content-security-policy',
  kind: 'header',
  headerName: 'content-security-policy',
  pending: [pendingValue],
  approved: [
    {
      hash: 'sha256:approved',
      value: "default-src 'self'",
      modifiedBy: 'user_jane',
      modifiedAt: now,
    },
  ],
  rejected: [
    {
      hash: 'sha256:absent',
      value: null,
      modifiedBy: 'user_gone',
      modifiedAt: now,
    },
  ],
};

type Result = { code: number | void; stdout: string; stderr: string };
let config: Record<string, unknown>;
let resources: unknown[];
let resourceQueries: Record<string, unknown>[];
let rejections: { query: Record<string, unknown>; body: any }[];
let approvals: unknown[];
let rejectStatus: number;
let rejectError: { code: string; message: string };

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

const rejectScript = (...args: string[]) =>
  run('scripts', 'reject', script.id, ...args);
const rejectHeader = (...args: string[]) =>
  run('headers', 'reject', header.id, ...args);
const reason = ['--message', 'Not used on checkout'];

describe('page-integrity reject', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    client.stdout.isTTY = true;
    client.stdin.isTTY = true;
    // Blocking is on everywhere: a rejection needs no warning for that.
    config = {
      enabled: true,
      mode: 'enforce',
      enforcementScope: 'all',
      enforcePercentage: 100,
      enabledForPaths: [{ match: 'equals', value: '/checkout' }],
    };
    resources = [script, connection, header];
    resourceQueries = [];
    rejections = [];
    approvals = [];
    rejectStatus = 200;
    rejectError = { code: 'conflict', message: 'Refused' };
    useUser();
    // A slug to expect in suggested commands. The mock's default is random.
    useTeam(target.teamId).slug = 'acme';
    useProject({
      ...defaultProject,
      id: target.projectId,
      name: 'schedules-test',
      accountId: target.teamId,
    });
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (_req, res) => {
      res.json(config);
    });
    client.scenario.get(`${base}/resources`, (req, res) => {
      resourceQueries.push({ ...req.query });
      const items = resources.filter(
        (item: any) => item.kind === req.query.kind
      );
      res.json({ items, pagination: { next: null } });
    });
    client.scenario.post(`${base}/resources/approve`, (req, res) => {
      approvals.push(req.body);
      res.json({});
    });
    client.scenario.post(`${base}/resources/reject`, (req, res) => {
      rejections.push({ query: { ...req.query }, body: req.body });
      if (rejectStatus !== 200) {
        res.status(rejectStatus).json({ error: rejectError });
        return;
      }
      const { kind, id, justification, hash } = req.body;
      res.json({
        id,
        kind,
        status: 'rejected',
        justification,
        modifiedBy: 'user_jane',
        modifier: { type: 'user', id: 'user_jane', name: 'jane' },
        ...(kind === 'header' && { hash }),
        ...(kind === 'connectSrc' && { allowlistScope: 'url' }),
      });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('scripts and connections', () => {
    it('rejects a script with its justification', async () => {
      const result = await rejectScript(...reason);
      expect(result.code).toBe(0);
      expect(rejections).toEqual([
        {
          query: target,
          body: {
            kind: 'script',
            id: script.id,
            justification: 'Not used on checkout',
          },
        },
      ]);
      expect(approvals).toEqual([]);
      expect(result.stderr).toMatch(/ {2}Project {9}.+\/schedules-test\n\n/);
      expect(result.stderr).toContain(
        `✓ Rejected        https://cdn.example.com/tracker.js
  Justification   "Not used on checkout"
`
      );
      // Environments are an approval's. A rejection has none.
      expect(result.stderr).not.toContain('Environments');
      expect(result.stderr).not.toContain('!');
      expect(result.stdout).toBe('');
    });

    it('rejects a connection that was approved', async () => {
      const result = await run(
        'connections',
        'reject',
        connection.id,
        ...reason
      );
      expect(result.code).toBe(0);
      expect(rejections[0].body).toEqual({
        kind: 'connectSrc',
        id: connection.id,
        justification: 'Not used on checkout',
      });
      expect(result.stderr).toContain(`✓ Rejected        ${connection.id}\n`);
    });

    it('returns the rejection as JSON', async () => {
      const result = await rejectScript(...reason, '--json');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        script: {
          id: script.id,
          kind: 'script',
          status: 'rejected',
          approvalScope: null,
          justification: 'Not used on checkout',
          modifiedBy: 'user_jane',
        },
        outcome: 'rejected',
        next: [
          {
            command: `vercel page-integrity scripts inspect https://cdn.example.com/tracker.js ${pinned}`,
            when: 'Inspect the script',
          },
        ],
      });
      expect(result.stderr).not.toMatch(/Reject|Justification/);
    });

    it("sends the linked project's team when another team is selected", async () => {
      client.config.currentTeam = 'team_other';
      const result = await rejectScript(...reason);
      expect(result.code).toBe(0);
      expect(resourceQueries[0]).toMatchObject(target);
      expect(rejections[0].query).toEqual(target);
    });

    it('prints the URL on stdout when piped', async () => {
      client.stdout.isTTY = false;
      const result = await rejectScript(...reason);
      expect(result.stdout).toBe(`${script.id}\n`);
    });

    it('leaves a rejected script alone', async () => {
      resources = [rejectedScript];
      const result = await rejectScript(...reason);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        '  https://cdn.example.com/tracker.js is already rejected.\n'
      );
      expect(result.stderr).not.toContain('✓');
      expect(rejections).toEqual([]);
    });

    it('reports a rejected script as unchanged in JSON', async () => {
      resources = [rejectedScript];
      const result = await rejectScript(...reason, '--json');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        script: {
          id: script.id,
          kind: 'script',
          status: 'rejected',
          justification: 'Not used on checkout',
          modifiedBy: 'user_jane',
        },
        outcome: 'unchanged',
      });
      expect(rejections).toEqual([]);
    });

    describe('a script from the site itself', () => {
      const sameOrigin = { ...script, id: '/assets/legacy.js' };
      const condition = '{"type":"path","op":"eq","value":"/assets/legacy.js"}';
      // The firewall command resolves its own project, so it names this one.
      const firewallCommand = `vercel firewall rules add <NAME> --condition '${condition}' --action deny ${pinned}`;

      beforeEach(() => {
        resources = [sameOrigin];
      });

      it('warns that rejecting it does not block it', async () => {
        const result = await run('scripts', 'reject', sameOrigin.id, ...reason);
        expect(result.code).toBe(0);
        expect(rejections[0].body.id).toBe('/assets/legacy.js');
        expect(result.stderr).toContain('✓ Rejected        /assets/legacy.js');
        expect(result.stderr).toContain(
          `! Rejecting doesn't block this script. Content Security Policy allows every script from your own domain.

  Stage a rule named <NAME> that denies its path. It blocks nothing until the firewall draft is published with vercel firewall publish:
    ${firewallCommand}
`
        );
      });

      it('puts the warning in the JSON result', async () => {
        const result = await run(
          'scripts',
          'reject',
          sameOrigin.id,
          ...reason,
          '--json'
        );
        const { outcome, warnings, next } = JSON.parse(result.stdout);
        expect(outcome).toBe('rejected');
        expect(warnings).toEqual([
          {
            reason: 'page_integrity_rejection_not_enforced',
            message:
              "Rejecting doesn't block this script. Content Security Policy allows every script from your own domain.",
          },
        ]);
        expect(next[1]).toEqual({
          command: firewallCommand,
          when: 'Stage a rule named <NAME> that denies its path. It blocks nothing until the firewall draft is published with vercel firewall publish',
        });
      });

      it('suggests a rule that firewall rules add accepts', () => {
        expect(parseConditionFlag(condition)).toEqual({
          type: 'path',
          op: 'eq',
          value: '/assets/legacy.js',
        });
        const { args, flags } = parseArguments(
          [
            'firewall',
            'rules',
            'add',
            '<NAME>',
            '--condition',
            condition,
            '--action',
            'deny',
            ...pinned.split(' '),
          ],
          getFlagsSpecification(rulesAddSubcommand.options)
        );
        expect(args).toEqual(['firewall', 'rules', 'add', '<NAME>']);
        expect(flags).toMatchObject({
          '--condition': [condition],
          '--action': 'deny',
          '--project': 'schedules-test',
          '--scope': 'acme',
        });
      });

      it('does not warn when it is approved instead', async () => {
        const result = await run(
          'scripts',
          'approve',
          sameOrigin.id,
          ...reason,
          '--json'
        );
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).not.toHaveProperty('warnings');
      });
    });

    it('does not warn about a script on another domain', async () => {
      const result = await rejectScript(...reason, '--json');
      expect(JSON.parse(result.stdout)).not.toHaveProperty('warnings');
    });
  });

  describe('headers', () => {
    it('rejects the value that --hash names', async () => {
      const result = await rejectHeader(
        '--hash',
        pendingValue.hash,
        '--message',
        'Unexpected change'
      );
      expect(result.code).toBe(0);
      expect(rejections).toEqual([
        {
          query: target,
          body: {
            kind: 'header',
            id: header.id,
            hash: pendingValue.hash,
            justification: 'Unexpected change',
          },
        },
      ]);
      expect(result.stderr).toContain(
        `✓ Rejected        content-security-policy
  Value           default-src 'self' https://evil.test
  Hash            sha256:9c6bbc2ef5d2aaaa
  Justification   "Unexpected change"
`
      );
    });

    it("won't pick the one value that needs review without --hash unless it shows it first", async () => {
      const result = await rejectHeader(
        '--message',
        'Unexpected change',
        '--json'
      );
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'missing_arguments',
        next: [
          {
            command: `vercel page-integrity headers reject content-security-policy --hash sha256:9c6bbc2ef5d2aaaa --message <TEXT> ${pinned}`,
          },
        ],
      });
      expect(rejections).toEqual([]);

      vi.spyOn(client.input, 'text').mockResolvedValue('Unexpected change');
      const asked = await rejectHeader();
      expect(asked.code).toBe(0);
      expect(asked.stderr).toContain(
        "  Value           default-src 'self' https://evil.test\n"
      );
      expect(rejections[0].body).toMatchObject({ hash: pendingValue.hash });
    });

    it('rejects an approved value named with --hash', async () => {
      const result = await rejectHeader(
        '--hash',
        'sha256:approved',
        '--message',
        'Policy is too loose'
      );
      expect(result.code).toBe(0);
      expect(rejections[0].body.hash).toBe('sha256:approved');
      expect(result.stderr).toContain("  Value           default-src 'self'\n");
    });

    it('leaves a rejected value alone', async () => {
      const result = await rejectHeader(
        '--hash',
        'sha256:absent',
        '--message',
        'Required header',
        '--json'
      );
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        header: {
          id: header.id,
          kind: 'header',
          status: 'rejected',
          hash: 'sha256:absent',
        },
        outcome: 'unchanged',
      });
      expect(rejections).toEqual([]);
    });

    it('says a rejected value is already rejected', async () => {
      const result = await rejectHeader(
        '--hash',
        'sha256:absent',
        '--message',
        'Required header'
      );
      expect(result.stderr).toContain(
        '  This value of content-security-policy is already rejected.\n'
      );
    });

    it('asks for --hash when several values need review', async () => {
      resources = [
        {
          ...header,
          pending: [pendingValue, { ...pendingValue, hash: 'sha256:second' }],
        },
      ];
      const result = await rejectHeader('--message', 'Unexpected change');
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "Can't reject header content-security-policy without --hash. 2 values need review."
      );
      expect(result.stderr).toContain(
        `Choose a value with --hash:\n    vercel page-integrity headers reject content-security-policy --hash <HASH> --message <TEXT> ${pinned}\n`
      );
      expect(rejections).toEqual([]);
    });

    it('changes nothing when no value needs review, and points to approved ones', async () => {
      resources = [{ ...header, pending: [] }];
      const result = await rejectHeader('--message', 'Unexpected change');
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        '  content-security-policy has no values that need review. Pass --hash to reject an approved value.\n'
      );
      expect(rejections).toEqual([]);
    });

    it('does not mention --hash when nothing is approved either', async () => {
      resources = [{ ...header, pending: [], approved: [] }];
      const result = await rejectHeader('--message', 'Unexpected change');
      expect(result.stderr).toContain(
        '  content-security-policy has no values that need review.\n'
      );
    });
  });

  describe('the justification', () => {
    it('asks for it in a terminal', async () => {
      const running = rejectScript();
      await expect(client.stderr).toOutput('? Justification?');
      client.stdin.write('Not used on checkout\n');
      const result = await running;
      expect(result.code).toBe(0);
      expect(rejections[0].body.justification).toBe('Not used on checkout');
    });

    it('needs --message when it cannot ask, though the API would take none', async () => {
      client.stdin.isTTY = false;
      const result = await rejectScript();
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "Can't reject script https://cdn.example.com/tracker.js without a justification in non-interactive mode. Pass --message."
      );
      expect(result.stderr).toContain(
        'Reject with a justification:\n    vercel page-integrity scripts reject https://cdn.example.com/tracker.js --message <TEXT>'
      );
      expect(resourceQueries).toEqual([]);
      expect(rejections).toEqual([]);
    });

    it('reports a missing --message and --hash as action_required with --json', async () => {
      const result = await rejectHeader('--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        message:
          "Can't reject header content-security-policy without a justification in non-interactive mode. Pass --message and --hash.",
        next: [
          {
            command:
              'vercel page-integrity headers reject content-security-policy --hash <HASH> --message <TEXT>',
          },
        ],
      });
      expect(resourceQueries).toEqual([]);
    });

    it('rejects an empty --message before any request', async () => {
      const result = await rejectScript('--message', ' ', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'invalid_arguments',
        message: "--message can't be empty.",
      });
      expect(resourceQueries).toEqual([]);
    });
  });

  describe('usage errors', () => {
    it.each([
      [['scripts', 'reject'], 'missing_arguments', 'A script URL is required.'],
      [
        ['connections', 'reject', 'a', 'b'],
        'invalid_arguments',
        'Pass one connection URL.',
      ],
    ])('rejects %j with %s', async (args, reason, message) => {
      const result = await run(...args, '--message', 'ok', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({ reason, message });
      expect(resourceQueries).toEqual([]);
    });

    // A rejection applies everywhere, so it has no environment options.
    it.each([
      [['scripts', 'reject', script.id, '--no-production'], 'scripts'],
      [['scripts', 'reject', script.id, '--production'], 'scripts'],
      [['connections', 'reject', connection.id, '--hash', 'x'], 'connections'],
      [['headers', 'reject', header.id, '--yes'], 'headers'],
    ])('points an option %j does not take to its help', async (args, name) => {
      const result = await run(...args, '--message', 'ok', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'invalid_arguments',
        next: [{ command: `vercel page-integrity ${name} reject --help` }],
      });
      expect(resourceQueries).toEqual([]);
    });
  });

  describe('failures', () => {
    it('points to list when the script is not in the inventory', async () => {
      resources = [];
      const result = await rejectScript(...reason);
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(
        /Couldn.t find script https:\/\/cdn\.example\.com\/tracker\.js in .+\/schedules-test\./
      );
      expect(rejections).toEqual([]);
    });

    it("shows the API's reason when a pattern covers the connection", async () => {
      rejectStatus = 409;
      rejectError = {
        code: 'invalid_state',
        message:
          'Connect-src destination cannot be rejected because configured pattern "*.example.com" already covers it. Reject the pattern row or remove the normalization rule first.',
      };
      const result = await run(
        'connections',
        'reject',
        connection.id,
        ...reason
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        `Can't reject connection ${connection.id}.\n  Connect-src destination cannot be rejected because configured pattern "*.example.com" already covers it.`
      );
    });

    it('says the outcome is unknown after a server error', async () => {
      rejectStatus = 500;
      rejectError = { code: 'internal_server_error', message: 'Oops' };
      const result = await rejectScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'unknown_outcome',
        message:
          "Can't confirm whether rejecting script https://cdn.example.com/tracker.js finished. The API returned an error (500).",
        retryable: false,
        data: { remote: 'unknown' },
      });
    });

    it('reports a missing permission', async () => {
      rejectStatus = 403;
      rejectError = { code: 'forbidden', message: 'Not authorized' };
      const result = await rejectScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'permission_denied',
        message: "Couldn't reject script https://cdn.example.com/tracker.js.",
      });
    });

    it("tells a project that isn't Priority how to become one", async () => {
      rejectStatus = 402;
      rejectError = {
        code: 'payment_required',
        message: 'Page Integrity requires a Priority project',
      };
      const result = await rejectScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'plan_upgrade_required',
        userActionRequired: true,
        next: [
          {
            command: 'vercel project buy priority schedules-test --scope acme',
          },
        ],
      });
    });
  });

  it('records the command and its options without their values', async () => {
    client.telemetryEventStore.reset();
    await rejectHeader('--hash', 'sha256:approved', '--message', 'Too loose');
    const events = client.telemetryEventStore.readonlyEvents;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'subcommand:headers',
          value: 'headers',
        }),
        expect.objectContaining({ key: 'subcommand:reject', value: 'reject' }),
        expect.objectContaining({ key: 'option:message', value: '[REDACTED]' }),
        expect.objectContaining({ key: 'option:hash', value: '[REDACTED]' }),
      ])
    );
    expect(JSON.stringify(events)).not.toContain('Too loose');
    expect(JSON.stringify(events)).not.toContain('subcommand:approve');
  });

  it.each([
    ['scripts', undefined],
    ['headers', '--hash <HASH>'],
    ['connections', undefined],
  ])('documents %s reject', (name, option) => {
    const command: Command = pageIntegrityCommand;
    const group = command.subcommands?.find(
      subcommand => subcommand.name === name
    );
    const reject = group?.subcommands?.find(
      subcommand => subcommand.name === 'reject'
    );
    expect(reject).toBeDefined();
    const rendered = help(reject!, {
      columns: 120,
      parent: group,
      stream: { isTTY: false },
    });
    expect(rendered).toContain(
      `vercel page-integrity ${name} reject <${name.slice(0, -1)}> [options]`
    );
    expect(rendered).toContain('--message <TEXT>');
    if (option) expect(rendered).toContain(option);
    expect(rendered).not.toContain('--production');
    expect(rendered).toContain('-p, --project');
  });
});
