import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import fs from 'fs-extra';
import { expect, it } from 'vitest';
import { buildFileTree } from '../src/utils';

// Keep this test alone in its file. `ignore` keeps each compiled pattern for
// the process: after a positive `.vercel` rule, the negation `!.vercel`
// includes each file below `.vercel` again. A test that compiles the positive
// rule first changes this result.
it('keeps a `filePathMap` file ignored when the ignore file negates a sensitive default', async () => {
  const cwd = await fs.mkdtemp(join(tmpdir(), 'prebuilt-negation-'));
  const vcConfig = '.vercel/output/functions/api.func/.vc-config.json';
  const files = ['.vercel/builders/x.js', '.now/cache/x.js', '.env.local/x.js'];
  try {
    for (const file of files) {
      await fs.outputFile(join(cwd, file), file);
    }
    await fs.outputFile(
      join(cwd, '.vercelignore'),
      'x.js\n!.vercel\n!.now\n!.env.local\n'
    );
    await fs.outputJson(join(cwd, vcConfig), {
      handler: 'index.js',
      filePathMap: Object.fromEntries(files.map(file => [file, file])),
    });

    const { fileList, warning } = await buildFileTree(
      cwd,
      {
        isDirectory: true,
        prebuilt: true,
        vercelOutputDir: join(cwd, '.vercel/output'),
      },
      () => {}
    );

    expect(
      fileList.map(file => relative(cwd, file).split(sep).join('/'))
    ).toEqual([vcConfig]);
    for (const file of files) {
      expect(warning).toContain(
        `  ${file} (matched \`.vercelignore:1\`: \`x.js\`)`
      );
    }
  } finally {
    await fs.remove(cwd);
  }
});
