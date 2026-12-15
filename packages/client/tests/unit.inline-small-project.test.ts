import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { FilesMap } from '../src/utils/hashes';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));

vi.mock('../src/utils', async () => {
  const actual = await vi.importActual('../src/utils');
  return { ...actual, fetchApi: mockFetch };
});

import { deploy } from '../src/deploy';
import { prepareFiles, shouldInlineSmallProject } from '../src/utils';

const FILE = 0o100644;
const DIR = 0o040755;
const SYMLINK = 0o120777;

function files(
  entries: Array<{ name: string; data?: Buffer; mode?: number; sha?: string }>
): FilesMap {
  return new Map(
    entries.map((entry, i) => [
      entry.sha ?? (entry.mode === DIR ? undefined : `sha${i}`),
      {
        names: [`/project/${entry.name}`],
        data: entry.data,
        mode: entry.mode ?? FILE,
        size: entry.data?.byteLength,
      },
    ])
  );
}

const app = () =>
  files([
    { name: 'package.json', data: Buffer.from('{"name":"app"}') },
    { name: 'src/index.js', data: Buffer.from('console.log(1)') },
    { name: 'public', mode: DIR },
  ]);

describe('shouldInlineSmallProject()', () => {
  it('inlines a small project of any file type', () => {
    expect(shouldInlineSmallProject(app())).toBe(true);
  });

  it('keeps projects over 1 MB on the SHA path', () => {
    const big = files([
      { name: 'a.js', data: Buffer.alloc(600 * 1024) },
      { name: 'b.js', data: Buffer.alloc(600 * 1024) },
    ]);
    expect(shouldInlineSmallProject(big)).toBe(false);
  });

  it('counts a file once per path it is deployed to', () => {
    const map: FilesMap = new Map([
      [
        'sha',
        {
          names: ['/project/a.js', '/project/b.js'],
          data: Buffer.alloc(600 * 1024),
          mode: FILE,
          size: 600 * 1024,
        },
      ],
    ]);
    expect(shouldInlineSmallProject(map)).toBe(false);
  });

  it('keeps symlinks and streamed large files on the SHA path', () => {
    expect(
      shouldInlineSmallProject(
        files([{ name: 'link', data: Buffer.from('target'), mode: SYMLINK }])
      )
    ).toBe(false);
    expect(shouldInlineSmallProject(files([{ name: 'huge.bin' }]))).toBe(false);
  });

  it('does not inline a set with only directories', () => {
    expect(
      shouldInlineSmallProject(files([{ name: 'empty', mode: DIR }]))
    ).toBe(false);
  });

  it('prepares every regular file inline and leaves directories as entries', () => {
    expect(
      prepareFiles(app(), { isDirectory: true, path: '/project' }, true)
    ).toEqual([
      {
        file: 'package.json',
        data: Buffer.from('{"name":"app"}').toString('base64'),
        encoding: 'base64',
        mode: FILE,
      },
      {
        file: 'src/index.js',
        data: Buffer.from('console.log(1)').toString('base64'),
        encoding: 'base64',
        mode: FILE,
      },
      { file: 'public', size: undefined, mode: DIR, sha: undefined },
    ]);
  });
});

describe('deploy() file preparation', () => {
  const ok = {
    ok: true,
    status: 200,
    headers: new Map(),
    json: async () => ({
      id: 'dpl_1',
      readyState: 'READY',
      aliasAssigned: true,
    }),
  };

  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(ok);
  });

  async function deployApp(clientOptions: Record<string, unknown> = {}) {
    const events: Array<{ type: string; payload: any }> = [];
    for await (const event of deploy(
      app(),
      {
        token: 't',
        path: '/project',
        isDirectory: true,
        manual: true,
        ...clientOptions,
      } as any,
      { name: 'app' }
    )) {
      events.push(event);
    }
    return events;
  }

  const sentFiles = (call = 0) =>
    JSON.parse(mockFetch.mock.calls[call][2].body).files as Array<
      Record<string, unknown>
    >;

  it("sends a small project inline on the project's first deployment", async () => {
    await deployApp({ firstDeployment: true });
    expect(
      sentFiles()
        .filter(f => 'data' in f)
        .map(f => f.file)
    ).toEqual(['package.json', 'src/index.js']);
    expect(sentFiles().some(f => 'sha' in f && f.sha)).toBe(false);
  });

  it('keeps later deployments on the SHA path, so unchanged files are not sent again', async () => {
    await deployApp();
    expect(sentFiles().some(f => 'data' in f)).toBe(false);
  });

  it.each([
    ['prebuilt', { prebuilt: true }],
    ['archive', { archive: 'tgz' }],
  ])('keeps %s deployments on the SHA path', async (_label, options) => {
    await deployApp({ firstDeployment: true, ...options });
    expect(sentFiles().some(f => 'data' in f)).toBe(false);
  });

  it('sends file references when the API fails to store inline files', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      headers: new Map(),
      json: async () => ({
        error: {
          code: 'file_upload_failed',
          message: 'One or more file uploads failed',
        },
      }),
    });

    const events = await deployApp({ firstDeployment: true });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(sentFiles(0).some(f => 'data' in f)).toBe(true);
    expect(sentFiles(1).some(f => 'data' in f)).toBe(false);
    expect(events.map(e => e.type)).toContain('created');
    expect(events.map(e => e.type)).not.toContain('error');
  });

  it('does not resend a request that failed for another reason', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      headers: new Map(),
      json: async () => ({ error: { code: 'bad_request', message: 'Nope' } }),
    });

    const events = await deployApp({ firstDeployment: true });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(events.at(-1)?.type).toBe('error');
  });
});
