import { realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import fs from 'fs-extra';
import tar from 'tar-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { continueDeployment } from '../src/continue';
import buildCreateDeployment from '../src/create-deployment';
import { collectDeploymentFiles } from '../src/collect-deployment-files';
import { inspectDeploymentFiles } from '../src/inspect-deployment-files';
import { buildFileTree } from '../src/utils';

const OUTPUT_CONFIG = '.vercel/output/config.json';
const VC_CONFIG = '.vercel/output/functions/api.func/.vc-config.json';
const EXCLUDED = 'PREBUILT_BULK_REDIRECTS_EXCLUDED';
const NO_UPLOAD =
  'The CLI does not upload a path that a source exclusion matches.';
const noop = () => {};

type Extra = { bulkRedirectsPath?: string; rootDirectory?: string };

// U+017F folds to `s` on a file system that ignores case, for example APFS.
const foldsNames = (() => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'prebuilt-fold-'));
  try {
    fs.writeFileSync(join(dir, 's'), '');
    return fs.existsSync(join(dir, '\u017f'));
  } finally {
    fs.removeSync(dir);
  }
})();

describe('prebuilt references and source exclusions', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(join(tmpdir(), 'prebuilt-references-'));
    await write({ [OUTPUT_CONFIG]: '{"version":3}' });
  });

  afterEach(async () => {
    await fs.remove(cwd);
    await fs.remove(`${cwd}-extracted`);
  });

  async function write(files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
      await fs.outputFile(join(cwd, name), content);
    }
  }

  // A junction on Windows, where a symbolic link needs a privilege.
  const linkDirectory = (target: string, link: string) =>
    fs.symlink(join(cwd, target), join(cwd, link), 'junction');

  const options = (extra: Extra = {}) => ({
    isDirectory: true,
    prebuilt: true,
    vercelOutputDir: join(cwd, '.vercel/output'),
    ...extra,
  });

  async function collect(extra: Extra = {}) {
    const { fileList, referenceWarning } = await buildFileTree(
      cwd,
      options(extra),
      noop
    );
    const uploaded = fileList
      .map(file => relative(cwd, file).split(sep).join('/'))
      .sort();
    return { uploaded, referenceWarning };
  }

  it.each([
    '.vercelignore',
    '.nowignore',
  ] as const)('stops when %s excludes the bulk redirects file', async ignoreFile => {
    await write({
      'redirects.json': '[]',
      [ignoreFile]: 'node_modules\nredirects.json\n',
    });

    await expect(
      collect({ bulkRedirectsPath: 'redirects.json' })
    ).rejects.toMatchObject({
      code: EXCLUDED,
      message: `The bulk redirects path "redirects.json" matches the rule \`redirects.json\` (\`${ignoreFile}:2\`). ${NO_UPLOAD} Remove the rule, or move the redirects to a different path.`,
    });
  });

  it.each([
    '.env.local',
    '.env.production.local',
    'config/.env.local',
    '.ENV.LOCAL',
    '.git/config',
    'nested/.git/config',
    '.gitmodules',
    '.vercel/project.json',
    '.vercel/.env.production.local',
    'apps/web/.vercel/project.json',
    '.now/project.json',
  ])('stops when the bulk redirects file is %s (sensitive default)', async file => {
    await write({ [file]: 'secret' });

    await expect(collect({ bulkRedirectsPath: file })).rejects.toMatchObject({
      code: EXCLUDED,
      message: `The bulk redirects path "${file}" matches a default source exclusion. ${NO_UPLOAD} Move the redirects to a different path.`,
    });
  });

  it.each([
    '.git',
    '.vercel',
    'nested/.svn',
  ])('stops when the bulk redirects directory is %s (sensitive default)', async dir => {
    await write({ [`${dir}/a.csv`]: 'secret' });

    await expect(collect({ bulkRedirectsPath: dir })).rejects.toMatchObject({
      code: EXCLUDED,
    });
  });

  it('applies the exclusions to the path below the root directory', async () => {
    await write({
      'apps/web/redirects.json': '[]',
      'apps/web/.vercel/output/config.json': '{"version":3}',
      '.vercelignore': '/apps/web/redirects.json\n',
    });

    await expect(
      buildFileTree(
        cwd,
        {
          isDirectory: true,
          prebuilt: true,
          vercelOutputDir: join(cwd, 'apps/web/.vercel/output'),
          rootDirectory: 'apps/web',
          bulkRedirectsPath: 'redirects.json',
        },
        noop
      )
    ).rejects.toMatchObject({ code: EXCLUDED });
  });

  it('applies the exclusions to each file of a bulk redirects directory', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/nested/b.json': 'b',
      'redirects/keep/.env': 'not a default',
      'redirects/keep.bak': 'negated',
      'redirects/.env.local': 'secret',
      'redirects/.env.staging.local': 'secret',
      'redirects/nested/.env.local': 'secret',
      'redirects/.git/config': 'secret',
      'redirects/.vercel/project.json': 'secret',
      'redirects/private.csv': 'secret',
      'redirects/drafts/c.csv': 'secret',
      'redirects/old.bak': 'secret',
      '.vercelignore': 'private.csv\n/redirects/drafts\n*.bak\n!keep.bak\n',
    });

    const { uploaded, referenceWarning } = await collect({
      bulkRedirectsPath: 'redirects',
    });

    expect(uploaded).toEqual([
      OUTPUT_CONFIG,
      'redirects/a.csv',
      'redirects/keep.bak',
      'redirects/keep/.env',
      'redirects/nested/b.json',
    ]);
    expect(referenceWarning).toBe(
      [
        'Source exclusions match 8 paths that this prebuilt deployment references. The CLI skipped them.',
        '',
        '  redirects/.env.local (default exclusion)',
        '  redirects/.env.staging.local (default exclusion)',
        '  redirects/.git (default exclusion)',
        '  redirects/.vercel (default exclusion)',
        '  redirects/drafts (`.vercelignore` rule)',
        '  redirects/nested/.env.local (default exclusion)',
        '  redirects/old.bak (`.vercelignore` rule)',
        '  redirects/private.csv (`.vercelignore` rule)',
        '',
        'To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
      ].join('\n')
    );
  });

  it('keeps excluded bulk redirects files out of the manifest and the archive', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/.env.local': 'TOKEN=canary-default',
      'redirects/private.csv': 'canary-user-rule',
      '.vercelignore': 'private.csv\n',
    });

    const { filesMap } = await collectDeploymentFiles(
      cwd,
      options({ bulkRedirectsPath: 'redirects' }),
      noop
    );
    const names = [...filesMap.values()]
      .flatMap(file => file.names)
      .map(name => relative(cwd, name).split(sep).join('/'))
      .sort();
    expect(names).toEqual([OUTPUT_CONFIG, 'redirects/a.csv']);

    const { filesMap: archive } = await collectDeploymentFiles(
      cwd,
      { ...options({ bulkRedirectsPath: 'redirects' }), archive: 'tgz' },
      noop
    );
    const extracted = `${cwd}-extracted`;
    await fs.ensureDir(extracted);
    await pipeline(
      Readable.from([...archive.values()].map(file => file.data!)),
      createGunzip(),
      tar.extract(extracted)
    );
    expect(await fs.readFile(join(extracted, 'redirects/a.csv'), 'utf8')).toBe(
      'a'
    );
    expect(await fs.pathExists(join(extracted, 'redirects/.env.local'))).toBe(
      false
    );
    expect(await fs.pathExists(join(extracted, 'redirects/private.csv'))).toBe(
      false
    );
  });

  it('stops when the exclusions match each file of the bulk redirects directory', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/b.csv': 'b',
      '.vercelignore': '*.csv\n',
    });

    await expect(
      collect({ bulkRedirectsPath: 'redirects' })
    ).rejects.toMatchObject({
      code: EXCLUDED,
      message: `Source exclusions match each file in the bulk redirects path "redirects". ${NO_UPLOAD} Remove the rules from \`.vercelignore\`, or move the redirects to a different path.`,
    });
  });

  it('stops when the exclusions leave only empty directories', async () => {
    await write({
      'redirects/2024/a.csv': 'a',
      'redirects/2025/b.csv': 'b',
      '.vercelignore': '*.csv\n',
    });

    await expect(
      collect({ bulkRedirectsPath: 'redirects' })
    ).rejects.toMatchObject({
      code: EXCLUDED,
      message: expect.stringContaining('match each file'),
    });
  });

  it('does not stop for a bulk redirects directory with no entry', async () => {
    await fs.ensureDir(join(cwd, 'redirects'));

    expect(await collect({ bulkRedirectsPath: 'redirects' })).toEqual({
      uploaded: [OUTPUT_CONFIG],
      referenceWarning: undefined,
    });
  });

  it('does not let a user negation include a sensitive default again', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/.env.local': 'secret',
      'redirects/.git/config': 'secret',
      'redirects/.vercel/project.json': 'secret',
      '.vercelignore':
        '.env.local\n!.env.local\n.git\n!.git\n.vercel\n!.vercel\n!redirects/.env.local\n',
    });

    const { uploaded } = await collect({ bulkRedirectsPath: 'redirects' });

    expect(uploaded).toEqual([OUTPUT_CONFIG, 'redirects/a.csv']);
  });

  it('names no ignore file in the fix when only default exclusions match', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/.env.local': 'secret',
    });

    const { referenceWarning } = await collect({
      bulkRedirectsPath: 'redirects',
    });

    expect(referenceWarning).toBe(
      [
        'A source exclusion matches 1 path that this prebuilt deployment references. The CLI skipped it.',
        '',
        '  redirects/.env.local (default exclusion)',
        '',
        'To upload a skipped path, move or rename the file.',
      ].join('\n')
    );
  });

  it('uploads no sensitive default when the bulk redirects path is the root', async () => {
    await write({
      'redirects.csv': 'a',
      'src/index.js': 'code',
      '.env': 'not a default',
      '.env.local': 'secret',
      '.git/config': 'secret',
      '.vercel/project.json': 'secret',
      '.vercel/.env.preview.local': 'secret',
    });

    const { uploaded } = await collect({ bulkRedirectsPath: '.' });

    expect(uploaded).toEqual([
      '.env',
      OUTPUT_CONFIG,
      'redirects.csv',
      'src/index.js',
    ]);
  });

  it('applies the exclusions to the target of a linked directory', async () => {
    await write({
      '.git/config': 'canary',
      'private/x.csv': 'canary',
      'data/a.csv': 'a',
      '.vercelignore': '/private\n',
    });
    await linkDirectory('.git', 'vcs');
    await linkDirectory('private', 'aliased');
    await linkDirectory('data', 'redirects');

    for (const bulkRedirectsPath of ['vcs', 'vcs/config']) {
      await expect(collect({ bulkRedirectsPath })).rejects.toMatchObject({
        code: EXCLUDED,
        message: expect.stringContaining('a default source exclusion'),
      });
    }
    for (const bulkRedirectsPath of ['aliased', 'aliased/x.csv']) {
      await expect(collect({ bulkRedirectsPath })).rejects.toMatchObject({
        code: EXCLUDED,
        message: expect.stringContaining(
          'matches the rule `/private` (`.vercelignore:1`)'
        ),
      });
    }
    // A link to a directory that no exclusion matches stays valid.
    expect(await collect({ bulkRedirectsPath: 'redirects' })).toEqual({
      uploaded: [OUTPUT_CONFIG, 'redirects/a.csv'],
      referenceWarning: undefined,
    });
  });

  it('does not follow a linked directory in a bulk redirects directory', async () => {
    await write({ '.git/config': 'canary', 'redirects/a.csv': 'a' });
    await linkDirectory('.git', 'redirects/link');

    const { filesMap } = await collectDeploymentFiles(
      cwd,
      options({ bulkRedirectsPath: 'redirects' }),
      noop
    );

    const names = [...filesMap.values()]
      .flatMap(file => file.names)
      .map(name => relative(cwd, name).split(sep).join('/'));
    expect(names).not.toContain('redirects/link/config');
    for (const file of filesMap.values()) {
      expect(String(file.data)).not.toContain('canary');
    }
  });

  it.skipIf(!foldsNames)(
    'applies the exclusions to the on-disk name of an alias spelling',
    async () => {
      const alias = (name: string) => name.replace('s', '\u017f');
      await write({
        '.svn/entries': 'canary',
        'secrets.csv': 'canary',
        '.vercelignore': 'secrets.csv\n',
      });

      for (const bulkRedirectsPath of ['.svn/entries', 'secrets.csv']) {
        await expect(
          collect({ bulkRedirectsPath: alias(bulkRedirectsPath) })
        ).rejects.toMatchObject({ code: EXCLUDED });
      }
    }
  );

  it('stops when the file system cannot give the on-disk path', async () => {
    await write({ 'redirects.json': '[]' });
    const native = realpathSync.native;
    const spy = vi.spyOn(realpathSync, 'native').mockImplementation(((
      path: string
    ) => {
      if (String(path).endsWith('redirects.json')) {
        throw Object.assign(new Error('ENAMETOOLONG'), {
          code: 'ENAMETOOLONG',
        });
      }
      return native(path);
    }) as typeof realpathSync.native);
    try {
      await expect(
        collect({ bulkRedirectsPath: 'redirects.json' })
      ).rejects.toMatchObject({
        code: EXCLUDED,
        message: expect.stringContaining(
          'cannot find the on-disk path of the bulk redirects path "redirects.json"'
        ),
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')(
    'matches a sensitive default name that holds a line break',
    async () => {
      const file = '.env.a\nb.local';
      await write({ [file]: 'secret' });

      await expect(collect({ bulkRedirectsPath: file })).rejects.toMatchObject({
        code: EXCLUDED,
      });
    }
  );

  it('keeps a bulk redirects file that is in the prebuilt output directory', async () => {
    await write({
      '.vercel/output/redirects.json': '[]',
      '.vercelignore': '.vercel\n',
    });

    const { uploaded, referenceWarning } = await collect({
      bulkRedirectsPath: '.vercel/output/redirects.json',
    });

    expect(new Set(uploaded)).toEqual(
      new Set([OUTPUT_CONFIG, '.vercel/output/redirects.json'])
    );
    expect(referenceWarning).toBeUndefined();
  });

  it('uploads bulk redirects that no exclusion matches, with no warning', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects.json': '[]',
      '.vercelignore': 'node_modules\n*.log\n',
    });

    expect(await collect({ bulkRedirectsPath: 'redirects' })).toEqual({
      uploaded: [OUTPUT_CONFIG, 'redirects/a.csv'],
      referenceWarning: undefined,
    });
    expect(await collect({ bulkRedirectsPath: 'redirects.json' })).toEqual({
      uploaded: [OUTPUT_CONFIG, 'redirects.json'],
      referenceWarning: undefined,
    });
  });

  it('skips a microfrontends config that `.vercelignore` excludes', async () => {
    await write({ 'microfrontends.json': '{"applications":{}}' });
    expect((await collect()).uploaded).toEqual([
      OUTPUT_CONFIG,
      'microfrontends.json',
    ]);

    await write({ '.vercelignore': 'microfrontends.json\n' });
    const { uploaded, referenceWarning } = await collect();

    expect(uploaded).toEqual([OUTPUT_CONFIG]);
    expect(referenceWarning).toBe(
      [
        'A source exclusion matches 1 path that this prebuilt deployment references. The CLI skipped it.',
        '',
        '  microfrontends.json (`.vercelignore` rule)',
        '',
        'To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
      ].join('\n')
    );
  });

  it('keeps the `filePathMap` rules: env files and builder directories upload, dependency exceptions hold', async () => {
    const kept = [
      '.env.local',
      '.env.production.local',
      '.vercel/python/.venv/lib/site.py',
      'node_modules/dep/index.js',
    ];
    await write({
      ...Object.fromEntries(kept.map(file => [file, file])),
      'ignored.js': 'ignored',
      '.vercelignore': 'node_modules\nignored.js\n',
      [VC_CONFIG]: JSON.stringify({
        handler: 'index.js',
        filePathMap: Object.fromEntries(
          [...kept, 'ignored.js'].map(file => [file, file])
        ),
      }),
    });

    const { fileList, warning, referenceWarning } = await buildFileTree(
      cwd,
      options(),
      noop
    );
    const uploaded = fileList
      .map(file => relative(cwd, file).split(sep).join('/'))
      .sort();

    expect(uploaded).toEqual([OUTPUT_CONFIG, VC_CONFIG, ...kept].sort());
    expect(warning).toContain('  ignored.js (matched `.vercelignore:2`');
    expect(referenceWarning).toBeUndefined();
  });

  it('replaces control characters in the warning and in the error', async () => {
    // Windows rejects C0 characters in a file name, so a rule holds that one.
    const name = 'redirects/x\u009b2Kspoof\u202e.tmp';
    await write({
      [name]: 'x',
      'redirects/a.csv': 'a',
      'redirects.csv': 'a',
      '.vercelignore': '*.tmp\n[r\u001b]edirects.csv\n',
    });

    const { referenceWarning } = await collect({
      bulkRedirectsPath: 'redirects',
    });
    expect(referenceWarning).toContain(
      '  redirects/x?2Kspoof?.tmp (`.vercelignore` rule)'
    );
    expect(referenceWarning).not.toMatch(/[\u001b\u009b\u202e]/);

    const error = await collect({ bulkRedirectsPath: 'redirects.csv' }).catch(
      (err: Error) => err
    );
    expect(error).toMatchObject({
      code: EXCLUDED,
      message: expect.stringContaining(
        'matches the rule `[r?]edirects.csv` (`.vercelignore:2`)'
      ),
    });
    expect((error as Error).message).not.toMatch(/[\u001b]/);
  });

  it('lists at most 20 skipped paths in the warning', async () => {
    await write({
      ...Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [`redirects/${i}.tmp`, 'x'])
      ),
      'redirects/a.csv': 'a',
      '.vercelignore': '*.tmp\n',
    });

    const { uploaded, referenceWarning } = await collect({
      bulkRedirectsPath: 'redirects',
    });

    expect(uploaded).toEqual([OUTPUT_CONFIG, 'redirects/a.csv']);
    expect(referenceWarning).toContain('match 25 paths');
    expect(referenceWarning?.match(/ rule\)/g)).toHaveLength(20);
    expect(referenceWarning).toContain('  …and 5 more');
  });

  it('yields the warning as a deployment event before the upload', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/old.csv': 'old',
      '.vercelignore': 'old.csv',
    });
    const createDeployment = buildCreateDeployment();
    const events: { type: string; payload: unknown; code?: string }[] = [];

    for await (const event of createDeployment({
      token: 'token',
      path: cwd,
      prebuilt: true,
      vercelOutputDir: join(cwd, '.vercel/output'),
      bulkRedirectsPath: 'redirects',
    })) {
      events.push(event);
      if (event.type === 'hashes-calculated') break;
    }

    expect(events.map(event => event.type)).toEqual([
      'warning',
      'hashes-calculated',
    ]);
    expect(events[0].code).toBe('PREBUILT_REFERENCE_SKIPPED');
    expect(events[0].payload).toContain(
      '  redirects/old.csv (`.vercelignore` rule)'
    );
  });

  it('yields the warning with its code from `continueDeployment`', async () => {
    await write({
      'microfrontends.json': '{"applications":{}}',
      '.vercelignore': 'microfrontends.json',
    });

    for await (const event of continueDeployment({
      apiUrl: 'https://api.vercel.com',
      token: 'token',
      deploymentId: 'dpl_test',
      path: cwd,
    })) {
      // The warning comes first, before any request.
      expect(event).toMatchObject({
        type: 'warning',
        code: 'PREBUILT_REFERENCE_SKIPPED',
        payload: expect.stringContaining(
          '  microfrontends.json (`.vercelignore` rule)'
        ),
      });
      break;
    }
    expect.assertions(1);
  });

  it('returns the warning in the dry-run summary', async () => {
    await write({
      'redirects/a.csv': 'a',
      'redirects/old.csv': 'old',
      '.vercelignore': 'old.csv',
    });

    const summary = await inspectDeploymentFiles({
      path: cwd,
      prebuilt: true,
      vercelOutputDir: join(cwd, '.vercel/output'),
      bulkRedirectsPath: 'redirects',
    });

    expect(summary.files.map(file => file.path)).toEqual([
      OUTPUT_CONFIG,
      'redirects/a.csv',
    ]);
    expect(summary.warning).toBeUndefined();
    expect(summary.referenceWarning).toContain(
      '  redirects/old.csv (`.vercelignore` rule)'
    );
  });

  it('rejects the deployment before the upload when the bulk redirects path is excluded', async () => {
    await write({ '.env.local': 'TOKEN=canary' });
    const createDeployment = buildCreateDeployment();
    const events: string[] = [];

    await expect(
      (async () => {
        for await (const event of createDeployment({
          token: 'token',
          path: cwd,
          prebuilt: true,
          vercelOutputDir: join(cwd, '.vercel/output'),
          bulkRedirectsPath: '.env.local',
        })) {
          events.push(event.type);
        }
      })()
    ).rejects.toMatchObject({ code: EXCLUDED });
    expect(events).toEqual([]);
  });
});
