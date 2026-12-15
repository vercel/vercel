import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildahClient } from '../src/clients/buildah';
import { createBuildahEngine } from '../src/engines/buildah';
import {
  BUILDAH_SQUASH_EXPORT_FLAG,
  BuildahSquashExporter,
} from '../src/engines/buildah-squash-export';
import {
  blobPath,
  sha256Digest,
  verifyOciLayout,
} from '../src/oci-layout/layout';
import { utf8 } from './oci-layout-fixture';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'vercel-buildah-squash-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

// tar and zstd are stand-in scripts on PATH, which Windows cannot spawn.
describe.runIf(process.platform !== 'win32')('BuildahSquashExporter', () => {
  const imageConfig = {
    architecture: 'amd64',
    os: 'linux',
    created: '2026-12-14T16:39:19Z',
    config: { Cmd: ['/server'] },
    rootfs: { type: 'layers', diff_ids: ['sha256:base', 'sha256:app'] },
    history: [{ created_by: 'FROM base' }, { created_by: 'COPY . /app' }],
  };

  /** Starts an export with the script `tar` standing in for GNU tar. */
  function exportWith(tar: string) {
    const bin = join(workDir, 'bin');
    const rootfs = join(workDir, 'rootfs');
    mkdirSync(bin);
    for (const name of ['app', '.hidden', '-dash']) {
      mkdirSync(join(rootfs, name), { recursive: true });
    }
    const scripts = {
      tar,
      zstd: "process.stdout.write('zstd:'); process.stdin.pipe(process.stdout);",
    };
    for (const [name, script] of Object.entries(scripts)) {
      writeFileSync(join(bin, name), `#!${process.execPath}\n${script}\n`, {
        mode: 0o755,
      });
    }
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    vi.stubEnv('TAR_OPTIONS', '--exclude=app');

    const commands: string[] = [];
    const client = {
      run: async ([command]: string[]) => {
        commands.push(command);
        const stdout: Record<string, string> = {
          inspect: JSON.stringify(imageConfig),
          from: 'working-container\n',
          mount: `${rootfs}\n`,
        };
        return { stdout: stdout[command] ?? '', stderr: '' };
      },
    } as unknown as BuildahClient;
    const layout = join(workDir, 'layout');
    const exported = new BuildahSquashExporter(client).export(
      'localhost/app:tag',
      layout
    );
    return { commands, layout, exported };
  }

  const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

  it('writes a one-layer layout from the mounted root filesystem and removes its container', async () => {
    // Its file arguments and TAR_OPTIONS stand for the archive.
    const { commands, layout, exported } = exportWith(
      `const names = process.argv.slice(process.argv.indexOf('--') + 1);
       process.stdout.write(JSON.stringify([names, process.env.TAR_OPTIONS ?? null]));`
    );
    await exported;

    const archive = JSON.stringify([['-dash', '.hidden', 'app'], null]);
    const { manifestDigest } = await verifyOciLayout(layout);
    const manifest = readJson(blobPath(layout, manifestDigest));
    expect(manifest.layers).toEqual([
      {
        mediaType: 'application/vnd.oci.image.layer.v1.tar+zstd',
        digest: sha256Digest(utf8(`zstd:${archive}`)),
        size: `zstd:${archive}`.length,
      },
    ]);
    expect(readJson(blobPath(layout, manifest.config.digest))).toEqual({
      ...imageConfig,
      rootfs: { type: 'layers', diff_ids: [sha256Digest(utf8(archive))] },
      history: [
        { created: imageConfig.created, created_by: 'squashed layers' },
      ],
    });
    expect(commands).toEqual(['inspect', 'from', 'mount', 'rm']);
  });

  it('fails when tar fails, after removing its container', async () => {
    const { commands, exported } = exportWith(
      "process.stdout.write('partial'); process.stderr.write('tar: read error'); process.exitCode = 2;"
    );

    await expect(exported).rejects.toThrow(
      /tar exited with code 2\ntar: read error/
    );
    expect(commands.at(-1)).toBe('rm');
  });
});

describe('Buildah engine exportLayout', () => {
  it.each([
    {
      name: 'squashes with the flag on',
      flag: '1',
      onBuild: null,
      squashed: true,
    },
    {
      name: 'pushes an image with ONBUILD triggers, which `buildah from` would run',
      flag: '1',
      onBuild: ['COPY . /app'],
      squashed: false,
    },
    {
      name: 'pushes with the flag off',
      flag: undefined,
      onBuild: null,
      squashed: false,
    },
  ])('$name', async ({ flag, onBuild, squashed }) => {
    vi.stubEnv(BUILDAH_SQUASH_EXPORT_FLAG, flag);
    const exportSquashed = vi
      .spyOn(BuildahSquashExporter.prototype, 'export')
      .mockResolvedValue();
    const run = vi.fn(async (_args: string[]) => ({
      stdout: JSON.stringify({ Docker: { config: { OnBuild: onBuild } } }),
      stderr: '',
    }));

    await createBuildahEngine({ run } as unknown as BuildahClient).exportLayout(
      { imageRef: 'localhost/app:tag' },
      '/layout'
    );

    expect(exportSquashed).toHaveBeenCalledTimes(squashed ? 1 : 0);
    expect(run.mock.calls.some(([args]) => args[0] === 'push')).toBe(!squashed);
  });
});
