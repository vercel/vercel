import { describe, expect, it, beforeEach } from 'vitest';
import flags from '../../../../src/commands/flags';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { useFlags } from '../../../mocks/flags';
import type { Flag } from '../../../../src/util/flags/types';

// Helper to create fresh flag data for each test
function createTestFlags(): Flag[] {
  return [
    {
      id: 'flag_abc123',
      slug: 'my-feature',
      description: 'My awesome feature flag',
      kind: 'boolean',
      state: 'active',
      variants: [
        { id: 'off', value: false, label: 'Off' },
        { id: 'on', value: true, label: 'On' },
      ],
      environments: {
        production: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'off' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
        preview: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'on' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
        development: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'on' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
      },
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 3600000,
      createdBy: 'user_123',
      projectId: 'vercel-flags-test',
      ownerId: 'team_dummy',
      revision: 1,
      seed: 12345,
      typeName: 'flag',
    },
  ];
}

describe('flags rm', () => {
  let testFlags: Flag[];

  beforeEach(() => {
    testFlags = createTestFlags();
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    useFlags(testFlags);
    const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.cwd = cwd;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'flags';
      const subcommand = 'rm';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = flags(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('tracks `rm` subcommand', async () => {
    // Flag must be archived to be deleted
    testFlags[0].state = 'archived';

    client.setArgv('flags', 'rm', testFlags[0].slug, '--yes');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:delete',
        value: 'rm',
      },
      {
        key: 'argument:flag',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it.each([
    ['delete', false],
    ['del', false],
    ['remove', true],
  ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
    testFlags[0].state = 'archived';

    client.setArgv(
      'flags',
      name,
      testFlags[0].slug,
      '--confirm-name',
      testFlags[0].slug
    );
    expect(await flags(client)).toEqual(0);
    const warning =
      '`vercel flags remove` is deprecated. Use `vercel flags delete`.';
    if (deprecated) {
      expect(client.stderr.getFullOutput()).toContain(warning);
    } else {
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    }
  });

  it.each([
    'delete',
    'rm',
  ])('preserves %s recovery arguments in JSON', async command => {
    testFlags[0].state = 'archived';
    const args = [
      'flags',
      command,
      testFlags[0].slug,
      '--project',
      'vercel-flags-test',
      '--json',
    ];
    client.setArgv(...args, '-t', 'secret-token');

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
      testFlags[0].slug,
    ]);
    expect(result.next[0].command).toBe(
      `vercel flags ${command} ${testFlags[0].slug} --project vercel-flags-test --json --confirm-name ${testFlags[0].slug}`
    );
    expect(stderr).not.toContain('secret-token');
    expect(client.stdout.getFullOutput()).toBe('');
    expect(testFlags).toHaveLength(1);
  });

  it('needs approval without a terminal, with exit 2 as before', async () => {
    testFlags[0].state = 'archived';
    (client.stdin as any).isTTY = false;
    client.setArgv('flags', 'rm', testFlags[0].slug);

    const exitCode = await flags(client);

    expect(exitCode).toEqual(2);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't delete feature flag my-feature without approval."
    );
    expect(stderr).toContain('--confirm-name my-feature');
    expect(testFlags).toHaveLength(1);
  });

  describe('approval', () => {
    /** The JSON an agent gets on stdout when it's stopped. */
    const stopped = () => JSON.parse(client.stdout.getFullOutput());

    beforeEach(() => {
      testFlags[0].state = 'archived';
    });

    it('shows a person what it deletes, and exits 0 when they answer no', async () => {
      client.setArgv('flags', 'delete', 'my-feature');
      const exitCode = flags(client);

      await expect(client.stderr).toOutput('Delete feature flag my-feature?');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Deletes feature flag my-feature from project');
      expect(stderr).toContain('This cannot be undone.');
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(testFlags).toHaveLength(1);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      (client.stdin as any).isTTY = false;
      client.setArgv('flags', 'delete', 'my-feature', '--yes');

      expect(await flags(client)).toEqual(0);
      expect(testFlags).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-feature.'
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async extra => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('flags', 'delete', 'my-feature', ...extra);

      expect(await flags(client)).toEqual(2);
      expect(testFlags).toHaveLength(1);
      expect(stopped()).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'feature flag',
          target: 'my-feature',
          effects: [
            expect.stringContaining(
              'Deletes feature flag my-feature from project'
            ),
            'This cannot be undone.',
          ],
        },
        next: [
          {
            command: 'vercel flags delete my-feature --confirm-name my-feature',
          },
        ],
      });
    });

    it('deletes for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'delete',
        'my-feature',
        '--confirm-name',
        'my-feature'
      );

      expect(await flags(client)).toEqual(0);
      expect(testFlags).toHaveLength(0);
    });

    it('lists the deprecated --yes in the warnings of a JSON result', async () => {
      client.setArgv('flags', 'delete', 'my-feature', '--yes', '--json');

      expect(await flags(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).toBe('');
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        flag: { id: 'flag_abc123', slug: 'my-feature' },
        outcome: 'deleted',
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name my-feature.',
          },
        ],
      });
    });

    it('returns a JSON result without warnings for --confirm-name', async () => {
      client.setArgv(
        'flags',
        'delete',
        'my-feature',
        '--confirm-name',
        'my-feature',
        '--json'
      );

      expect(await flags(client)).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        flag: { id: 'flag_abc123', slug: 'my-feature' },
        outcome: 'deleted',
      });
    });

    it('names the slug, not the ID the flag was given by', async () => {
      client.setArgv(
        'flags',
        'delete',
        'flag_abc123',
        '--confirm-name',
        'flag_abc123'
      );

      expect(await flags(client)).toEqual(2);
      expect(testFlags).toHaveLength(1);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "flag_abc123", not the feature flag slug "my-feature". Nothing was changed.'
      );
    });
  });

  it('errors when flag is not archived', async () => {
    // testFlags[0] has state: 'active' by default
    client.setArgv('flags', 'rm', testFlags[0].slug, '--yes');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain('must be archived');
  });

  it('errors without flag argument', async () => {
    client.setArgv('flags', 'rm');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(2);
  });

  it('errors when flag is not found', async () => {
    client.setArgv('flags', 'rm', 'nonexistent-flag', '--yes');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain('Flag not found');
  });
});
