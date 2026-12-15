import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel environments list` (alias `target list`) links through
// `ensureLink` (src/util/link/ensure-link.ts) with `--project` and
// `failIfNotFound`, as `vercel link --project` does, then reads the
// project's environments.
//
// Ports "lists environments for the project selected by --project"
// (test/unit/commands/target/list.test.ts) and "runs list for %j without a
// subcommand" (test/unit/commands/target/target.test.ts). The multi-team
// `missing_scope` case is in commands/link/callers.test.ts.

describe('environments list --project', () => {
  test.for([
    {
      label: 'list --project',
      args: (name: string) => ['list', '--project', name],
    },
    { label: '--project', args: (name: string) => ['--project', name] },
    { label: '--project=', args: (name: string) => [`--project=${name}`] },
  ])('lists the environments of the project for `environments $label`', async ({
    args,
  }, { login, cli, tmpDir }) => {
    const { project } = await login({
      project: { name: uniqueName('envs') },
    });
    const cwd = tmpDir();

    const r = await cli.run(['environments', ...args(project.name)], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Environment');
    for (const environment of ['Production', 'Preview', 'Development']) {
      expect(r.stderr).toContain(environment);
    }
    expect(requestLines(r.requests)).toContain(
      `GET /projects/${project.id}/custom-environments 200`
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
