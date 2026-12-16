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

describe('cache dangerously-delete', () => {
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

  it('should error without --tag', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-tags`,
      (req, res) => {
        expect(req.body).toEqual({
          tags: 'foo',
        });
        res.end();
      }
    );
    client.setArgv('cache', 'dangerously-delete', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'The --tag or --srcimg option is required'
    );
  });

  it('should succeed with --tag', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-tags`,
      (req, res) => {
        expect(req.body).toEqual({
          tags: 'foo',
        });
        res.end();
      }
    );
    client.setArgv('cache', 'dangerously-delete', '--tag=foo', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully deleted all cached content associated with tag foo'
    );
  });

  it('should succeed with --project when cwd is not linked', async () => {
    removeProjectLink(client.cwd);
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-tags`,
      (req, res) => {
        expect(req.query.projectIdOrName).toEqual(projectId);
        expect(req.body).toEqual({
          tags: 'foo',
        });
        res.end();
      }
    );

    client.setArgv(
      'cache',
      'dangerously-delete',
      '--project',
      projectId,
      '--tag=foo',
      '--yes'
    );
    const exitCode = await cache(client);

    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:dangerously-delete', value: 'dangerously-delete' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:tag', value: 'foo' },
      { key: 'approval', value: 'severe:yes' },
    ]);
  });

  it('should succeed with multiple tags', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-tags`,
      (req, res) => {
        expect(req.body).toEqual({
          tags: 'foo,bar,baz',
        });
        res.end();
      }
    );
    client.setArgv('cache', 'dangerously-delete', '--tag=foo,bar,baz', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully deleted all cached content associated with tags foo,bar,baz'
    );
  });

  it('should succeed with --tag and --revalidation-deadline-seconds', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-tags`,
      (req, res) => {
        expect(req.body).toEqual({
          tags: 'foo',
          revalidationDeadlineSeconds: 60,
        });
        res.end();
      }
    );
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--tag=foo',
      '--revalidation-deadline-seconds=60',
      '--yes'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully deleted all cached content associated with tag foo'
    );
  });

  it('should ask for confirmation when --tag is missing --yes', async () => {
    client.stdin.isTTY = false;
    client.setArgv('cache', 'dangerously-delete', '--tag=foo');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Deletes all cached content associated with tag foo for ${projectId}.`
    );
    expect(stderr).toContain('Once a person approves, run:');
    expect(stderr).toContain(`--confirm-name ${projectId}`);
    expect(stderr).not.toMatch(/ --yes\b/);
  });

  it('should ask for confirmation when --tag and --revalidation-deadline-seconds is missing --yes', async () => {
    client.stdin.isTTY = false;
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--tag=foo',
      '--revalidation-deadline-seconds=60'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Deletes all cached content associated with tag foo for ${projectId}.`
    );
    expect(stderr).toContain('Once a person approves, run:');
    expect(stderr).toContain(`--confirm-name ${projectId}`);
    expect(stderr).not.toMatch(/ --yes\b/);
  });

  it('should succeed with --srcimg', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-src-images`,
      (req, res) => {
        expect(req.body).toEqual({
          srcImages: ['/api/avatar/1'],
        });
        res.end();
      }
    );
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--srcimg=/api/avatar/1',
      '--yes'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully deleted all cached content associated with source image /api/avatar/1'
    );
  });

  it('should succeed with --srcimg and --revalidation-deadline-seconds', async () => {
    client.scenario.post(
      `/v1/edge-cache/dangerously-delete-by-src-images`,
      (req, res) => {
        expect(req.body).toEqual({
          srcImages: ['/api/avatar/1'],
          revalidationDeadlineSeconds: 60,
        });
        res.end();
      }
    );
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--srcimg=/api/avatar/1',
      '--revalidation-deadline-seconds=60',
      '--yes'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully deleted all cached content associated with source image /api/avatar/1'
    );
  });

  it('should ask for confirmation when --srcimg is missing --yes', async () => {
    client.stdin.isTTY = false;
    client.setArgv('cache', 'dangerously-delete', '--srcimg=/api/avatar/1');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Deletes all cached content associated with source image /api/avatar/1 for ${projectId}.`
    );
    expect(stderr).toContain('Once a person approves, run:');
    expect(stderr).toContain(`--confirm-name ${projectId}`);
    expect(stderr).not.toMatch(/ --yes\b/);
  });

  it('should ask for confirmation when --srcimg and --revalidation-deadline-seconds is missing --yes', async () => {
    client.stdin.isTTY = false;
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--srcimg=/api/avatar/1',
      '--revalidation-deadline-seconds=60'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Deletes all cached content associated with source image /api/avatar/1 for ${projectId}.`
    );
    expect(stderr).toContain('Once a person approves, run:');
    expect(stderr).toContain(`--confirm-name ${projectId}`);
    expect(stderr).not.toMatch(/ --yes\b/);
  });

  it('should error when both --tag and --srcimg are provided', async () => {
    client.setArgv(
      'cache',
      'dangerously-delete',
      '--tag=foo',
      '--srcimg=/api/avatar/1'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'Cannot use both --tag and --srcimg options'
    );
  });

  describe('approval', () => {
    let deleted: unknown[];

    beforeEach(() => {
      deleted = [];
      client.scenario.post(
        `/v1/edge-cache/dangerously-delete-by-tags`,
        (req, res) => {
          deleted.push(req.body);
          res.end();
        }
      );
    });

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    const digestFor = (tag: string) =>
      effectsDigest({
        projectId,
        flag: '--tag',
        itemValue: tag,
        revalidate: null,
      });

    it('asks a person the same question as before, defaulting to yes', async () => {
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      const text = vi.spyOn(client.input, 'text');
      client.setArgv('cache', 'dangerously-delete', '--tag', 'foo');

      expect(await cache(client)).toEqual(0);
      // Severe for agents, but people keep the y/N question, not a typed name.
      expect(text).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledWith(
        `You are about to dangerously delete all cached content associated with tag foo for project ${projectId}. Continue?`,
        true
      );
      expect(deleted).toEqual([{ tags: 'foo' }]);
    });

    it('deletes nothing when a person answers no, and exits 0', async () => {
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
      client.setArgv('cache', 'dangerously-delete', '--tag', 'foo');

      expect(await cache(client)).toEqual(0);
      expect(deleted).toEqual([]);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      asAgent();
      client.setArgv('cache', 'dangerously-delete', '--tag', 'foo', ...flags);

      expect(await cache(client)).toEqual(2);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        data: { consequence: 'severe', target: projectId },
      });
      expect(payload.next[0].command).toContain(`--confirm-name ${projectId}`);
      expect(payload.next[0].command).toContain(digestFor('foo'));
      expect(payload.next[0].command).not.toMatch(/ --yes\b/);
    });

    it('deletes for an agent with --confirm-name and the digest it was shown', async () => {
      asAgent();
      client.setArgv(
        'cache',
        'dangerously-delete',
        '--tag',
        'foo',
        '--confirm-name',
        projectId,
        '--effects-digest',
        digestFor('foo')
      );

      expect(await cache(client)).toEqual(0);
      expect(deleted).toEqual([{ tags: 'foo' }]);
    });

    it('deletes nothing for an agent whose approval was for another tag', async () => {
      asAgent();
      client.setArgv(
        'cache',
        'dangerously-delete',
        '--tag',
        'bar',
        '--confirm-name',
        projectId,
        '--effects-digest',
        digestFor('foo')
      );

      expect(await cache(client)).toEqual(1);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
        'effects_changed'
      );
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('cache', 'dangerously-delete', '--tag', 'foo', '--yes');

      expect(await cache(client)).toEqual(0);
      expect(deleted).toEqual([{ tags: 'foo' }]);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command.'
      );
    });

    it('records the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'cache',
        'dangerously-delete',
        '--tag',
        'foo',
        '--confirm-name',
        projectId
      );

      expect(await cache(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:dangerously-delete', value: 'dangerously-delete' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'option:tag', value: 'foo' },
        { key: 'approval', value: 'severe:approved' },
      ]);
    });
  });
});
