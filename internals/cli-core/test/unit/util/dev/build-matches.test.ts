import { describe, expect, it } from 'vitest';
import { getBuildMatches } from '../../../../src/util/dev/builder';
import type DevServer from '../../../../src/util/dev/server';

const devServer = {
  getExtensionlessFile: () => false,
} as unknown as DevServer;

async function matchedSrcs(builds: unknown, fileList: string[]) {
  const matches = await getBuildMatches(
    { builds } as any,
    '/project',
    devServer,
    fileList
  );
  return matches.map(match => match.src).sort();
}

describe('getBuildMatches()', () => {
  it('skips static files matching `excludeFiles`', async () => {
    expect(
      await matchedSrcs(
        [
          {
            src: '**',
            use: '@vercel/static',
            config: { excludeFiles: ['drafts/**', '**/*.map'] },
          },
        ],
        ['index.html', 'drafts/index.html', 'drafts/wip.html', 'app.js.map']
      )
    ).toEqual(['index.html']);
  });

  it('does not compile `excludeFiles` for a static rule without files', async () => {
    // minimatch throws for patterns over 64 KB, so this only passes when the
    // unused rule's patterns are never compiled.
    expect(
      await matchedSrcs(
        [
          { src: '**', use: '@vercel/static' },
          {
            src: 'missing/**',
            use: '@vercel/static',
            config: { excludeFiles: 'x'.repeat(70 * 1024) },
          },
        ],
        ['index.html']
      )
    ).toEqual(['index.html']);
  });

  it('keeps every static file without `excludeFiles`', async () => {
    expect(
      await matchedSrcs(
        [{ src: '**', use: '@vercel/static' }],
        ['index.html', 'drafts/wip.html']
      )
    ).toEqual(['drafts/wip.html', 'index.html']);
  });
});
