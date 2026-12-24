import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// The directory that `vercel deploy` uploads (src/commands/deploy/index.ts).
// A repository link (`.vercel/repo.json`) moves it to the root of the
// repository. A project link (`.vercel/project.json`) never moves it: the
// reader of that file drops `repoRoot` (src/util/projects/link.ts).

describe('deploy', () => {
  test('uploads the selected directory when project.json names another directory', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('deploy-root') },
    });
    const cwd = tmpDir();
    writeFileSync(join(cwd, 'index.html'), '<h1>Hello</h1>');
    // A directory that the user did not select. The link file names it.
    const outside = tmpDir();
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    mkdirSync(join(cwd, '.vercel'));
    writeFileSync(
      join(cwd, '.vercel', 'project.json'),
      JSON.stringify({
        orgId: team.id,
        projectId: project.id,
        projectName: project.name,
        repoRoot: outside,
      })
    );

    // `--dry` lists the files that the deploy uploads and creates nothing.
    const r = await cli.run(['deploy', '--dry', '--json'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const plan = JSON.parse(r.stdout) as {
      basePath: string;
      files: { path: string }[];
    };
    expect(plan.basePath).toBe(cwd);
    expect(plan.files.map(file => file.path)).toEqual(['index.html']);
    expectApiWrites(r, []);
  });
});
