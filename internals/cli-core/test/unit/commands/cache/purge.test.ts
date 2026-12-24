import { describe, it, beforeEach, expect, vi } from 'vitest';
import cache from '../../../../src/commands/cache';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import {
  removeProjectLink,
  setupTmpDir,
} from '../../../helpers/setup-unit-fixture';
import { basename, join } from 'path';
import { outputFile } from 'fs-extra';
import { effectsDigest } from '../../../../src/util/approval';

describe('cache purge', () => {
  let projectId = 'wat';

  beforeEach(async () => {
    useUser();
    useTeam('team_dummy');
    const cwd = setupTmpDir();
    client.cwd = cwd;
    projectId = basename(cwd);
    useProject({
      ...defaultProject,
      id: projectId,
      name: projectId,
      accountId: 'team_dummy',
    });
    await outputFile(
      join(cwd, '.vercel', 'project.json'),
      JSON.stringify({ projectId, orgId: 'team_dummy' })
    );
  });

  it('should error when project is not linked', async () => {
    // Without a terminal and without an approval, as this test always ran.
    client.stdin.isTTY = false;
    client.setArgv('cache', 'purge');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(1);
  });

  it('should succeed without --type', async () => {
    client.scenario.post(`/v1/edge-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.scenario.delete(`/v1/data-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.setArgv('cache', 'purge', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
  });

  it('should succeed without --type=all', async () => {
    client.scenario.post(`/v1/edge-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.scenario.delete(`/v1/data-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.setArgv('cache', 'purge', '--type=all', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
  });

  it('should succeed with --type=cdn', async () => {
    client.scenario.post(`/v1/edge-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.setArgv('cache', 'purge', '--type=cdn', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
  });

  it('should succeed with --type=data', async () => {
    client.scenario.delete(`/v1/data-cache/purge-all`, (req, res) => {
      res.end();
    });
    client.setArgv('cache', 'purge', '--type=data', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
  });

  it('should succeed with --project when cwd is not linked', async () => {
    removeProjectLink(client.cwd);
    client.scenario.post(`/v1/edge-cache/purge-all`, (req, res) => {
      expect(req.query.projectIdOrName).toEqual(projectId);
      res.end();
    });

    client.setArgv(
      'cache',
      'purge',
      '--project',
      projectId,
      '--type=cdn',
      '--yes'
    );
    const exitCode = await cache(client);

    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:purge', value: 'purge' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:type', value: 'cdn' },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  describe('approval', () => {
    let purged: string[];

    beforeEach(() => {
      purged = [];
      client.scenario.post(`/v1/edge-cache/purge-all`, (_req, res) => {
        purged.push('cdn');
        res.end();
      });
      client.scenario.delete(`/v1/data-cache/purge-all`, (_req, res) => {
        purged.push('data');
        res.end();
      });
    });

    const question = (id: string) =>
      `You are about to purge the CDN cache and Data cache for project ${id}. Continue?`;

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    it('asks a person the same question as before, defaulting to yes', async () => {
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      client.setArgv('cache', 'purge');

      expect(await cache(client)).toEqual(0);
      expect(confirm).toHaveBeenCalledWith(question(projectId), true);
      expect(purged.sort()).toEqual(['cdn', 'data']);
    });

    it('purges nothing when a person answers no, and exits 0', async () => {
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
      client.setArgv('cache', 'purge');

      expect(await cache(client)).toEqual(0);
      expect(purged).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('Canceled');
    });

    it('stops without a terminal with exit 1, as before, naming --confirm-name', async () => {
      client.stdin.isTTY = false;
      client.setArgv('cache', 'purge');

      expect(await cache(client)).toEqual(1);
      expect(purged).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`--confirm-name ${projectId}`);
      expect(stderr).not.toMatch(/ --yes\b/);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('cache', 'purge', '--type', 'cdn', '--yes');

      expect(await cache(client)).toEqual(0);
      expect(purged).toEqual(['cdn']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command.'
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      asAgent();
      client.setArgv('cache', 'purge', ...flags);

      expect(await cache(client)).toEqual(2);
      expect(purged).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        data: { consequence: 'destructive', target: projectId },
      });
      expect(payload.next[0].command).toContain(`--confirm-name ${projectId}`);
      expect(payload.next[0].command).toContain('--effects-digest');
      expect(payload.next[0].command).not.toMatch(/ --yes\b/);
    });

    it('purges for an agent with --confirm-name and the digest it was shown', async () => {
      asAgent();
      const digest = effectsDigest({ projectId, type: 'cdn' });
      client.setArgv(
        'cache',
        'purge',
        '--type',
        'cdn',
        '--confirm-name',
        projectId,
        '--effects-digest',
        digest
      );

      expect(await cache(client)).toEqual(0);
      expect(purged).toEqual(['cdn']);
    });

    it('purges nothing for an agent whose approval was for another --type', async () => {
      asAgent();
      const cdnOnly = effectsDigest({ projectId, type: 'cdn' });
      client.setArgv(
        'cache',
        'purge',
        '--confirm-name',
        projectId,
        '--effects-digest',
        cdnOnly
      );

      expect(await cache(client)).toEqual(1);
      expect(purged).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
        'effects_changed'
      );
    });

    it('purges nothing when --confirm-name names another project', async () => {
      client.setArgv('cache', 'purge', '--confirm-name', 'other-project');

      expect(await cache(client)).toEqual(2);
      expect(purged).toEqual([]);
    });

    it('records the approval and redacts --confirm-name', async () => {
      client.setArgv('cache', 'purge', '--confirm-name', projectId);

      expect(await cache(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:purge', value: 'purge' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
