import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expect, test } from '../../../src/test.ts';
import { createdFiles } from './setup.ts';

// `vercel deploy <file>` (src/commands/deploy/index.ts and
// src/util/deploy/single-file.ts). A file deploy uploads prebuilt static
// output, so the API stores the file as an asset and builds nothing.

/**
 * The fields of `GET /v13/deployments/:id` that show what the API made. A
 * deployment that is ready as instant static had no build: the API stored its
 * files as assets in the create request.
 */
interface ApiDeployment {
  readyState: string;
  prebuilt?: boolean;
  isInstantStatic?: boolean;
  meta?: Record<string, string>;
}

describe('deploy <file>', () => {
  // At the root of a source upload, the build runs `middleware.ts` as Routing
  // Middleware. As prebuilt static output, the name is only an asset path.
  test('deploys a file named middleware.ts as a static asset, with no build', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('file') },
    });
    const file = join(tmpDir(), 'middleware.ts');
    writeFileSync(
      file,
      'export default () => new Response("middleware ran");\n'
    );

    const r = await cli.run([
      'deploy',
      file,
      '--project',
      project.name,
      '--prod',
      '--no-wait',
      '--json',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);

    const creations = createdFiles(r.requests);
    expect(creations.length).toBeGreaterThan(0);
    for (const files of creations) {
      expect(files).toEqual([
        '.vercel/output/config.json',
        '.vercel/output/static/middleware.ts',
      ]);
    }

    const { id } = JSON.parse(r.stdout) as { id: string };
    const deployment = await api<ApiDeployment>(`/v13/deployments/${id}`);
    expect(deployment).toMatchObject({
      readyState: 'READY',
      prebuilt: true,
      isInstantStatic: true,
      meta: { singleFile: '1' },
    });
  });

  test('deploys an HTML page under its own name and as index.html', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('file') },
    });
    const file = join(tmpDir(), 'report.html');
    writeFileSync(file, '<h1>Report</h1>\n');

    const r = await cli.run([
      'deploy',
      file,
      '--project',
      project.name,
      '--prod',
      '--no-wait',
      '--json',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);

    expect(createdFiles(r.requests).at(-1)).toEqual([
      '.vercel/output/config.json',
      '.vercel/output/static/index.html',
      '.vercel/output/static/report.html',
    ]);

    const { id } = JSON.parse(r.stdout) as { id: string };
    const deployment = await api<ApiDeployment>(`/v13/deployments/${id}`);
    expect(deployment).toMatchObject({
      readyState: 'READY',
      prebuilt: true,
      isInstantStatic: true,
      meta: { singleFile: '1' },
    });
  });
});
