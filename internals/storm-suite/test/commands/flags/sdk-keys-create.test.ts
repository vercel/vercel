import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

describe('flags sdk-keys create', () => {
  test('creates a server SDK key and rejects client and mobile types locally', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-sdk-keys') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    for (const invalidType of ['client', 'mobile']) {
      const rejected = await cli.run(
        [
          'flags',
          'sdk-keys',
          'create',
          '--type',
          invalidType,
          '--environment',
          'production',
        ],
        { cwd }
      );
      expect(rejected.exitCode, rejected.stderr).toBe(2);
      expect(rejected.stderr).toContain(
        `Invalid type: ${invalidType}. Must be one of: server`
      );
      expectApiWrites(rejected, []);
    }

    const created = await cli.run(
      [
        'flags',
        'sdk-keys',
        'create',
        '--environment',
        'production',
        '--label',
        'Storm test key',
      ],
      { cwd }
    );
    expect(created.exitCode, created.stderr).toBe(0);
    expectApiWrites(created, [
      {
        method: 'PUT',
        path: `/v1/projects/${project.id}/feature-flags/sdk-keys`,
        status: 200,
        body: {
          sdkKeyType: 'server',
          environment: 'production',
          label: 'Storm test key',
        },
      },
    ]);

    const list = await api<{
      data: Array<{ type: string; environment: string; label?: string }>;
    }>(`/v1/projects/${encodeURIComponent(project.id)}/feature-flags/sdk-keys`);
    expect(list.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'server',
          environment: 'production',
          label: 'Storm test key',
        }),
      ])
    );
  });
});
