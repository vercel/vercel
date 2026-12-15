import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import {
  collectionSubcommand,
  pageIntegrityCommand,
} from '../../../../src/commands/page-integrity/command';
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
import { type Team, useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { PromptCanceledError } from '../../../../src/util/input/prompt-cancellation';

const base = '/v1/security/page-integrity';
const target = { teamId: 'team_dummy', projectId: 'schedules-test-project' };
const now = Date.UTC(2026, 10, 3, 16, 40);

// What a suggested command adds once the project is resolved: the project and
// its team, whether or not they were typed.
const pinned = '--project schedules-test --scope acme';

const script: PageIntegrityScriptResource = {
  id: 'https://js.stripe.com/v3/',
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
const approvedScript: PageIntegrityScriptResource = {
  ...script,
  status: 'approved',
  justification: 'Stripe Elements on checkout',
  modifiedBy: 'user_jane',
  modifiedAt: now,
  approvalScope: 'all',
};
const connection: PageIntegrityConnectSrcResource = {
  id: 'https://api.example.com/v1/events',
  kind: 'connectSrc',
  status: 'pending',
  justification: null,
  modifiedBy: null,
  modifiedAt: null,
  firstSeen: now,
  lastSeen: now,
  source: 'csp-report',
  seenInProduction: true,
  seenInPreview: true,
};
const pendingValue = {
  hash: 'sha256:9c6bbc2ef5d2aaaa',
  value: "default-src 'self' https://js.stripe.com",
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
let team: Team;
let config: Record<string, unknown>;
let resources: unknown[];
let resourceQueries: Record<string, unknown>[];
let approvals: { query: Record<string, unknown>; body: any }[];
let approveStatus: number;
let approveError: { code: string; message: string };
/** What the inventory request answers instead of the resources, when set. */
let inventoryError: { status: number; code: string; message: string } | null;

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

const approveScript = (...args: string[]) =>
  run('scripts', 'approve', script.id, ...args);
const approveHeader = (...args: string[]) =>
  run('headers', 'approve', header.id, ...args);
const reason = ['--message', 'Stripe Elements on checkout'];

describe('page-integrity approve', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    client.stdout.isTTY = true;
    client.stdin.isTTY = true;
    config = {
      enabled: true,
      mode: 'report-only',
      enforcementScope: 'all',
      enforcePercentage: 0,
      enabledForPaths: [{ match: 'equals', value: '/checkout' }],
    };
    resources = [script, connection, header];
    resourceQueries = [];
    approvals = [];
    approveStatus = 200;
    approveError = { code: 'conflict', message: 'Refused' };
    inventoryError = null;
    useUser();
    // A slug to expect in suggested commands. The mock's default is random.
    team = useTeam(target.teamId);
    team.slug = 'acme';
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
      if (inventoryError) {
        const { status, ...error } = inventoryError;
        res.status(status).json({ error });
        return;
      }
      const items = resources.filter(
        (item: any) => item.kind === req.query.kind
      );
      res.json({ items, pagination: { next: null } });
    });
    client.scenario.post(`${base}/resources/approve`, (req, res) => {
      approvals.push({ query: { ...req.query }, body: req.body });
      if (approveStatus !== 200) {
        res.status(approveStatus).json({ error: approveError });
        return;
      }
      const { kind, id, justification, hash, scope } = req.body;
      res.json({
        id,
        kind,
        status: 'approved',
        justification,
        modifiedBy: 'user_jane',
        modifier: { type: 'user', id: 'user_jane', name: 'jane' },
        ...(kind === 'header' ? { hash } : { approvalScope: scope ?? 'all' }),
        ...(kind === 'connectSrc' && { allowlistScope: 'url' }),
      });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('scripts and connections', () => {
    it('approves a script for all environments with its justification', async () => {
      const result = await approveScript(...reason);
      expect(result.code).toBe(0);
      expect(approvals).toEqual([
        {
          query: target,
          body: {
            kind: 'script',
            id: script.id,
            justification: 'Stripe Elements on checkout',
          },
        },
      ]);
      expect(result.stderr).toContain(
        '  Project         acme/schedules-test\n\n'
      );
      // The team and project show before the decision is sent.
      expect(result.stderr.indexOf('  Project ')).toBeLessThan(
        result.stderr.indexOf('Approving script…')
      );
      expect(result.stderr).toContain(
        `✓ Approved        https://js.stripe.com/v3/
  Environments    All
  Justification   "Stripe Elements on checkout"
`
      );
      expect(result.stdout).toBe('');
    });

    it('approves a connection', async () => {
      const result = await run(
        'connections',
        'approve',
        connection.id,
        ...reason
      );
      expect(result.code).toBe(0);
      expect(approvals[0].body).toEqual({
        kind: 'connectSrc',
        id: connection.id,
        justification: 'Stripe Elements on checkout',
      });
      expect(result.stderr).toContain(`✓ Approved        ${connection.id}\n`);
    });

    it('approves for non-production environments only with --no-production', async () => {
      const result = await approveScript(...reason, '--no-production');
      expect(approvals[0].body.scope).toBe('preview');
      expect(result.stderr).toContain(
        '  Environments    Non-production only\n'
      );
      expect(result.stderr).not.toContain('Blocking is on');
    });

    it('trims the justification', async () => {
      await approveScript('--message', '  Stripe  ');
      expect(approvals[0].body.justification).toBe('Stripe');
    });

    it('returns the approval as JSON', async () => {
      const result = await approveScript(...reason, '--json');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        script: {
          id: script.id,
          kind: 'script',
          status: 'approved',
          approvalScope: 'all',
          justification: 'Stripe Elements on checkout',
          modifiedBy: 'user_jane',
        },
        outcome: 'approved',
        next: [
          {
            command: `vercel page-integrity scripts inspect https://js.stripe.com/v3/ ${pinned}`,
            when: 'Inspect the script',
          },
        ],
      });
      // The receipt and the spinner are for people.
      expect(result.stderr).not.toMatch(/Approv|Justification/);
    });

    describe('the suggested command', () => {
      const inspect =
        'vercel page-integrity scripts inspect https://js.stripe.com/v3/';
      const suggested = async (...args: string[]) =>
        JSON.parse((await approveScript(...reason, '--json', ...args)).stdout)
          .next[0].command;

      it('names the project and its team when the link implied them', async () => {
        expect(await suggested()).toBe(`${inspect} ${pinned}`);
      });

      it('names them once when they were typed, and keeps other global options', async () => {
        client.config.currentTeam = target.teamId;
        expect(
          await suggested(
            '--project',
            'schedules-test',
            '--scope',
            target.teamId,
            '--non-interactive'
          )
        ).toBe(`${inspect} ${pinned} --non-interactive`);
      });

      it('is a command that its own parser accepts', async () => {
        const parse = (command: string, name: 'inspect' | 'approve') =>
          parseArguments(
            command.split(' ').slice(1),
            getFlagsSpecification(collectionSubcommand('headers', name).options)
          );
        expect(parse(await suggested(), 'inspect').flags).toMatchObject({
          '--project': 'schedules-test',
          '--scope': 'acme',
        });

        resources = [
          {
            ...header,
            pending: [pendingValue, { ...pendingValue, hash: 'sha256:second' }],
          },
        ];
        const several = await approveHeader(
          '--message',
          'Allow Stripe',
          '--json'
        );
        const { args, flags } = parse(
          JSON.parse(several.stdout).next[0].command,
          'approve'
        );
        expect(args).toEqual([
          'page-integrity',
          'headers',
          'approve',
          'content-security-policy',
        ]);
        expect(flags).toMatchObject({
          '--hash': '<HASH>',
          '--message': '<TEXT>',
          '--project': 'schedules-test',
          '--scope': 'acme',
        });
      });

      it('uses the IDs when a name is not a plain identifier', async () => {
        team.slug = 'acme; rm -rf';
        expect(await suggested()).toBe(
          `${inspect} --project schedules-test --scope ${target.teamId}`
        );
      });
    });

    it("sends the linked project's team when another team is selected", async () => {
      client.config.currentTeam = 'team_other';
      const result = await approveScript(...reason);
      expect(result.code).toBe(0);
      expect(resourceQueries[0]).toMatchObject(target);
      expect(approvals[0].query).toEqual(target);
    });

    it('prints the URL on stdout when piped', async () => {
      client.stdout.isTTY = false;
      const result = await approveScript(...reason);
      expect(result.stdout).toBe(`${script.id}\n`);
    });

    it('leaves an approved script alone', async () => {
      resources = [approvedScript];
      const result = await approveScript(...reason);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        '  https://js.stripe.com/v3/ is already approved for all environments.\n'
      );
      expect(result.stderr).not.toContain('✓');
      expect(approvals).toEqual([]);
    });

    it('reports an approved script as unchanged in JSON', async () => {
      resources = [approvedScript];
      const result = await approveScript(...reason, '--json');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        script: {
          id: script.id,
          kind: 'script',
          status: 'approved',
          approvalScope: 'all',
          justification: 'Stripe Elements on checkout',
          modifiedBy: 'user_jane',
        },
        outcome: 'unchanged',
      });
      expect(approvals).toEqual([]);
    });

    it('says how to widen a non-production approval', async () => {
      resources = [{ ...approvedScript, approvalScope: 'preview' }];
      const result = await approveScript(...reason);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        'is already approved for non-production environments only. Pass --production to approve this script for all environments.'
      );
      expect(approvals).toEqual([]);
    });

    it('widens a non-production approval with --production', async () => {
      resources = [{ ...approvedScript, approvalScope: 'preview' }];
      const result = await approveScript(...reason, '--production');
      expect(result.code).toBe(0);
      expect(approvals[0].body.scope).toBe('all');
      expect(result.stderr).toContain('  Environments    All\n');
    });

    it('treats an approval with no saved scope as all environments', async () => {
      resources = [{ ...approvedScript, approvalScope: null }];
      const result = await approveScript(...reason, '--production');
      expect(result.code).toBe(0);
      expect(approvals).toEqual([]);
    });

    describe('narrowing an approval to non-production', () => {
      beforeEach(() => {
        resources = [approvedScript];
      });

      it('warns when Production blocks what is not approved', async () => {
        config = { ...config, mode: 'enforce', enforcePercentage: 50 };
        const result = await approveScript(...reason, '--no-production');
        expect(result.code).toBe(0);
        expect(approvals[0].body.scope).toBe('preview');
        expect(result.stderr).toContain(
          '! Blocking is on in Production, so this script is now blocked there. Approve it with --production to allow it again.\n'
        );
      });

      it('puts the warning in the JSON result', async () => {
        config = { ...config, mode: 'enforce', enforcePercentage: 100 };
        const result = await approveScript(
          ...reason,
          '--no-production',
          '--json'
        );
        expect(JSON.parse(result.stdout)).toMatchObject({
          outcome: 'approved',
          warnings: [
            {
              reason: 'page_integrity_production_blocked',
              message: expect.stringContaining('Blocking is on in Production'),
            },
          ],
        });
        expect(result.stderr).not.toContain('Blocking is on');
      });

      it.each([
        ['blocking is off', { mode: 'report-only', enforcePercentage: 0 }],
        [
          'blocking covers non-production only',
          {
            mode: 'enforce',
            enforcePercentage: 100,
            enforcementScope: 'preview',
          },
        ],
      ])('does not warn when %s', async (_name, overrides) => {
        config = { ...config, ...overrides };
        const result = await approveScript(
          ...reason,
          '--no-production',
          '--json'
        );
        expect(JSON.parse(result.stdout)).not.toHaveProperty('warnings');
      });
    });
  });

  describe('headers', () => {
    it('approves the value that --hash names', async () => {
      const result = await approveHeader(
        '--hash',
        pendingValue.hash,
        '--message',
        'Allow Stripe'
      );
      expect(result.code).toBe(0);
      expect(approvals).toEqual([
        {
          query: target,
          body: {
            kind: 'header',
            id: header.id,
            hash: pendingValue.hash,
            justification: 'Allow Stripe',
          },
        },
      ]);
      expect(result.stderr).toContain(
        `✓ Approved        content-security-policy
  Value           default-src 'self' https://js.stripe.com
  Hash            sha256:9c6bbc2ef5d2aaaa
  Justification   "Allow Stripe"
`
      );
      expect(result.stderr).not.toContain('Environments');
    });

    it('returns the header value as JSON, with the same fields every time', async () => {
      const result = await approveHeader(
        '--hash',
        pendingValue.hash,
        '--message',
        'Allow Stripe',
        '--json'
      );
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).header).toEqual({
        id: header.id,
        kind: 'header',
        status: 'approved',
        hash: pendingValue.hash,
        value: pendingValue.value,
        justification: 'Allow Stripe',
        modifiedBy: 'user_jane',
      });
    });

    describe('without --hash', () => {
      // A value can appear after anyone last looked. Only a terminal that
      // shows it before asking for the justification may pick it.
      it('approves the one value that needs review after showing it', async () => {
        const text = vi
          .spyOn(client.input, 'text')
          .mockResolvedValue('Allow Stripe');
        const result = await approveHeader();
        expect(result.code).toBe(0);
        expect(text).toHaveBeenCalledOnce();
        expect(approvals[0].body).toMatchObject({ hash: pendingValue.hash });
      });

      it("won't pick it with --message, since nothing shows it first", async () => {
        const result = await approveHeader('--message', 'Allow Stripe');
        expect(result.code).toBe(2);
        expect(result.stderr).toContain(
          `Can't approve header content-security-policy without --hash. 1 value needs review.
  sha256:9c6bbc2ef5d2aaaa  default-src 'self' https://js.stripe.com
`
        );
        expect(result.stderr).toContain(
          `vercel page-integrity headers approve content-security-policy --hash sha256:9c6bbc2ef5d2aaaa --message <TEXT> ${pinned}`
        );
        expect(approvals).toEqual([]);
      });

      it('gives the value and its exact command in JSON', async () => {
        const result = await approveHeader(
          '--message',
          'Allow Stripe',
          '--json'
        );
        expect(result.code).toBe(2);
        expect(JSON.parse(result.stdout)).toMatchObject({
          status: 'action_required',
          reason: 'missing_arguments',
          data: {
            values: [{ hash: pendingValue.hash, value: pendingValue.value }],
          },
          next: [
            {
              command: `vercel page-integrity headers approve content-security-policy --hash sha256:9c6bbc2ef5d2aaaa --message <TEXT> ${pinned}`,
              when: 'Approve this value, after checking it in data.values',
            },
          ],
        });
        expect(approvals).toEqual([]);
      });

      it('asks for --message and --hash together before any request when it cannot prompt', async () => {
        client.nonInteractive = true;
        try {
          const result = await approveHeader('--json');
          expect(result.code).toBe(2);
          expect(JSON.parse(result.stdout)).toMatchObject({
            reason: 'missing_arguments',
            message:
              "Can't approve header content-security-policy without a justification in non-interactive mode. Pass --message and --hash.",
            next: [
              {
                command:
                  'vercel page-integrity headers approve content-security-policy --hash <HASH> --message <TEXT>',
              },
            ],
          });
          expect(resourceQueries).toEqual([]);
        } finally {
          client.nonInteractive = false;
        }
      });

      it('keeps a hash that is not a plain hash out of the command', async () => {
        resources = [
          {
            ...header,
            pending: [{ ...pendingValue, hash: 'sha256:x; rm -rf' }],
          },
        ];
        const result = await approveHeader(
          '--message',
          'Allow Stripe',
          '--json'
        );
        expect(JSON.parse(result.stdout).next[0].command).toContain(
          '--hash <HASH>'
        );
      });
    });

    it('finds the header whatever the case of its name', async () => {
      const result = await run(
        'headers',
        'approve',
        'Content-Security-Policy',
        '--hash',
        pendingValue.hash,
        '--message',
        'Allow Stripe'
      );
      expect(result.code).toBe(0);
      expect(approvals[0].body.id).toBe('content-security-policy');
    });

    it('approves a rejected value named with --hash', async () => {
      const result = await approveHeader(
        '--hash',
        'sha256:absent',
        '--message',
        'The header is optional'
      );
      expect(result.code).toBe(0);
      expect(approvals[0].body.hash).toBe('sha256:absent');
      expect(result.stderr).toContain('  Value           (absent)\n');
    });

    it('leaves an approved value alone', async () => {
      const result = await approveHeader(
        '--hash',
        'sha256:approved',
        '--message',
        'Baseline',
        '--json'
      );
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        header: {
          id: header.id,
          kind: 'header',
          status: 'approved',
          hash: 'sha256:approved',
          value: "default-src 'self'",
          justification: null,
          modifiedBy: 'user_jane',
        },
        outcome: 'unchanged',
      });
      expect(approvals).toEqual([]);
    });

    it('does not match a hash by its prefix', async () => {
      const result = await approveHeader(
        '--hash',
        'sha256:9c6b',
        '--message',
        'Allow Stripe'
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(
        /Couldn.t find a value of header content-security-policy with hash sha256:9c6b in .+\/schedules-test\./
      );
      expect(result.stderr).toContain(
        "See the header's values:\n    vercel page-integrity headers inspect content-security-policy"
      );
      expect(approvals).toEqual([]);
    });

    it('asks for --hash when several values need review', async () => {
      resources = [
        {
          ...header,
          pending: [
            pendingValue,
            { ...pendingValue, hash: 'sha256:second', value: null },
          ],
        },
      ];
      const result = await approveHeader('--message', 'Allow Stripe');
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        `Can't approve header content-security-policy without --hash. 2 values need review.
  sha256:9c6bbc2ef5d2aaaa  default-src 'self' https://js.stripe.com
  sha256:second  (absent)

  Choose a value with --hash:
    vercel page-integrity headers approve content-security-policy --hash <HASH> --message <TEXT> ${pinned}
`
      );
      expect(approvals).toEqual([]);
    });

    it('lists every value that needs review in the JSON error', async () => {
      resources = [
        {
          ...header,
          pending: [pendingValue, { ...pendingValue, hash: 'sha256:second' }],
        },
      ];
      const result = await approveHeader('--message', 'Allow Stripe', '--json');
      expect(result.code).toBe(2);
      const error = JSON.parse(result.stdout);
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        data: {
          values: [
            { hash: pendingValue.hash, value: pendingValue.value },
            { hash: 'sha256:second', value: pendingValue.value },
          ],
        },
      });
      // The justification stays out of a command that's often logged.
      expect(error.next[0].command).not.toContain('Allow Stripe');
    });

    it('shows five of many values and where to see the rest', async () => {
      resources = [
        {
          ...header,
          pending: Array.from({ length: 7 }, (_, index) => ({
            ...pendingValue,
            hash: `sha256:${index}`,
          })),
        },
      ];
      const result = await approveHeader('--message', 'Allow Stripe');
      expect(result.stderr).toContain('  sha256:4  ');
      expect(result.stderr).not.toContain('  sha256:5  ');
      expect(result.stderr).toContain(
        `  and 2 more\n  vercel page-integrity headers inspect content-security-policy ${pinned}\n`
      );
    });

    it('changes nothing when no value needs review', async () => {
      resources = [{ ...header, pending: [] }];
      const result = await approveHeader('--message', 'Allow Stripe');
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        '  content-security-policy has no values that need review. Pass --hash to approve a rejected value.\n'
      );
      expect(approvals).toEqual([]);

      const json = await approveHeader('--message', 'Allow Stripe', '--json');
      expect(JSON.parse(json.stdout)).toEqual({
        header: {
          id: header.id,
          kind: 'header',
          status: null,
          hash: null,
          value: null,
          justification: null,
          modifiedBy: null,
        },
        outcome: 'unchanged',
        next: [expect.objectContaining({ when: 'Inspect the header' })],
      });
    });
  });

  describe('the justification', () => {
    it('asks for it in a terminal, after showing what it applies to', async () => {
      const running = approveHeader();
      await expect(client.stderr).toOutput('? Justification?');
      client.stdin.write('Allow Stripe\n');
      const result = await running;
      expect(result.code).toBe(0);
      expect(result.stderr).toMatch(
        / {2}Project {9}.+\/schedules-test\n {2}Value {11}default-src 'self' https:\/\/js\.stripe\.com\n/
      );
      expect(approvals[0].body.justification).toBe('Allow Stripe');
      expect(result.stderr).toContain('  Justification   "Allow Stripe"\n');
    });

    it.each([
      ['Escape', new PromptCanceledError()],
      ['Ctrl+C', new Error('User force closed the prompt with 0 null')],
    ])('exits 130 and sends nothing when %s cancels the prompt', async (_key, error) => {
      vi.spyOn(client.input, 'text').mockRejectedValue(error);
      const result = await approveScript();
      expect(result.code).toBe(130);
      expect(result.stderr).toContain('Canceled');
      expect(result.stderr).not.toContain('unexpected error');
      expect(result.stdout).toBe('');
      expect(approvals).toEqual([]);
    });

    it('does not ask about a script that is already approved', async () => {
      resources = [approvedScript];
      const result = await approveScript();
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain('Justification?');
    });

    it('needs --message when it cannot ask', async () => {
      client.stdin.isTTY = false;
      const result = await approveScript('--no-production');
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "Can't approve script https://js.stripe.com/v3/ without a justification in non-interactive mode. Pass --message."
      );
      expect(result.stderr).toContain(
        'Approve with a justification:\n    vercel page-integrity scripts approve https://js.stripe.com/v3/ --message <TEXT> --no-production'
      );
      expect(resourceQueries).toEqual([]);
      expect(approvals).toEqual([]);
    });

    describe('with --non-interactive on a terminal', () => {
      beforeEach(() => {
        client.nonInteractive = true;
      });

      afterEach(() => {
        client.nonInteractive = false;
      });

      it('does not ask, and changes nothing without --message', async () => {
        const result = await approveScript();
        expect(result.code).toBe(2);
        expect(result.stderr).not.toContain('Justification?');
        expect(result.stderr).toContain('Pass --message.');
        expect(approvals).toEqual([]);
      });

      it('approves with --message and prints the URL on stdout', async () => {
        const result = await approveScript(...reason);
        expect(result.code).toBe(0);
        expect(result.stderr).toContain('✓ Approved');
        expect(result.stdout).toBe(`${script.id}\n`);
        expect(approvals).toHaveLength(1);
      });
    });

    it('reports a missing --message as action_required with --json', async () => {
      const result = await approveHeader('--hash', 'sha256:absent', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        next: [
          {
            command:
              'vercel page-integrity headers approve content-security-policy --hash sha256:absent --message <TEXT>',
          },
        ],
      });
      expect(resourceQueries).toEqual([]);
    });

    it.each([
      [['--message', '   '], "--message can't be empty."],
      [
        ['--message', 'x'.repeat(1025)],
        '--message can be at most 1024 characters.',
      ],
    ])('rejects %j before any request', async (args, message) => {
      const result = await approveScript(...args, '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'invalid_arguments',
        message,
      });
      expect(resourceQueries).toEqual([]);
    });

    it('accepts 1024 characters, counted by code point', async () => {
      const result = await approveScript('--message', '🔒'.repeat(1024));
      expect(result.code).toBe(0);
    });
  });

  describe('usage errors', () => {
    it.each([
      [
        ['scripts', 'approve'],
        'missing_arguments',
        'A script URL is required.',
      ],
      [
        ['headers', 'approve', 'a', 'b'],
        'invalid_arguments',
        'Pass one header name.',
      ],
      [
        ['scripts', 'approve', script.id, '--production', '--no-production'],
        'invalid_arguments',
        "Can't use --production with --no-production.",
      ],
      [
        ['headers', 'approve', header.id, '--hash', ' '],
        'invalid_arguments',
        "--hash can't be empty.",
      ],
    ])('rejects %j with %s', async (args, reason, message) => {
      const result = await run(...args, '--message', 'ok', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: 'error',
        reason,
        message,
      });
      expect(resourceQueries).toEqual([]);
    });

    it.each([
      [['scripts', 'approve', script.id, '--hash', 'sha256:x'], 'scripts'],
      [['headers', 'approve', header.id, '--no-production'], 'headers'],
      [['connections', 'approve', connection.id, '--yes'], 'connections'],
    ])('points an option %j does not take to its help', async (args, name) => {
      const result = await run(...args, '--message', 'ok', '--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'invalid_arguments',
        next: [{ command: `vercel page-integrity ${name} approve --help` }],
      });
      expect(resourceQueries).toEqual([]);
    });

    // A missing value stops parsing before the command is routed.
    it.each([
      [['scripts', 'approve', script.id, '--message'], 'scripts approve'],
      [['headers', 'reject', header.id, '--hash'], 'headers reject'],
      [['script', 'ls', '--limit'], 'scripts list'],
      [['status', '--project'], 'status'],
      [['--project'], undefined],
    ])('points %j, an option with no value, to the help of its command', async (args, command) => {
      const result = await run('--json', ...args);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'invalid_arguments',
        next: [
          {
            command: `vercel page-integrity ${command ? `${command} ` : ''}--help`,
          },
        ],
      });
      expect(resourceQueries).toEqual([]);
    });
  });

  describe('failures', () => {
    it('points to list when the script is not in the inventory', async () => {
      resources = [];
      const result = await approveScript(...reason);
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(
        /Couldn.t find script https:\/\/js\.stripe\.com\/v3\/ in .+\/schedules-test\./
      );
      expect(result.stderr).toContain(
        `List scripts:\n    vercel page-integrity scripts list ${pinned}\n`
      );
      expect(approvals).toEqual([]);
    });

    it('does not approve a script whose URL only contains the one given', async () => {
      resources = [{ ...script, id: `${script.id}extra.js` }];
      const result = await approveScript(...reason);
      expect(result.code).toBe(1);
      expect(approvals).toEqual([]);
    });

    it("shows the API's reason when it refuses the approval", async () => {
      approveStatus = 409;
      approveError = {
        code: 'invalid_state',
        message:
          'First-party script is managed automatically and cannot be manually approved',
      };
      const result = await approveScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: 'error',
        reason: 'conflict',
        message: "Can't approve script https://js.stripe.com/v3/.",
        data: {
          apiMessage: expect.stringContaining('managed automatically'),
        },
      });
    });

    it('reports a resource that went away as not found', async () => {
      approveStatus = 404;
      approveError = {
        code: 'not_found',
        message: 'Pending observation not found. Reload and try again.',
      };
      const result = await approveHeader(
        '--hash',
        pendingValue.hash,
        '--message',
        'Allow Stripe'
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(
        /Couldn.t find header content-security-policy in .+\/schedules-test\.\n {2}Pending observation not found/
      );
    });

    it('says the outcome is unknown after a server error', async () => {
      approveStatus = 500;
      approveError = { code: 'internal_server_error', message: 'Oops' };
      const result = await approveScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'unknown_outcome',
        message:
          "Can't confirm whether approving script https://js.stripe.com/v3/ finished. The API returned an error (500).",
        retryable: false,
        data: { remote: 'unknown' },
        next: [
          {
            command: `vercel page-integrity scripts inspect https://js.stripe.com/v3/ ${pinned}`,
            when: 'Check its status',
          },
        ],
      });
    });

    it('reports a missing permission', async () => {
      approveStatus = 403;
      approveError = { code: 'forbidden', message: 'Not authorized' };
      const result = await approveScript(...reason, '--json');
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        reason: 'permission_denied',
        message: "Couldn't approve script https://js.stripe.com/v3/.",
      });
    });

    describe("a project that isn't Priority", () => {
      // The API answers 402 on every gated endpoint. The inventory is the
      // first one this command calls.
      const refusal = {
        code: 'payment_required',
        message: 'Page Integrity requires a Priority project',
      };
      const upgrade = {
        status: 'error',
        reason: 'plan_upgrade_required',
        message:
          "Page Integrity requires a Priority project. acme/schedules-test isn't one.",
        userActionRequired: true,
        retryable: false,
        next: [
          {
            command: 'vercel project buy priority schedules-test --scope acme',
          },
        ],
      };

      it('is told how to make it one, not that the API failed', async () => {
        inventoryError = { status: 402, ...refusal };
        const result = await approveScript(...reason, '--json');
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout)).toMatchObject(upgrade);
        expect(approvals).toEqual([]);

        const text = await approveScript(...reason);
        expect(text.stderr).toMatch(
          /Page Integrity requires a Priority project\. acme\/schedules-test isn't one\.[\s\S]*vercel project buy priority schedules-test --scope acme/
        );
      });

      it('is told the same when the decision itself is refused', async () => {
        approveStatus = 402;
        approveError = refusal;
        const result = await approveScript(...reason, '--json');
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout)).toMatchObject(upgrade);
      });

      it('keeps a 402 for any other reason as an API error', async () => {
        inventoryError = {
          status: 402,
          code: 'payment_required',
          message: 'The team has an unpaid invoice',
        };
        const result = await approveScript(...reason, '--json');
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout)).toMatchObject({
          reason: 'api_error',
          data: { apiMessage: 'The team has an unpaid invoice' },
        });
      });
    });

    it('leaves a thrown error to the entry point and turns prompts back on', async () => {
      vi.spyOn(client, 'fetch').mockRejectedValue(
        new TypeError('fetch failed')
      );
      await expect(approveScript(...reason, '--json')).rejects.toThrow(
        'fetch failed'
      );
      expect(client.nonInteractive).toBe(false);
    });

    it('strips control characters from the URL it prints', async () => {
      resources = [];
      const result = await run(
        'scripts',
        'approve',
        'https://evil.test/\u001b[2Ja.js',
        ...reason
      );
      expect(result.stderr).toContain('https://evil.test/a.js');
    });
  });

  it('records the command and its options without their values', async () => {
    client.telemetryEventStore.reset();
    await approveHeader('--hash', 'sha256:absent', '--message', 'Allow Stripe');
    await approveScript(...reason, '--no-production');
    const events = client.telemetryEventStore.readonlyEvents;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'subcommand:headers',
          value: 'headers',
        }),
        expect.objectContaining({
          key: 'subcommand:approve',
          value: 'approve',
        }),
        expect.objectContaining({ key: 'option:message', value: '[REDACTED]' }),
        expect.objectContaining({ key: 'option:hash', value: '[REDACTED]' }),
        expect.objectContaining({ key: 'flag:no-production', value: 'TRUE' }),
      ])
    );
    expect(JSON.stringify(events)).not.toContain('Allow Stripe');
  });

  it.each([
    ['scripts', '--no-production'],
    ['headers', '--hash <HASH>'],
    ['connections', '--no-production'],
  ])('documents %s approve', (name, option) => {
    const command: Command = pageIntegrityCommand;
    const group = command.subcommands?.find(
      subcommand => subcommand.name === name
    );
    const approve = group?.subcommands?.find(
      subcommand => subcommand.name === 'approve'
    );
    expect(approve).toBeDefined();
    const rendered = help(approve!, {
      columns: 120,
      parent: group,
      stream: { isTTY: false },
    });
    expect(rendered).toContain(
      `vercel page-integrity ${name} approve <${name.slice(0, -1)}> [options]`
    );
    expect(rendered).toContain('--message <TEXT>');
    expect(rendered).toContain(option);
    expect(rendered).toContain('-p, --project');
  });
});
