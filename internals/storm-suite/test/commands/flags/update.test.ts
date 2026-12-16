import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, type Api, test } from '../../../src/test.ts';

const VARIANTS = [
  { id: 'control', value: 'control', label: 'Control' },
  { id: 'treatment', value: 'treatment', label: 'Treatment' },
  { id: 'legacy', value: 'legacy', label: 'Legacy' },
];

function flagPath(projectId: string, slug: string): string {
  return `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags/${encodeURIComponent(slug)}`;
}

/** A string flag with three variants; every environment serves `control`. */
async function seedStringFlag(
  api: Api,
  projectId: string,
  slug: string
): Promise<void> {
  const environment = {
    revision: 0,
    active: false,
    pausedOutcome: { type: 'variant', variantId: 'control' },
    fallthrough: { type: 'variant', variantId: 'control' },
    rules: [],
    reuse: { active: false, environment: '' },
  };
  await api(
    `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug,
        kind: 'string',
        description: '',
        variants: VARIANTS,
        environments: {
          production: environment,
          preview: environment,
          development: environment,
        },
      }),
    }
  );
}

async function variantIds(
  api: Api,
  projectId: string,
  slug: string
): Promise<string[]> {
  const flag = (await api(flagPath(projectId, slug))) as {
    variants: Array<{ id: string }>;
  };
  return flag.variants.map(variant => variant.id);
}

describe('flags update --remove-variant', () => {
  test('removes a variant for a script that names the flag with --confirm-name', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-update') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const slug = uniqueName('flag');
    await seedStringFlag(api, project.id, slug);

    const r = await cli.run(
      [
        'flags',
        'update',
        slug,
        '--remove-variant',
        'treatment',
        '--confirm-name',
        slug,
      ],
      { cwd }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/v1/projects/:projectId/feature-flags/flags/:flag',
        params: { projectId: project.id, flag: slug },
      },
    ]);
    expect(await variantIds(api, project.id, slug)).toEqual([
      'control',
      'legacy',
    ]);
  });

  test('stops a script without an approval, as before, and removes nothing', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-update') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const slug = uniqueName('flag');
    await seedStringFlag(api, project.id, slug);

    const r = await cli.run(
      ['flags', 'update', slug, '--remove-variant', 'treatment'],
      { cwd }
    );

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Can't remove 1 variant from feature flag ${slug} without approval.`
    );
    expectApiWrites(r, []);
    expect(await variantIds(api, project.id, slug)).toEqual([
      'control',
      'treatment',
      'legacy',
    ]);
  });

  test('refuses --yes from an agent, then removes with the approval it names', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-update') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const slug = uniqueName('flag');
    await seedStringFlag(api, project.id, slug);
    const env = { CLAUDECODE: '1' };

    const stop = await cli.run(
      ['flags', 'update', slug, '--remove-variant', 'treatment', '--yes'],
      { cwd, env }
    );

    expect(stop.exitCode, stop.stderr).toBe(2);
    expectApiWrites(stop, []);
    const payload = JSON.parse(stop.stdout) as {
      status: string;
      reason: string;
      data: { effectsDigest: string };
      next: Array<{ command: string }>;
    };
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
    });
    const next = payload.next[0]?.command ?? '';
    expect(next).toContain(`--confirm-name ${slug}`);
    expect(next).toContain('--effects-digest');
    expect(next).not.toContain('--yes');
    expect(await variantIds(api, project.id, slug)).toEqual([
      'control',
      'treatment',
      'legacy',
    ]);

    const approved = await cli.run(
      [
        'flags',
        'update',
        slug,
        '--remove-variant',
        'treatment',
        '--confirm-name',
        slug,
        '--effects-digest',
        payload.data.effectsDigest,
      ],
      { cwd, env }
    );

    expect(approved.exitCode, approved.stderr).toBe(0);
    expect(await variantIds(api, project.id, slug)).toEqual([
      'control',
      'legacy',
    ]);
  });
});
