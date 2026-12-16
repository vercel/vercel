import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel deploy wait <deployment>` (src/commands/deploy/wait.ts) waits for a
// deployment that `vercel deploy --no-wait` created.
//
// Testserver has no build container and assigns no aliases. A file deploy is
// ready with no build, and its aliases stay unassigned. So the wait ends at
// `--timeout` here. The unit tests in
// internals/cli-core/test/unit/commands/deploy/wait.test.ts cover a
// deployment that becomes ready, fails, or is canceled.

describe('deploy wait', () => {
  test('reads a deployment that `deploy --no-wait` created until --timeout, with no write', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('wait') },
    });
    const file = join(tmpDir(), 'index.html');
    writeFileSync(file, '<h1>Wait</h1>\n');

    const created = await cli.run([
      'deploy',
      file,
      '--project',
      project.name,
      '--prod',
      '--no-wait',
      '--json',
    ]);
    expect(created.exitCode, created.stderr).toBe(0);
    const deployed = JSON.parse(created.stdout) as {
      id: string;
      stages: { name: string; durationMs: number }[];
    };
    // The upload is the one stage that ended.
    expect(deployed.stages).toMatchObject([{ name: 'uploading' }]);

    const r = await cli.run([
      'deploy',
      'wait',
      deployed.id,
      '--timeout',
      '3s',
      '--json',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    expectApiWrites(r, []);
    expect(r.stdout).toBe('');
    const error = JSON.parse(r.stderr.trim().split('\n').at(-1) ?? '') as {
      next: { command: string }[];
    };
    expect(error).toMatchObject({ status: 'error', reason: 'timeout' });
    expect(error.next.at(0)?.command).toContain(`deploy wait ${deployed.id}`);
  });
});
