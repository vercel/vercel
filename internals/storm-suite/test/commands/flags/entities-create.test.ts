import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

describe('flags entities create', () => {
  test('sets up Flags and keeps its default entities', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-entities') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const settingsPath = `/v1/projects/${encodeURIComponent(project.id)}/feature-flags/settings`;

    const r = await cli.run(
      [
        'flags',
        'entities',
        'create',
        'device',
        '--attribute',
        'os:string',
        '--json',
      ],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Settings not found');
    expect(JSON.parse(r.stdout)).toMatchObject({
      entity: { kind: 'device', label: 'Device' },
    });
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/v1/projects/:projectId/feature-flags/settings',
        body: { enabled: true },
      },
      {
        method: 'PATCH',
        path: '/v1/projects/:projectId/feature-flags/settings',
        body: {
          entities: [
            { kind: 'user' },
            { kind: 'team' },
            {
              kind: 'device',
              label: 'Device',
              attributes: [{ key: 'os', type: 'string' }],
            },
          ],
        },
      },
    ]);

    const settings = (await api(settingsPath)) as {
      entities: Array<{ kind: string }>;
    };
    expect(settings.entities.map(entity => entity.kind)).toEqual([
      'user',
      'team',
      'device',
    ]);
  });
});
