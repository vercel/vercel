import { describe, expect, it } from 'vitest';
import { readdir } from 'fs/promises';
import fs from 'fs-extra';
import type { VercelConfig } from '@vercel/client';
import { join } from 'path';
import {
  aliasLonePageInOutput,
  isStaticFolderDeploy,
} from '../../../../src/util/deploy/static-folder';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

// What `vercel build` writes for a plain HTML folder.
const plainBuilds = JSON.stringify({
  builds: [{ src: '**', use: '@vercel/static' }],
});
const plainConfig = JSON.stringify({
  version: 3,
  routes: [
    { handle: 'error' },
    { status: 404, src: '^(?!/api).*$', dest: '/404.html' },
  ],
});

async function setupOutput(files: Record<string, string>) {
  const output = join(setupTmpDir(), '.vercel/output');
  const withDefaults = {
    'builds.json': plainBuilds,
    'config.json': plainConfig,
    ...files,
  };
  for (const [name, content] of Object.entries(withDefaults)) {
    await fs.outputFile(join(output, name), content);
  }
  return output;
}

const staticFiles = async (output: string) =>
  (await fs.readdir(join(output, 'static'))).sort();

describe('aliasLonePageInOutput', () => {
  it('writes the only page as index.html', async () => {
    const output = await setupOutput({
      'static/report.html': '<h1>report</h1>',
      'static/style.css': 'h1 {}',
    });
    await aliasLonePageInOutput(output);
    expect(await staticFiles(output)).toEqual([
      'index.html',
      'report.html',
      'style.css',
    ]);
    expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
      '<h1>report</h1>'
    );
  });

  it('aliases output whose routes are all in the error phase or absent', async () => {
    const output = await setupOutput({
      'static/report.html': 'x',
      'config.json': JSON.stringify({ version: 3 }),
    });
    await aliasLonePageInOutput(output);
    expect(await staticFiles(output)).toContain('index.html');
  });

  it('serves a lone INDEX.HTML at / on any disk', async () => {
    const output = await setupOutput({ 'static/INDEX.HTML': 'x' });
    await aliasLonePageInOutput(output);
    // Case-insensitive disks keep only index.html; others keep both.
    expect(await staticFiles(output)).toContain('index.html');
  });

  it.each([
    [
      'there are functions',
      { 'static/report.html': 'x', 'functions/a.func/index.js': '' },
    ],
    [
      'there are two pages',
      { 'static/report.html': 'x', 'static/about.html': 'y' },
    ],
    ['the page is nested', { 'static/docs/report.html': 'x' }],
    ['index.html exists', { 'static/index.html': 'x' }],
    ['there is no static output', { 'static/.keep': '' }],
    [
      'a package.json build made it',
      {
        'static/report.html': 'x',
        'builds.json': JSON.stringify({
          builds: [{ src: 'package.json', use: '@vercel/static-build' }],
        }),
      },
    ],
    [
      'a route guards the page before the error phase',
      {
        'static/report.html': 'x',
        'config.json': JSON.stringify({
          version: 3,
          routes: [
            {
              src: '/report.html',
              missing: [{ type: 'cookie', key: 'pass' }],
              status: 403,
            },
            { handle: 'error' },
          ],
        }),
      },
    ],
    [
      'there is no builds.json',
      { 'static/report.html': 'x', 'builds.json': 'not json' },
    ],
  ])('adds nothing when %s', async (_label, files) => {
    const output = await setupOutput(files);
    const list = async () =>
      (await fs.pathExists(join(output, 'static')))
        ? await readdir(join(output, 'static'), { recursive: true })
        : [];
    const before = await list();
    await aliasLonePageInOutput(output);
    expect(await list()).toEqual(before);
  });
});

describe('isStaticFolderDeploy', () => {
  const cases: [
    Parameters<typeof isStaticFolderDeploy>[0],
    VercelConfig,
    string | null,
    boolean,
  ][] = [
    [{}, {}, null, true],
    [{ framework: 'vite' }, {}, null, false],
    [{ buildCommand: 'make' }, {}, null, false],
    [{ outputDirectory: 'site' }, {}, null, false],
    [{ outputDirectory: '.' }, {}, null, true],
    [{}, {}, 'apps/web', false],
    [{}, { proxy: { entrypoint: 'gate.js' } }, null, false],
    [{}, { rewrites: [{ source: '/', destination: '/a' }] }, null, false],
    [{ framework: 'vite' }, { framework: null }, null, true],
  ];
  it.each(
    cases
  )('project %o, vercel.json %o, root %s -> %s', (project, local, root, expected) => {
    expect(isStaticFolderDeploy(project, local, root)).toBe(expected);
  });
});
