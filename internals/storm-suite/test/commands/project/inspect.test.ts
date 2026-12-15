import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { patchProject } from './setup.ts';

// `vercel project inspect [name]` (src/commands/project/inspect.ts) in the
// terminal view, and its usage errors. The JSON view is in
// inspect-json.test.ts. Ports test/unit/commands/project/inspect.test.ts.
// Not ported: "should show the sandbox section with failover regions only".
// The API refuses failover regions without a primary region, so the state
// can't be seeded.

/** The `<label>\t<value>` rows of the human view, as [label, value]. */
function rows(stderr: string): string[][] {
  return stderr
    .split('\n')
    .filter(line => line.startsWith('    '))
    .map(line => line.trim().split(/\t+/));
}

describe('project inspect', () => {
  test('--help records the flag', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['project', 'inspect', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project inspect [name]');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project:inspect' }]);
  });

  test('exits 2 for more than one name', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['project', 'inspect', 'name', 'extra']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain('Invalid number of arguments');
    expectApiWrites(r, []);
  });

  test('shows the project settings', async ({ login, cli, api }) => {
    const name = uniqueName('inspect');
    const { team, project } = await login({
      project: { name, framework: 'nextjs', rootDirectory: 'test' },
    });
    await patchProject(api, project.id, {
      nodeVersion: '22.x',
      installCommand: 'pnpm i',
    });

    const r = await cli.run(['project', 'inspect', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(`Found Project ${team.slug}/${name}`);
    expect(r.stderr).toMatch(/\n {2}General\n\n/);
    expect(r.stderr).toMatch(/\n {2}Framework Settings\n\n/);
    expect(r.stderr).not.toContain('Sandbox');
    const [id, nameRow, owner, createdAt, ...rest] = rows(r.stderr);
    expect(id).toEqual(['ID', project.id]);
    expect(nameRow).toEqual(['Name', name]);
    expect(owner).toEqual(['Owner', team.name]);
    expect(createdAt?.[0]).toBe('Created At');
    expect(rest).toEqual([
      ['Root Directory', 'test'],
      ['Node.js Version', '22.x'],
      ['Framework Preset', 'Next.js'],
      // The framework's placeholders, for settings the project doesn't set.
      ['Build Command', '`npm run build` or `next build`'],
      ['Output Directory', 'Next.js default'],
      ['Install Command', 'pnpm i'],
      ['Git Repository', 'Not connected'],
    ]);
    expectApiWrites(r, []);
  });

  test('shows the sandbox regions', async ({ login, cli, api }) => {
    const name = uniqueName('inspect-sandbox');
    const { project } = await login({ project: { name } });
    await patchProject(api, project.id, {
      sandbox: { region: 'sfo1', failoverRegions: ['cle1', 'iad1'] },
    });

    const r = await cli.run(['project', 'inspect', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/\n {2}Sandbox\n\n/);
    expect(rows(r.stderr).slice(-2)).toEqual([
      ['Region', 'sfo1'],
      ['Failover Regions', 'cle1, iad1'],
    ]);
  });

  test('does not link a directory named after the project with --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('inspect-cwd');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['project', 'inspect', '--non-interactive'], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as {
      status: string;
      reason: string;
      message: string;
      next?: { command: string }[];
    };
    expect(payload).toMatchObject({ status: 'error', reason: 'link_required' });
    expect(payload.message).toMatch(/linked|project name/i);
    expect(
      payload.next?.some(n => /project inspect <name>/.test(n.command))
    ).toBe(true);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
