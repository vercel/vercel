import fs from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectDeploymentFiles } from '../src/inspect-deployment-files';

describe('servePageAtRoot', () => {
  let cwd: string | undefined;

  afterEach(async () => {
    if (cwd) {
      await fs.remove(cwd);
      cwd = undefined;
    }
  });

  async function setup(files: Record<string, string>) {
    cwd = await fs.mkdtemp(join(tmpdir(), 'vercel-client-root-page-'));
    for (const [name, content] of Object.entries(files)) {
      await fs.outputFile(join(cwd, name), content);
    }
    return cwd;
  }

  async function uploadedPaths(
    path: string,
    servePageAtRoot: boolean | undefined = true
  ) {
    const summary = await inspectDeploymentFiles({ path, servePageAtRoot });
    return summary.files.map(file => ({ path: file.path, sha: file.sha }));
  }

  it('also uploads the only HTML page as index.html, sharing its content', async () => {
    const dir = await setup({
      'report.html': '<h1>report</h1>',
      'style.css': 'h1 {}',
      'img/logo.svg': '<svg/>',
    });

    const files = await uploadedPaths(dir);

    expect(files.map(file => file.path)).toEqual([
      'img/logo.svg',
      'index.html',
      'report.html',
      'style.css',
    ]);
    const sha = (path: string) => files.find(file => file.path === path)?.sha;
    expect(sha('index.html')).toBe(sha('report.html'));
  });

  it('accepts a .htm page', async () => {
    const dir = await setup({ 'Report.HTM': '<h1>report</h1>' });
    expect((await uploadedPaths(dir)).map(file => file.path)).toEqual([
      'index.html',
      'Report.HTM',
    ]);
  });

  it('aliases a lone INDEX.HTML, since paths are case-sensitive', async () => {
    const dir = await setup({ 'INDEX.HTML': '<h1>report</h1>' });
    const paths = (await uploadedPaths(dir)).map(file => file.path).sort();
    expect(paths).toEqual(['INDEX.HTML', 'index.html']);
  });

  it('also uploads a single file deploy of an HTML page as index.html', async () => {
    const dir = await setup({
      'report.html': '<h1>report</h1>',
      'other.html': 'not uploaded',
    });
    expect(
      (await uploadedPaths(join(dir, 'report.html'))).map(file => file.path)
    ).toEqual(['index.html', 'report.html']);
  });

  it.each([
    ['the option is off', { 'report.html': 'x' }, false],
    ['the site has index.html', { 'index.html': 'x', 'about.html': 'y' }, true],
    ['the site has index.htm', { 'index.htm': 'x' }, true],
    [
      'there is a root middleware.js',
      { 'report.html': 'x', 'middleware.js': 'y' },
      true,
    ],
    [
      'there is a root middleware.ts',
      { 'report.html': 'x', 'middleware.ts': 'y' },
      true,
    ],
    ['there are two pages', { 'report.html': 'x', 'about.html': 'y' }, true],
    ['the page is in a folder', { 'docs/report.html': 'x' }, true],
    ['a nested page exists', { 'report.html': 'x', 'docs/a.html': 'y' }, true],
    [
      'there is a package.json',
      { 'report.html': 'x', 'package.json': '{}' },
      true,
    ],
    ['there are functions', { 'report.html': 'x', 'api/hello.js': 'y' }, true],
    ['public/ is served', { 'report.html': 'x', 'public/logo.svg': 'y' }, true],
    ['there is no page', { 'notes.md': 'x' }, true],
  ] as const)('adds nothing when %s', async (_label, files, option) => {
    const dir = await setup(files);
    expect((await uploadedPaths(dir, option)).map(file => file.path)).toEqual(
      Object.keys(files).sort((a, b) => a.localeCompare(b))
    );
  });
});
