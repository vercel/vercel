import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel git disconnect` resolves its project through `ensureLink`
// (src/util/link/ensure-link.ts), with `--project` and `failIfNotFound`,
// then removes the project's Git connection.
// Unlike `git connect`, it needs no seeded git credential:
// `DELETE /v9/projects/:id/link` succeeds without one.
//
// Ports "disconnects the project selected by --project" from
// test/unit/commands/git/disconnect.test.ts. The multi-team `missing_scope`
// case is in commands/link/callers.test.ts.

describe('git disconnect', () => {
  test('disconnects the project --project selects', async ({
    login,
    seed,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('git-disconnect');
    const org = uniqueName('gh-org');
    const repo = uniqueName('repo');
    const project = await seed.project({
      team,
      name,
      rootDirectory: '',
      git: { org, repo },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(['git', 'disconnect', '--project', name, '--yes'], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Disconnected ${org}/${repo}.`);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v9/projects/:id/link',
        params: { id: project.id },
        query: { teamId: team.id },
      },
    ]);
    const after = await api<{ link?: unknown }>(`/v9/projects/${project.id}`);
    expect(after.link).toBeUndefined();
    // `--project` acts on the project without linking the folder.
    expect(listFiles(cwd)).toEqual([]);
  });

  test('disconnects when --confirm-name names the project', async ({
    login,
    seed,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('git-disconnect');
    const project = await seed.project({
      team,
      name,
      rootDirectory: '',
      git: { org: uniqueName('gh-org'), repo: uniqueName('repo') },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(
      ['git', 'disconnect', '--project', name, '--confirm-name', name],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('--yes is deprecated');
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v9/projects/:id/link',
        params: { id: project.id },
        query: { teamId: team.id },
      },
    ]);
    const after = await api<{ link?: unknown }>(`/v9/projects/${project.id}`);
    expect(after.link).toBeUndefined();
  });
});
