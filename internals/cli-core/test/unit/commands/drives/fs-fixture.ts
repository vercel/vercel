import { beforeEach, afterEach, vi } from 'vitest';
import type { DriveFsStat } from '../../../../src/util/drives/fs-stat';
import drives from '../../../../src/commands/drives';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

export const SNAPSHOT = 'drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY';

export function entry(
  path: string,
  metadata: Partial<DriveFsStat> = {}
): DriveFsStat {
  return {
    path,
    type: 'file',
    size: 11,
    mode: 0o644,
    mtime: Date.UTC(2026, 10, 17, 10),
    ...metadata,
  };
}

export const stdout = () => client.stdout.getFullOutput();
export const stderr = () => client.stderr.getFullOutput();

export function jsonError() {
  return JSON.parse(stderr());
}

export function run(...args: string[]) {
  client.setArgv('drives', ...args, '--project', 'app');
  return drives(client);
}

export function fsError(status: number, code: string) {
  return { status, body: { error: { code, message: 'server-secret' } } };
}

export function useDriveFsSetup() {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    for (const variable of [
      'VERCEL_ORG_ID',
      'VERCEL_PROJECT_ID',
      'NOW_ORG_ID',
      'NOW_PROJECT_ID',
    ]) {
      vi.stubEnv(variable, undefined);
    }
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_drives',
      name: 'app',
      accountId: 'team_dummy',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
}

export const REVISION = 'flush_7Hq2mWcN4pRtX9bYvK3sLdJ8';

/** Records the change and flush requests in the order they arrive. */
export function useFlush(revision: string | null = REVISION) {
  const flushes: Record<string, unknown>[] = [];
  client.scenario.post('/v1/drives/:name/fs/flush', (req, res) => {
    expect(req.params.name).toBe('cache');
    flushes.push(req.query);
    res.json({ revision });
  });
  return flushes;
}

export type Destination = 'missing' | 'exists' | 'directory' | 'unsupported';

/**
 * Answers the check a change makes on its destination, with the state the
 * test sets through the returned object. It's read on each request.
 */
export function useDestination() {
  const state: { destination: Destination; paths: unknown[] } = {
    destination: 'missing',
    paths: [],
  };
  beforeEach(() => {
    state.destination = 'missing';
    state.paths = [];
    client.scenario.get('/v1/drives/:name/fs/stat', (req, res) => {
      state.paths.push(req.query.path);
      if (state.destination === 'exists' || state.destination === 'directory') {
        res.json({
          stat: entry(String(req.query.path), {
            type: state.destination === 'exists' ? 'file' : 'dir',
          }),
        });
        return;
      }
      const { status, body } =
        state.destination === 'missing'
          ? fsError(404, 'ENOENT')
          : fsError(400, 'ENOTSUP');
      res.status(status).json(body);
    });
  });
  return state;
}
