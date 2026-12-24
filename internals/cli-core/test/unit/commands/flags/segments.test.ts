import { describe, expect, it, beforeEach, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import flags from '../../../../src/commands/flags';
import {
  removeProjectLink,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { defaultSegments, useFlags } from '../../../mocks/flags';
import type { Segment } from '../../../../src/util/flags/types';
import { formatFlagConditionComparatorList } from '../../../../src/util/flags/comparators';
import { TIMESTAMP_IDENTIFY_HELP } from '../../../../src/util/flags/attribute-types';

function expectHelpOutputToListRuleOperators(output: string) {
  expect(output.replace(/\s+/g, ' ')).toContain(
    `Valid operators: ${formatFlagConditionComparatorList()}`
  );
}

describe('flags segments', () => {
  let segmentsList: Segment[];
  const confirmMock = vi.fn();

  beforeEach(() => {
    segmentsList = JSON.parse(JSON.stringify(defaultSegments)) as Segment[];
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    useFlags(undefined, undefined, undefined, segmentsList);
    const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.cwd = cwd;
    client.stdin.isTTY = false;
    client.input.confirm = confirmMock;
    confirmMock.mockReset();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('flags', 'segments', '--help');

      await expect(flags(client)).resolves.toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:segments',
          value: 'segments',
        },
        {
          key: 'flag:help',
          value: 'flags segments',
        },
      ]);
    });

    it('shows rule operators in create help', async () => {
      client.setArgv('flags', 'segments', 'create', '--help');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      const helpOutput = client.stderr.getFullOutput();
      expectHelpOutputToListRuleOperators(helpOutput);
      expect(helpOutput.replace(/\s+/g, ' ')).toContain(
        TIMESTAMP_IDENTIFY_HELP
      );
    });

    it('shows rule operators in update help', async () => {
      client.setArgv('flags', 'segments', 'update', '--help');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expectHelpOutputToListRuleOperators(client.stderr.getFullOutput());
    });
  });

  it('errors when invoked without subcommand', async () => {
    client.setArgv('flags', 'segments');

    await expect(flags(client)).resolves.toBe(2);
  });

  describe('ls', () => {
    it('lists segments as JSON', async () => {
      client.setArgv('flags', 'segments', 'ls', '--json');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.segments).toHaveLength(2);
      expect(parsed.segments[0]).toHaveProperty('slug');
      expect(parsed.segments[0]).toHaveProperty('data');
    });

    it('lists segments with --project when the cwd is not linked', async () => {
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      removeProjectLink(cwd);
      client.cwd = cwd;

      client.setArgv(
        'flags',
        'segments',
        'ls',
        '--project',
        'vercel-flags-test',
        '--json'
      );
      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).segments).toHaveLength(
        2
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:segments', value: 'segments' },
        { key: 'subcommand:ls', value: 'ls' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('tracks `ls` subcommand', async () => {
      client.setArgv('flags', 'segments', 'ls');

      await flags(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:segments',
          value: 'segments',
        },
        {
          key: 'subcommand:ls',
          value: 'ls',
        },
      ]);
    });
  });

  describe('inspect', () => {
    it('prints segment rule IDs', async () => {
      client.setArgv('flags', 'segments', 'inspect', 'beta-users');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain('Rule ID:');
      expect(client.stderr.getFullOutput()).toContain('rule_plan');
    });

    it('prints the segment dashboard URL', async () => {
      client.setArgv('flags', 'segments', 'inspect', 'beta-users');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        /https:\/\/vercel\.com\/[^/\s]+\/vercel-flags-test\/flags\/segments\/beta-users/
      );
    });

    it('prints segment JSON', async () => {
      client.setArgv('flags', 'segments', 'inspect', 'beta-users', '--json');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.segment.slug).toEqual('beta-users');
      expect(parsed.url).toMatch(
        /^https:\/\/vercel\.com\/[^/]+\/vercel-flags-test\/flags\/segments\/beta-users$/
      );
      expect(parsed.segment.data.include.user.id[0]).toMatchObject({
        value: 'user_123',
        note: 'founder',
      });
    });
  });

  describe('create', () => {
    it('sets the description with -d after the slug', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'enterprise-users',
        '--label',
        'Enterprise users',
        '-d',
        'Paying teams'
      );

      expect(await flags(client)).toEqual(0);
      expect(segmentsList[2]).toMatchObject({
        slug: 'enterprise-users',
        description: 'Paying teams',
      });
      expect(client.stderr.getFullOutput()).toContain(
        '! -d is deprecated. Use --description.'
      );
    });

    it('creates a segment with include values and rules', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'enterprise-users',
        '--label',
        'Enterprise users',
        '--add',
        'include:user.id=user_789|manual add',
        '--add',
        'rule:user.plan:eq:enterprise'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList).toHaveLength(3);
      expect(segmentsList[2]).toMatchObject({
        slug: 'enterprise-users',
        label: 'Enterprise users',
        hint: 'Enterprise users',
        data: {
          include: {
            user: {
              id: [{ value: 'user_789', note: 'manual add' }],
            },
          },
        },
      });
      expect(segmentsList[2].data.rules?.[0].conditions[0]).toMatchObject({
        lhs: { type: 'entity', kind: 'user', attribute: 'plan' },
        cmp: 'eq',
        rhs: 'enterprise',
      });
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        /https:\/\/vercel\.com\/[^/\s]+\/vercel-flags-test\/flags\/segments\/enterprise-users/
      );
    });

    it('creates a segment from full data JSON', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'staff-allowlist',
        '--label',
        'Staff allowlist',
        '--data',
        '{"rules":[],"include":{"user":{"email":[{"value":"me@company.com"}]}},"exclude":{}}',
        '--json'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.segment.slug).toEqual('staff-allowlist');
      expect(parsed.url).toMatch(
        /^https:\/\/vercel\.com\/[^/]+\/vercel-flags-test\/flags\/segments\/staff-allowlist$/
      );
      expect(parsed.segment.data.include.user.email[0]).toMatchObject({
        value: 'me@company.com',
      });
    });

    it('normalizes contains aliases to the API comparator id', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'non-gmail-users',
        '--label',
        'Non Gmail users',
        '--add',
        'rule:user.email:not-contains:gmail.com'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList[2].data.rules?.[0].conditions[0]).toMatchObject({
        lhs: { type: 'entity', kind: 'user', attribute: 'email' },
        cmp: '!contains',
        rhs: 'gmail.com',
      });
    });

    it('writes Timestamp conditions as numeric epoch milliseconds', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'early-adopters',
        '--add',
        'rule:user.signupAt:before:2026-04-16T09:00:00.000Z'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList[2].data.rules?.[0].conditions[0]).toMatchObject({
        lhs: { type: 'entity', kind: 'user', attribute: 'signupAt' },
        cmp: 'lt',
        rhs: Date.parse('2026-04-16T09:00:00.000Z'),
      });
    });

    it.each([
      '1776297600',
      '2026',
    ])('rejects Timestamp segment rule value %s', async value => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'early-adopters',
        '--add',
        `rule:user.signupAt:before:${value}`
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'milliseconds, not seconds or years'
      );
      expect(segmentsList.map(segment => segment.slug)).toEqual([
        'beta-users',
        'staff',
      ]);
    });

    it('lists valid operators when a rule operator is invalid', async () => {
      client.setArgv(
        'flags',
        'segments',
        'create',
        'invalid-rule',
        '--label',
        'Invalid rule',
        '--add',
        'rule:user.plan:near:pro'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Invalid segment rule operator "near"'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Valid operators: eq, !eq, oneOf, !oneOf'
      );
      expect(segmentsList.map(segment => segment.slug)).toEqual([
        'beta-users',
        'staff',
      ]);
    });
  });

  describe('update', () => {
    it('sets the description with -d after the segment', async () => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '-d',
        'Early access'
      );

      expect(await flags(client)).toEqual(0);
      expect(segmentsList[0].description).toBe('Early access');
    });

    it('prints the updated segment and its dashboard URL as JSON', async () => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '-d',
        'Early access',
        '--json'
      );

      expect(await flags(client)).toEqual(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.segment.description).toBe('Early access');
      expect(parsed.url).toMatch(
        /^https:\/\/vercel\.com\/[^/]+\/vercel-flags-test\/flags\/segments\/beta-users$/
      );
    });

    it('adds and removes values with operations', async () => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '--add',
        'include:user.id=user_456',
        '--remove',
        'include:user.id=user_123'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList[0].data.include?.user.id).toMatchObject([
        { value: 'user_456' },
      ]);
    });

    it('adds and removes rules while preserving existing include and exclude data', async () => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '--add',
        'rule:user.email:ends-with:@company.com',
        '--add',
        'rule:user.country:eq:US',
        '--remove',
        'rule:user.plan:eq:pro'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList[0].data.include?.user.id[0]).toMatchObject({
        value: 'user_123',
      });
      expect(segmentsList[0].data.rules).toHaveLength(2);
      expect(
        segmentsList[0].data.rules?.map(rule => rule.conditions[0])
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            lhs: { type: 'entity', kind: 'user', attribute: 'country' },
            cmp: 'eq',
            rhs: 'US',
          }),
          expect.objectContaining({
            lhs: { type: 'entity', kind: 'user', attribute: 'email' },
            cmp: 'endsWith',
            rhs: '@company.com',
          }),
        ])
      );
    });

    it('removes list-style rules stored by the API', async () => {
      segmentsList[0].data.rules = [
        ...(segmentsList[0].data.rules ?? []),
        {
          id: 'rule_plan_list',
          conditions: [
            {
              lhs: { type: 'entity', kind: 'user', attribute: 'plan' },
              cmp: 'oneOf',
              rhs: {
                type: 'list',
                items: [{ value: 'pro' }, { value: 'enterprise' }],
              },
            },
          ],
          outcome: { type: 'all' },
        },
      ];

      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '--remove',
        'rule:user.plan:in:pro,enterprise'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList[0].data.rules).toHaveLength(1);
      expect(segmentsList[0].data.rules?.[0].id).toEqual('rule_plan');
    });

    it('errors when removing a rule ID that does not exist', async () => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '--remove',
        'rule:missing_rule'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Segment rule "missing_rule" does not exist.'
      );
      expect(segmentsList[0].data.rules?.map(rule => rule.id)).toEqual([
        'rule_plan',
      ]);
    });

    it.each([
      'include',
      'exclude',
    ])('errors when removing a %s value that does not exist', async field => {
      client.setArgv(
        'flags',
        'segments',
        'update',
        'beta-users',
        '--remove',
        `${field}:user.id=neverexisted`
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        `Segment ${field} value "user.id=neverexisted" does not exist.`
      );
      expect(segmentsList[0].data.include?.user.id).toMatchObject([
        { value: 'user_123', note: 'founder' },
      ]);
      expect(segmentsList[0].data.exclude).toEqual({});
    });
  });

  describe('rm', () => {
    it('needs approval without a terminal, with exit 2 as before', async () => {
      client.setArgv('flags', 'segments', 'rm', 'staff');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't delete segment staff without approval.");
      expect(stderr).toContain('--confirm-name staff');
      expect(confirmMock).not.toHaveBeenCalled();
      expect(segmentsList.map(segment => segment.slug)).toEqual([
        'beta-users',
        'staff',
      ]);
    });

    it('preserves segment deletion recovery arguments in JSON', async () => {
      const args = [
        'flags',
        'segments',
        'delete',
        'staff',
        '--project',
        'vercel-flags-test',
        '--json',
      ];
      client.setArgv(...args, '--token', 'secret-token');

      expect(await flags(client)).toBe(2);
      const stderr = client.stderr.getFullOutput();
      const result = JSON.parse(stderr);
      expect(result).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
      });
      expect(result.next[0].argv).toEqual([
        'vercel',
        ...args,
        '--confirm-name',
        'staff',
      ]);
      expect(result.next[0].command).toBe(
        'vercel flags segments delete staff --project vercel-flags-test --json --confirm-name staff'
      );
      expect(stderr).not.toContain('secret-token');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(confirmMock).not.toHaveBeenCalled();
      expect(segmentsList).toHaveLength(2);
    });

    it('deletes a segment with --yes', async () => {
      client.setArgv('flags', 'segments', 'rm', 'staff', '--yes');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(segmentsList.map(segment => segment.slug)).toEqual(['beta-users']);
    });

    it.each([
      ['delete', false],
      ['del', false],
      ['remove', true],
    ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
      client.setArgv(
        'flags',
        'segments',
        name,
        'staff',
        '--confirm-name',
        'staff'
      );

      expect(await flags(client)).toEqual(0);
      const warning =
        '`vercel flags segments remove` is deprecated. Use `vercel flags segments delete`.';
      if (deprecated) {
        expect(client.stderr.getFullOutput()).toContain(warning);
      } else {
        expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      }
    });

    it('keeps the `error` document and exit 1 for --non-interactive on a terminal', async () => {
      client.stdin.isTTY = true;
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'segments',
        'delete',
        'staff',
        '--non-interactive'
      );

      expect(await flags(client)).toEqual(1);
      expect(confirmMock).not.toHaveBeenCalled();
      expect(segmentsList).toHaveLength(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel flags segments delete staff --non-interactive --confirm-name staff',
          },
        ],
      });
    });

    it('asks a person y/N, and deletes nothing when they answer no', async () => {
      client.stdin.isTTY = true;
      confirmMock.mockResolvedValue(false);
      client.setArgv('flags', 'segments', 'delete', 'staff');

      expect(await flags(client)).toEqual(0);
      expect(confirmMock).toHaveBeenCalledWith('Delete segment staff?', false);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Deletes segment staff from project');
      expect(stderr).toContain('This cannot be undone.');
      expect(segmentsList).toHaveLength(2);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.setArgv('flags', 'segments', 'delete', 'staff', '--yes');

      expect(await flags(client)).toEqual(0);
      expect(segmentsList.map(segment => segment.slug)).toEqual(['beta-users']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name staff.'
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async extra => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('flags', 'segments', 'delete', 'staff', ...extra);

      expect(await flags(client)).toEqual(2);
      expect(segmentsList).toHaveLength(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'segment',
          target: 'staff',
          effects: [
            expect.stringContaining('Deletes segment staff from project'),
            'This cannot be undone.',
          ],
        },
        next: [
          {
            command: 'vercel flags segments delete staff --confirm-name staff',
          },
        ],
      });
    });

    it('deletes for an agent with --confirm-name, naming the slug', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      // Given by ID: the approval still names the slug it resolved to.
      client.setArgv(
        'flags',
        'segments',
        'delete',
        'seg_staff456',
        '--confirm-name',
        'staff'
      );

      expect(await flags(client)).toEqual(0);
      expect(segmentsList.map(segment => segment.slug)).toEqual(['beta-users']);
    });

    it('deletes nothing when --confirm-name names another segment', async () => {
      client.setArgv(
        'flags',
        'segments',
        'delete',
        'staff',
        '--confirm-name',
        'beta-users'
      );

      expect(await flags(client)).toEqual(2);
      expect(segmentsList).toHaveLength(2);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "beta-users", not the segment slug "staff". Nothing was changed.'
      );
    });

    it('shows API reference details when deleting an in-use segment', async () => {
      segmentsList[0].usedBySegments = ['staff'];
      client.setArgv('flags', 'segments', 'rm', 'beta-users', '--yes');

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Segment beta-users is still in use and can't be deleted."
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Used by feature flags: my-feature'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Used by segments: Staff (staff)'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Run `vercel flags inspect my-feature` to inspect one reference'
      );
      expect(segmentsList.map(segment => segment.slug)).toEqual([
        'beta-users',
        'staff',
      ]);
    });

    it('quotes stored slugs in the SEGMENT_IN_USE recovery commands', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never) as unknown as {
        mockRestore: () => void;
      };
      try {
        const targetSlug = 'beta-users; echo pwned';
        segmentsList[0].slug = targetSlug;
        segmentsList[0].usedByFlags = [];
        segmentsList[0].usedBySegments = ['seg_evil'];
        segmentsList.push({
          ...segmentsList[1],
          id: 'seg_evil',
          slug: 'staff; echo pwned',
          label: 'Evil',
          usedByFlags: [],
          usedBySegments: [],
        });
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'segments',
          'delete',
          targetSlug,
          '--confirm-name',
          targetSlug
        );

        const exitCode = await flags(client);

        expect(exitCode).toEqual(1);
        const payload = JSON.parse(client.stdout.getFullOutput());
        const inspect = payload.next.find(
          (entry: { when: string }) =>
            entry.when === 'inspect one reference that still uses the segment'
        );
        expect(inspect.command).toBe(
          "vercel flags segments inspect 'staff; echo pwned'"
        );
        const retry = payload.next.find(
          (entry: { when: string }) =>
            entry.when === 'retry after removing all references'
        );
        expect(retry.command).toBe(
          "vercel flags segments delete 'beta-users; echo pwned'"
        );
      } finally {
        exitSpy.mockRestore();
      }
    });
  });
});
