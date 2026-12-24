import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import type { ApiProject } from './setup.ts';

// `vercel project rename <name> <new-name>` (src/commands/project/rename.ts).
// Ports test/unit/commands/project/rename.test.ts.

describe('project rename', () => {
  test('--help records the flag', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['project', 'rename', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project rename <name> <new-name>');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project:rename' }]);
  });

  test('renames the project on the server', async ({ login, cli, api }) => {
    const name = uniqueName('before');
    const newName = uniqueName('after');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run(['project', 'rename', name, newName], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Success! Project ${name} renamed to ${newName}`
    );
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/v9/projects/:id',
        params: { id: project.id },
        query: { teamId: team.id },
        body: { name: newName },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:rename', value: 'rename' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'argument:new-name', value: '[REDACTED]' },
    ]);

    const renamed = await api<ApiProject>(`/v9/projects/${project.id}`);
    expect(renamed.name).toBe(newName);
  });
});
