import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expect, test } from '../../../src/test.ts';
import { createdFiles } from './setup.ts';

// `vercel deploy --prebuilt` (packages/client/src/utils/index.ts and
// src/util/deploy/prebuilt-reference-warning.ts). The CLI uploads the prebuilt
// output and the files that the output references. It skips a referenced file
// that a source exclusion matches, and reports that file.

describe('deploy --prebuilt', () => {
  test('skips a redirects file that `.vercelignore` excludes, and lists it in `warnings`', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('prebuilt') },
    });
    const cwd = tmpDir();
    const write = (file: string, content: string) => {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), content);
    };
    write('.vercel/output/config.json', '{"version":3}');
    write('.vercel/output/static/index.html', '<h1>Home</h1>\n');
    write('vercel.json', JSON.stringify({ bulkRedirectsPath: 'redirects' }));
    write('redirects/a.csv', '/a,/b\n');
    write('redirects/old.csv', '/c,/d\n');
    write('.vercelignore', 'old.csv\n');

    const r = await cli.run(
      [
        'deploy',
        '--prebuilt',
        '--project',
        project.name,
        '--yes',
        '--no-wait',
        '--json',
      ],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);

    const headline =
      'A source exclusion matches 1 path that this prebuilt deployment references. The CLI skipped it.';
    const result = JSON.parse(r.stdout) as { id: string; warnings: unknown };
    expect(result.warnings).toEqual([
      {
        reason: 'prebuilt_reference_skipped',
        message: [
          headline,
          '',
          '  redirects/old.csv (`.vercelignore` rule)',
          '',
          'To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
        ].join('\n'),
      },
    ]);
    expect(r.stderr).toContain(`! ${headline}`);

    const creations = createdFiles(r.requests);
    expect(creations.length).toBeGreaterThan(0);
    for (const files of creations) {
      expect(files).toEqual([
        '.vercel/output/config.json',
        '.vercel/output/static/index.html',
        'redirects/a.csv',
      ]);
    }

    // The API made a prebuilt deployment from that request.
    const deployment = await api<{ id: string; prebuilt?: boolean }>(
      `/v13/deployments/${result.id}`
    );
    expect(deployment).toMatchObject({ id: result.id, prebuilt: true });
  });
});
