import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  useActivateConfig,
  capturedRequests,
  createConfig,
  createChange,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall publish', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'firewall-test-project',
      name: 'firewall-test',
    });
    const cwd = setupUnitFixture('commands/firewall');
    client.cwd = cwd;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('firewall', 'publish', '--help');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'firewall:publish',
        },
      ]);
    });
  });

  it('should warn when no draft to publish', async () => {
    useListFirewallConfigs(createConfig(), null);

    client.setArgv('firewall', 'publish');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('No draft changes to publish.');
  });

  it('should publish draft changes with --yes', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('rules.insert', {
          value: { name: 'New Rule' },
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    useActivateConfig();

    client.setArgv('firewall', 'publish', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('published to production');
    expect(await exitCodePromise).toEqual(0);
    expect(capturedRequests.activate).toBeDefined();
  });

  // The API names a Priority project only when the team can enable one, and
  // answers 400 today and 402 once plan gates move to 402.
  it.each([
    {
      status: 400,
      message: 'OWASP rules are not available for this plan',
      priority: false,
    },
    {
      status: 402,
      message: 'OWASP rules are not available for this plan',
      priority: false,
    },
    {
      status: 402,
      message: 'OWASP Core Ruleset requires a Priority project',
      priority: true,
    },
  ])('follows the API refusal when publishing OWASP with $status: $message', async ({
    status,
    message,
    priority,
  }) => {
    useListFirewallConfigs(
      createConfig(),
      createConfig({
        id: 'draft',
        changes: [
          createChange('managedRules.update', {
            id: 'owasp',
            value: { active: true },
          }),
        ],
      })
    );
    client.scenario.post(
      '/v1/security/firewall/config/:version/activate',
      (_req, res) => {
        res.status(status).json({
          error: { code: 'payment_required', message },
        });
      }
    );

    client.setArgv('firewall', 'publish', '--yes');
    const exitCode = await firewall(client);
    expect(exitCode).not.toEqual(0);
    const err = client.stderr.getFullOutput();
    if (priority) {
      expect(err).toContain('project buy priority firewall-test');
    } else {
      expect(err).toContain('OWASP Core Ruleset requires an Enterprise plan');
      expect(err).not.toContain('Priority');
    }
  });

  it('previews the AI category patch before activation', async () => {
    useListFirewallConfigs(
      createConfig(),
      createConfig({
        id: 'draft',
        changes: [
          createChange('managedRuleGroup.update', {
            id: 'ai_bots',
            value: { ai_crawlers: { active: true, action: 'deny' } },
          }),
        ],
      })
    );
    let activated = false;
    client.scenario.post(
      '/v1/security/firewall/config/:version/activate',
      (req, res) => {
        expect(req.params.version).toBe('draft');
        expect(client.stderr.getFullOutput()).toContain(
          'Updated AI Bots: AI Crawlers → Deny'
        );
        activated = true;
        res.json(createConfig());
      }
    );
    client.setArgv('firewall', 'publish', '--yes');
    expect(await firewall(client)).toBe(0);
    expect(activated).toBe(true);
  });

  it('should show changes before publishing', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('rules.insert', {
          value: { name: 'Block bots' },
        }),
        createChange('ip.insert', {
          value: { ip: '1.2.3.4' },
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    useActivateConfig();

    client.setArgv('firewall', 'publish', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Changes to be published (2)');
    expect(await exitCodePromise).toEqual(0);
  });

  describe('approval', () => {
    /** Serves a draft whose rule name the test can change between runs. */
    function useDraft() {
      const draft = { ruleName: 'New Rule' };
      client.scenario.get('/v1/security/firewall/config', (_req, res) => {
        res.json({
          active: createConfig(),
          draft: createConfig({
            id: 'draft',
            changes: [
              createChange('rules.insert', {
                value: { name: draft.ruleName },
              }),
            ],
          }),
          versions: [],
        });
      });
      useActivateConfig();
      return draft;
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    /** The digest an agent gets back when it stops. */
    async function previewDigest(): Promise<string> {
      client.setArgv('firewall', 'publish');
      expect(await firewall(client)).toEqual(2);
      return JSON.parse(client.stdout.getFullOutput()).data.effectsDigest;
    }

    it('publishes with --confirm-name naming the project', async () => {
      useDraft();
      client.setArgv('firewall', 'publish', '--confirm-name', 'firewall-test');

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.activate).toBeDefined();
      expect(client.stderr.getFullOutput()).not.toContain(
        'Publish firewall changes'
      );
    });

    it('warns that --yes is deprecated', async () => {
      useDraft();
      client.setArgv('firewall', 'publish', '--yes');

      expect(await firewall(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name firewall-test.'
      );
    });

    it('asks in a terminal and says what goes live', async () => {
      useDraft();
      client.setArgv('firewall', 'publish');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput(
        'Publish firewall changes for project firewall-test?'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Makes 1 draft change live for firewall-test immediately.'
      );
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useDraft();
      client.nonInteractive = true;
      client.setArgv('firewall', 'publish', '--non-interactive');

      expect(await firewall(client)).toEqual(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('stops an agent, even with --yes, and publishes nothing', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'publish', '--yes');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message:
          "Can't publish firewall changes for project firewall-test without approval.",
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'project',
          target: 'firewall-test',
          effects: ['Makes 1 draft change live for firewall-test immediately.'],
          effectsDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        },
      });
      expect(payload.next).toEqual([
        {
          command: `vercel firewall publish --confirm-name firewall-test --effects-digest ${payload.data.effectsDigest}`,
          when: 'Only after a human approves: Makes 1 draft change live for firewall-test immediately.',
        },
      ]);
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('stops an agent that has the name but not the digest', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'publish', '--confirm-name', 'firewall-test');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('confirmation_required');
      expect(payload.next[0].command).toContain('--effects-digest');
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('publishes for an agent with the name and the digest it was shown', async () => {
      useDraft();
      asAgent();
      const digest = await previewDigest();
      client.setArgv(
        'firewall',
        'publish',
        '--confirm-name',
        'firewall-test',
        '--effects-digest',
        digest
      );

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.activate).toBeDefined();
    });

    it('publishes nothing when the draft changed after the preview', async () => {
      const draft = useDraft();
      asAgent();
      const digest = await previewDigest();
      const seen = client.stdout.getFullOutput().length;
      // Same number of changes, different contents.
      draft.ruleName = 'Another Rule';
      client.setArgv(
        'firewall',
        'publish',
        '--confirm-name',
        'firewall-test',
        '--effects-digest',
        digest
      );

      expect(await firewall(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput().slice(seen));
      expect(payload).toMatchObject({
        reason: 'effects_changed',
        userActionRequired: true,
        message:
          "Can't publish firewall changes for project firewall-test. What it does changed since it was approved. Nothing was changed.",
      });
      expect(payload.data.effectsDigest).not.toBe(digest);
      expect(payload.next[0].command).toContain(
        `--effects-digest ${payload.data.effectsDigest}`
      );
      expect(capturedRequests.activate).toBeUndefined();
    });

    it('refuses a --confirm-name for another project', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'publish', '--confirm-name', 'other');

      expect(await firewall(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t publish firewall changes for project firewall-test. --confirm-name is "other", not the project name "firewall-test". Nothing was changed.',
      });
      expect(capturedRequests.activate).toBeUndefined();
    });
  });
});
