import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  useDeleteDraft,
  capturedRequests,
  createConfig,
  createChange,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('firewall discard', () => {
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
      client.setArgv('firewall', 'discard', '--help');
      const exitCode = await firewall(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'firewall:discard',
        },
      ]);
    });
  });

  it('should warn when no draft to discard', async () => {
    useListFirewallConfigs(createConfig(), null);

    client.setArgv('firewall', 'discard');
    const exitCode = await firewall(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('No draft changes to discard.');
  });

  it('should discard draft changes with --yes', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('rules.insert', {
          value: { name: 'New Rule' },
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    useDeleteDraft();

    client.setArgv('firewall', 'discard', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Draft changes discarded');
    expect(await exitCodePromise).toEqual(0);
    expect(capturedRequests.deleteDraft).toBe(true);
  });

  it('should show changes before discarding', async () => {
    const draft = createConfig({
      id: 'draft',
      changes: [
        createChange('rules.insert', {
          value: { name: 'Block bots' },
        }),
        createChange('ip.remove', {
          id: 'ip_001',
        }),
      ],
    });
    useListFirewallConfigs(createConfig(), draft);
    useDeleteDraft();

    client.setArgv('firewall', 'discard', '--yes');
    const exitCodePromise = firewall(client);
    await expect(client.stderr).toOutput('Changes to be discarded (2)');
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
      useDeleteDraft();
      return draft;
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    /** The digest an agent gets back when it stops. */
    async function previewDigest(): Promise<string> {
      client.setArgv('firewall', 'discard');
      expect(await firewall(client)).toEqual(2);
      return JSON.parse(client.stdout.getFullOutput()).data.effectsDigest;
    }

    const effects = [
      'Discards 1 draft change for firewall-test. The live configuration stays as it is.',
      'This cannot be undone.',
    ];

    it('discards with --confirm-name naming the project', async () => {
      useDraft();
      client.setArgv('firewall', 'discard', '--confirm-name', 'firewall-test');

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.deleteDraft).toBe(true);
      expect(client.stderr.getFullOutput()).not.toContain(
        'Discard firewall changes'
      );
    });

    it('warns that --yes is deprecated', async () => {
      useDraft();
      client.setArgv('firewall', 'discard', '--yes');

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.deleteDraft).toBe(true);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name firewall-test.'
      );
    });

    it('asks in a terminal, says what is lost, and discards nothing on no', async () => {
      useDraft();
      client.setArgv('firewall', 'discard');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput(
        'Discard firewall changes for project firewall-test?'
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(effects[0]);
      expect(stderr).toContain(effects[1]);
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('discards when a person answers yes and the draft is unchanged', async () => {
      useDraft();
      client.setArgv('firewall', 'discard');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Discard firewall changes');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.deleteDraft).toBe(true);
    });

    it('discards after a person answers yes without reading the draft again, as before', async () => {
      const draft = useDraft();
      client.setArgv('firewall', 'discard');
      const exitCodePromise = firewall(client);

      await expect(client.stderr).toOutput('Discard firewall changes');
      draft.ruleName = 'Staged meanwhile';
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedRequests.deleteDraft).toBeDefined();
      expect(client.stderr.getFullOutput()).not.toContain(
        'changed while you were deciding'
      );
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useDraft();
      client.nonInteractive = true;
      client.setArgv('firewall', 'discard', '--non-interactive');

      expect(await firewall(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(JSON.stringify(payload.next)).not.toContain('--yes');
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('stops an agent, even with --yes, and discards nothing', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'discard', '--yes');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message:
          "Can't discard firewall changes for project firewall-test without approval.",
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'project',
          target: 'firewall-test',
          effects,
          effectsDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        },
      });
      expect(payload.next).toEqual([
        {
          command: `vercel firewall discard --confirm-name firewall-test --effects-digest ${payload.data.effectsDigest}`,
          when: `Only after a human approves: ${effects.join(' ')}`,
        },
      ]);
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('stops an agent that has the name but not the digest', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'discard', '--confirm-name', 'firewall-test');

      expect(await firewall(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('confirmation_required');
      expect(payload.next[0].command).toContain('--effects-digest');
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('discards for an agent with the name and the digest it was shown', async () => {
      useDraft();
      asAgent();
      const digest = await previewDigest();
      client.setArgv(
        'firewall',
        'discard',
        '--confirm-name',
        'firewall-test',
        '--effects-digest',
        digest
      );

      expect(await firewall(client)).toEqual(0);
      expect(capturedRequests.deleteDraft).toBe(true);
    });

    it('discards nothing when the draft changed after the preview', async () => {
      const draft = useDraft();
      asAgent();
      const digest = await previewDigest();
      const seen = client.stdout.getFullOutput().length;
      // Same number of changes, different contents.
      draft.ruleName = 'Another Rule';
      client.setArgv(
        'firewall',
        'discard',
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
      });
      expect(payload.data.effectsDigest).not.toBe(digest);
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('refuses a --confirm-name for another project', async () => {
      useDraft();
      asAgent();
      client.setArgv('firewall', 'discard', '--confirm-name', 'other');

      expect(await firewall(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t discard firewall changes for project firewall-test. --confirm-name is "other", not the project name "firewall-test". Nothing was changed.',
      });
      expect(capturedRequests.deleteDraft).toBeUndefined();
    });

    it('reports nothing to discard before asking for approval', async () => {
      useListFirewallConfigs(createConfig(), null);
      asAgent();
      client.setArgv('firewall', 'discard');

      expect(await firewall(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).not.toContain(
        'confirmation_required'
      );
    });

    it('records the approval in telemetry', async () => {
      useDraft();
      client.setArgv('firewall', 'discard', '--confirm-name', 'firewall-test');

      expect(await firewall(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:discard', value: 'discard' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
