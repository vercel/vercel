import { describe, it, beforeEach, expect, vi } from 'vitest';
import cache from '../../../../src/commands/cache';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import stripAnsi from 'strip-ansi';
import {
  removeProjectLink,
  setupTmpDir,
} from '../../../helpers/setup-unit-fixture';
import { basename, join } from 'path';
import { outputFile } from 'fs-extra';

describe('cache invalidate', () => {
  let projectId = 'wat';
  let teamSlug = '';
  beforeEach(async () => {
    useUser();
    teamSlug = useTeam('team_dummy').slug;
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
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      expect(req.body).toEqual({
        tags: 'foo',
      });
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'The --tag or --srcimg option is required'
    );
  });

  it('should succeed with --tag', async () => {
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      expect(req.body).toEqual({
        tags: 'foo',
      });
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--tag=foo', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully invalidated all cached content associated with tag foo'
    );
  });

  it('should succeed with --project when cwd is not linked', async () => {
    removeProjectLink(client.cwd);
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      expect(req.query.projectIdOrName).toEqual(projectId);
      expect(req.body).toEqual({
        tags: 'foo',
      });
      res.end();
    });

    client.setArgv(
      'cache',
      'invalidate',
      '--project',
      projectId,
      '--tag=foo',
      '--yes'
    );
    const exitCode = await cache(client);

    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:invalidate', value: 'invalidate' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:tag', value: 'foo' },
    ]);
  });

  it('should succeed with multiple tags', async () => {
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      expect(req.body).toEqual({
        tags: 'foo,bar,baz',
      });
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--tag=foo,bar,baz', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully invalidated all cached content associated with tags foo,bar,baz'
    );
  });

  it.each([
    ['--yes'],
    ['-y'],
  ])('accepts %s, warns that it has no effect, and still invalidates', async flag => {
    const requests: unknown[] = [];
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      requests.push(req.body);
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--tag=foo', flag);

    expect(await cache(client)).toEqual(0);
    expect(requests).toEqual([{ tags: 'foo' }]);
    const stderr = client.stderr.getFullOutput();
    expect(
      stderr.split(
        `${flag} is deprecated for this command and has no effect. Remove it.`
      )
    ).toHaveLength(2);
    expect(stderr).toContain(
      'Successfully invalidated all cached content associated with tag foo'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:invalidate', value: 'invalidate' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:tag', value: 'foo' },
    ]);
  });

  it.each([
    ['in a terminal', true],
    ['without a terminal', false],
  ])('invalidates a tag without asking or --yes, %s', async (_name, isTTY) => {
    const requests: unknown[] = [];
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      requests.push(req.body);
      res.end();
    });
    const confirm = vi.spyOn(client.input, 'confirm');
    client.stdin.isTTY = isTTY;
    client.setArgv('cache', 'invalidate', '--tag=foo');

    expect(await cache(client)).toEqual(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).toEqual([{ tags: 'foo' }]);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Successfully invalidated all cached content associated with tag foo'
    );
    expect(stderr).not.toContain('--yes');
  });

  it('invalidates for an agent without --yes', async () => {
    const requests: unknown[] = [];
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      requests.push(req.body);
      res.end();
    });
    client.isAgent = true;
    client.nonInteractive = true;
    client.stdin.isTTY = false;
    client.setArgv('cache', 'invalidate', '--tag=foo');

    expect(await cache(client)).toEqual(0);
    expect(requests).toEqual([{ tags: 'foo' }]);
  });

  it('shows the project it took from the link', async () => {
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (_req, res) => {
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--tag=foo');

    expect(await cache(client)).toEqual(0);
    expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
      new RegExp(`Project\\s+${escapeRegExp(`${teamSlug}/${projectId}`)}`)
    );
  });

  it('does not repeat a project named with --project', async () => {
    removeProjectLink(client.cwd);
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (_req, res) => {
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--project', projectId, '--tag=foo');

    expect(await cache(client)).toEqual(0);
    expect(stripAnsi(client.stderr.getFullOutput())).not.toMatch(/Project\s/);
  });

  it('fails without a link or --project, and changes nothing', async () => {
    removeProjectLink(client.cwd);
    const requests: unknown[] = [];
    client.scenario.post(`/v1/edge-cache/invalidate-by-tags`, (req, res) => {
      requests.push(req.body);
      res.end();
    });
    client.setArgv('cache', 'invalidate', '--tag=foo');

    expect(await cache(client)).toEqual(1);
    expect(requests).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain('No project linked');
  });

  it('should succeed with --srcimg', async () => {
    client.scenario.post(
      `/v1/edge-cache/invalidate-by-src-images`,
      (req, res) => {
        expect(req.body).toEqual({
          srcImages: ['/api/avatar/1'],
        });
        res.end();
      }
    );
    client.setArgv('cache', 'invalidate', '--srcimg=/api/avatar/1', '--yes');
    const exitCode = await cache(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      'Successfully invalidated all cached content associated with source image /api/avatar/1'
    );
  });

  it('invalidates a source image without asking or --yes', async () => {
    const requests: unknown[] = [];
    client.scenario.post(
      `/v1/edge-cache/invalidate-by-src-images`,
      (req, res) => {
        requests.push(req.body);
        res.end();
      }
    );
    const confirm = vi.spyOn(client.input, 'confirm');
    client.setArgv('cache', 'invalidate', '--srcimg=/api/avatar/1');

    expect(await cache(client)).toEqual(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).toEqual([{ srcImages: ['/api/avatar/1'] }]);
  });

  it('should error when both --tag and --srcimg are provided', async () => {
    client.setArgv(
      'cache',
      'invalidate',
      '--tag=foo',
      '--srcimg=/api/avatar/1'
    );
    const exitCode = await cache(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'Cannot use both --tag and --srcimg options'
    );
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
