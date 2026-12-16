import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import { detectStaticSite } from '../../../src/util/static-site';
import { setupTmpDir } from '../../helpers/setup-unit-fixture';

async function setup(files: Record<string, string>) {
  const cwd = setupTmpDir();
  for (const [name, content] of Object.entries(files)) {
    await fs.outputFile(join(cwd, name), content);
  }
  return cwd;
}

describe('detectStaticSite', () => {
  it.each([
    ['a page with any name', { 'report.html': 'x' }],
    ['an index.html with assets', { 'index.html': 'x', 'style.css': 'y' }],
    ['a .htm page', { 'Report.HTM': 'x' }],
    ['an assets folder', { 'index.html': 'x', 'assets/logo.svg': 'y' }],
    [
      'a vercel.json that only routes',
      { 'index.html': 'x', 'vercel.json': '{"cleanUrls":true}' },
    ],
    [
      'a package.json only in a hidden or dependency folder',
      {
        'index.html': 'x',
        '.cache/package.json': '{}',
        'node_modules/x/package.json': '{}',
      },
    ],
  ])('serves the root for %s', async (_label, files) => {
    expect(await detectStaticSite(await setup(files))).toEqual({
      outputDirectory: '.',
    });
  });

  it('serves public/ when its pages are there', async () => {
    const cwd = await setup({ 'public/report.html': 'x', 'README.md': 'y' });
    expect(await detectStaticSite(cwd)).toEqual({ outputDirectory: 'public' });
  });

  it.each([
    ['there is a package.json', { 'index.html': 'x', 'package.json': '{}' }],
    ['there are functions', { 'index.html': 'x', 'api/hello.js': 'y' }],
    ['there is no page', { 'notes.md': 'x', 'style.css': 'y' }],
    ['the only page is in a subfolder', { 'docs/index.html': 'x' }],
    [
      'public/ exists without a page',
      { 'index.html': 'x', 'public/logo.svg': 'y' },
    ],
    [
      'a subfolder holds the real app',
      { 'index.html': 'placeholder', 'web/package.json': '{}' },
    ],
    [
      'vercel.json uses legacy builds',
      {
        'index.html': 'x',
        'vercel.json': '{"builds":[{"src":"*.html","use":"@vercel/static"}]}',
      },
    ],
    [
      'vercel.json sets a build command',
      { 'index.html': 'x', 'vercel.json': '{"buildCommand":"make"}' },
    ],
    [
      'vercel.json sets a framework',
      { 'index.html': 'x', 'vercel.json': '{"framework":"vite"}' },
    ],
    [
      'vercel.json sets an output directory',
      { 'index.html': 'x', 'vercel.json': '{"outputDirectory":"site"}' },
    ],
    [
      'vercel.json is not valid JSON',
      { 'index.html': 'x', 'vercel.json': '{' },
    ],
  ])('is not a static site when %s', async (_label, files) => {
    expect(await detectStaticSite(await setup(files))).toBeNull();
  });

  it('is not a static site when the folder is missing', async () => {
    expect(await detectStaticSite(join(setupTmpDir(), 'missing'))).toBeNull();
  });
});
