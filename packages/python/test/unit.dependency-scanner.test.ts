import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import { tmpdir } from 'os';
import { Span, type TraceEvent } from '@vercel/build-utils';
import {
  discoverPythonPackage,
  PythonLockFileKind,
  type PythonPackage,
} from '@vercel/python-analysis';
import { DependencyScanner } from '../src/dependency-scanner';
import { PypiMalwareCatalog } from '../src/malware-catalog';
import type { PypiMalwareRule } from '../src/malware-manifest';

const MANIFEST_SPAN = 'vc.builder.python.malwareManifest';
const SCAN_SPAN = 'vc.builder.python.dependencyScan';
const FLAG_ON = { VERCEL_PYPI_LOCKFILE_SCANNER: '1' };
const ENFORCE = {
  ...FLAG_ON,
  VERCEL_ENABLE_PYPI_BLOCKED_PACKAGE_ENFORCEMENT: '1',
};

const litellmRule: PypiMalwareRule = {
  id: 'pypi-litellm',
  name: 'litellm',
  version: '==1.82.7',
  link: 'https://vercel.com/advisory/litellm',
};

function uvLock(...packages: [string, string][]) {
  return [
    'version = 1',
    ...packages.map(
      ([name, version]) =>
        `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = { registry = "https://pypi.org/simple" }\n`
    ),
  ].join('\n');
}

function recordingSpan() {
  const events: TraceEvent[] = [];
  const span = new Span({
    name: 'vc.builder',
    reporter: { report: event => events.push(event) },
  });
  const tagsOf = (name: string) =>
    events.filter(event => event.name === name).map(event => event.tags);
  return { span, events, tagsOf };
}

describe('DependencyScanner', () => {
  let tmpDir: string;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(tmpdir(), 'vc-test-dependency-scan-'));
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(tmpDir);
  });

  describe('load()', () => {
    async function writeManifest(text: string) {
      await fs.outputFile(
        path.join(tmpDir, 'malware-manifest-abc', 'manifest.json'),
        text
      );
    }

    const v3Manifest = JSON.stringify({
      schemaVersion: 3,
      npm: { rules: [] },
      pypi: {
        rules: [
          { ...litellmRule, source: 'manual' },
          {
            id: 'bypassed',
            name: 'other',
            version: '==1.0',
            source: 'manual',
            dangerouslyDeployEnvVar: 'DANGEROUSLY_DEPLOY_OTHER',
          },
        ],
      },
    });

    it('does nothing unless VERCEL_PYPI_LOCKFILE_SCANNER=1', async () => {
      await writeManifest(v3Manifest);
      const readdir = vi.spyOn(fs.promises, 'readdir');
      const { span, tagsOf } = recordingSpan();

      for (const env of [
        {},
        { VERCEL_PYPI_LOCKFILE_SCANNER: '0' },
        { VERCEL_ENABLE_PYPI_BLOCKED_PACKAGE_ENFORCEMENT: '1' },
      ]) {
        expect(
          await DependencyScanner.load({ span, env, manifestRootDir: tmpDir })
        ).toBeUndefined();
      }
      expect(readdir).not.toHaveBeenCalled();
      expect(tagsOf(MANIFEST_SPAN)).toEqual([]);
    });

    it('records the loaded manifest on a span and the internal build log', async () => {
      await writeManifest(v3Manifest);
      const { span, tagsOf } = recordingSpan();

      const scanner = await DependencyScanner.load({
        span,
        env: { ...FLAG_ON, DANGEROUSLY_DEPLOY_OTHER: '1' },
        manifestRootDir: tmpDir,
      });
      expect(scanner).toBeInstanceOf(DependencyScanner);
      expect(tagsOf(MANIFEST_SPAN)).toEqual([
        {
          'python.malwareManifest.mode': 'shadow',
          'python.malwareManifest.status': 'loaded',
          'python.malwareManifest.schemaVersion': '3',
          'python.malwareManifest.ruleCount': '2',
          'python.malwareManifest.activeRuleCount': '1',
        },
      ]);
      expect(log).toHaveBeenCalledWith(
        '[vc] PyPI malware manifest: mode=shadow status=loaded schemaVersion=3 ruleCount=2 activeRuleCount=1'
      );
    });

    it('reads the manifest named by VERCEL_MALWARE_MANIFEST_PATH', async () => {
      const manifestPath = path.join(tmpDir, 'named', 'manifest.json');
      await fs.outputFile(manifestPath, v3Manifest);
      const { span } = recordingSpan();

      expect(
        await DependencyScanner.load({
          span,
          env: { ...FLAG_ON, VERCEL_MALWARE_MANIFEST_PATH: manifestPath },
          manifestRootDir: path.join(tmpDir, 'empty'),
        })
      ).toBeInstanceOf(DependencyScanner);
    });

    it('searches the manifest root when VERCEL_MALWARE_MANIFEST_PATH is empty', async () => {
      await writeManifest(v3Manifest);
      const { span } = recordingSpan();

      expect(
        await DependencyScanner.load({
          span,
          env: { ...FLAG_ON, VERCEL_MALWARE_MANIFEST_PATH: '' },
          manifestRootDir: tmpDir,
        })
      ).toBeInstanceOf(DependencyScanner);
    });

    it('disables scanning without failing the build when the named manifest is missing', async () => {
      const { span, tagsOf } = recordingSpan();

      expect(
        await DependencyScanner.load({
          span,
          env: {
            ...ENFORCE,
            VERCEL_MALWARE_MANIFEST_PATH: path.join(tmpDir, 'manifest.json'),
          },
          manifestRootDir: tmpDir,
        })
      ).toBeUndefined();
      expect(tagsOf(MANIFEST_SPAN)).toEqual([
        {
          'python.malwareManifest.mode': 'enforce',
          'python.malwareManifest.status': 'failed',
          'python.malwareManifest.reason': 'read-failed',
          'python.malwareManifest.error': expect.any(String),
        },
      ]);
    });

    it.each([
      [undefined, { 'python.malwareManifest.status': 'missing' }],
      [
        JSON.stringify({ schemaVersion: 2, rules: [] }),
        {
          'python.malwareManifest.status': 'no-pypi-rules',
          'python.malwareManifest.schemaVersion': '2',
        },
      ],
    ])('disables scanning without PyPI rules even when enforcing: %s', async (text, tags) => {
      if (text) {
        await writeManifest(text);
      }
      const { span, tagsOf } = recordingSpan();

      expect(
        await DependencyScanner.load({
          span,
          env: ENFORCE,
          manifestRootDir: tmpDir,
        })
      ).toBeUndefined();
      expect(tagsOf(MANIFEST_SPAN)).toEqual([
        { 'python.malwareManifest.mode': 'enforce', ...tags },
      ]);
    });

    it.each([
      ['corrupt JSON', '{', 'invalid-json'],
      [
        'a newer schema version',
        JSON.stringify({ schemaVersion: 4 }),
        'unsupported-schema-version',
      ],
    ])('disables scanning without failing the build for %s, even when enforcing', async (_, text, reason) => {
      await writeManifest(text);

      for (const [env, mode] of [
        [FLAG_ON, 'shadow'],
        [
          { ...FLAG_ON, VERCEL_ENABLE_BLOCKED_PACKAGE_ENFORCEMENT: '1' },
          'shadow',
        ],
        [ENFORCE, 'enforce'],
      ] as const) {
        const { span, tagsOf } = recordingSpan();
        expect(
          await DependencyScanner.load({ span, env, manifestRootDir: tmpDir })
        ).toBeUndefined();
        expect(tagsOf(MANIFEST_SPAN)).toEqual([
          {
            'python.malwareManifest.mode': mode,
            'python.malwareManifest.status': 'failed',
            'python.malwareManifest.reason': reason,
            'python.malwareManifest.error': expect.any(String),
          },
        ]);
      }
    });
  });

  describe('scans', () => {
    function createScanner(enforce: boolean) {
      const recording = recordingSpan();
      const scanner = new DependencyScanner(
        new PypiMalwareCatalog([litellmRule], {}),
        enforce
      );
      return { scanner, ...recording };
    }

    const noPackage = {} as PythonPackage;

    function declaring(lockFile: { path: string; kind: PythonLockFileKind }) {
      return { manifest: { lockFile } } as unknown as PythonPackage;
    }

    it('reports a blocked package in a committed lockfile without failing a shadow build', async () => {
      const lockPath = path.join(tmpDir, 'uv.lock');
      await fs.writeFile(
        lockPath,
        uvLock(['requests', '2.32.3'], ['litellm', '1.82.7'])
      );
      const { scanner, span, tagsOf } = createScanner(false);

      await scanner.scanCommittedLockfiles({
        span,
        rootDir: tmpDir,
        pythonPackage: declaring({
          path: 'uv.lock',
          kind: PythonLockFileKind.UvLock,
        }),
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        {
          'python.dependencyScan.surface': 'uv.lock',
          'python.dependencyScan.source': 'committed',
          'python.dependencyScan.mode': 'shadow',
          'python.dependencyScan.status': 'matched',
          'python.dependencyScan.packageCount': '2',
          'python.dependencyScan.skippedPackageCount': '0',
          'python.dependencyScan.matchedPackageCount': '1',
          'python.dependencyScan.blockedPackageName': 'litellm',
          'python.dependencyScan.blockedPackageVersion': '1.82.7',
          'python.dependencyScan.ruleId': 'pypi-litellm',
          'python.dependencyScan.path': lockPath,
        },
      ]);
      expect(log).toHaveBeenCalledWith(
        `[vc] PyPI dependency scan: surface=uv.lock source=committed mode=shadow status=matched packageCount=2 skippedPackageCount=0 matchedPackageCount=1 blockedPackageName=litellm blockedPackageVersion=1.82.7 ruleId=pypi-litellm path=${lockPath}`
      );
    });

    it('fails an enforced build on a blocked package and still reports the span under its parent', async () => {
      await fs.outputFile(
        path.join(tmpDir, 'service', 'pylock.toml'),
        `lock-version = "1.0"\n[[packages]]\nname = "litellm"\nversion = "1.82.7"\nwheels = [{ url = "https://files.pythonhosted.org/packages/litellm-1.82.7-py3-none-any.whl" }]\n`
      );
      const { scanner, span, events, tagsOf } = createScanner(true);
      const installSpan = span.child('vc.builder.install');

      await expect(
        scanner.scanCommittedLockfiles({
          span: installSpan,
          rootDir: tmpDir,
          pythonPackage: declaring({
            path: 'service/pylock.toml',
            kind: PythonLockFileKind.PylockToml,
          }),
        })
      ).rejects.toMatchObject({
        code: 'BLOCKED_PACKAGE',
        message:
          'Blocked package detected (litellm==1.82.7). Please update to a safe version.',
        link: 'https://vercel.com/advisory/litellm',
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.surface': 'pylock.toml',
          'python.dependencyScan.mode': 'enforce',
          'python.dependencyScan.status': 'matched',
        }),
      ]);

      installSpan.stop();
      const installEvent = events.find(e => e.name === 'vc.builder.install');
      const scanEvent = events.find(e => e.name === SCAN_SPAN);
      expect(scanEvent?.parentId).toBe(installEvent?.id);
    });

    it('only scans the lockfile the project declares', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'uv.lock'),
        uvLock(['litellm', '1.82.7'])
      );
      await fs.outputFile(path.join(tmpDir, 'service', 'uv.lock'), uvLock());
      const { scanner, span, tagsOf } = createScanner(true);

      await scanner.scanCommittedLockfiles({
        span,
        rootDir: tmpDir,
        pythonPackage: declaring({
          path: 'service/uv.lock',
          kind: PythonLockFileKind.UvLock,
        }),
      });
      await scanner.scanCommittedLockfiles({
        span,
        rootDir: tmpDir,
        pythonPackage: {} as PythonPackage,
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({ 'python.dependencyScan.status': 'clean' }),
      ]);
    });

    it('scans both a workspace member lockfile and the workspace root lockfile', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'uv.lock'),
        uvLock(['litellm', '1.82.7'])
      );
      await fs.outputFile(path.join(tmpDir, 'app', 'uv.lock'), uvLock());
      const { scanner, span, tagsOf } = createScanner(true);
      const lockFile = (lockPath: string) => ({
        path: lockPath,
        kind: PythonLockFileKind.UvLock,
      });

      await expect(
        scanner.scanCommittedLockfiles({
          span,
          rootDir: tmpDir,
          pythonPackage: {
            manifest: { lockFile: lockFile('app/uv.lock') },
            workspaceLockFile: lockFile('uv.lock'),
          } as unknown as PythonPackage,
        })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
      expect(
        tagsOf(SCAN_SPAN).map(tags => tags['python.dependencyScan.path'])
      ).toEqual([
        path.join(tmpDir, 'app', 'uv.lock'),
        path.join(tmpDir, 'uv.lock'),
      ]);
    });

    it('scans the uv.lock generated in the project directory', async () => {
      const lockPath = path.join(tmpDir, 'uv.lock');
      await fs.writeFile(lockPath, uvLock(['requests', '2.32.3']));
      const { scanner, span, tagsOf } = createScanner(true);
      const context = {
        span,
        rootDir: tmpDir,
        projectDir: tmpDir,
        pythonPackage: noPackage,
      };

      await scanner.scanGeneratedLockfile(context);
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.source': 'generated',
          'python.dependencyScan.status': 'clean',
          'python.dependencyScan.packageCount': '1',
          'python.dependencyScan.matchedPackageCount': '0',
          'python.dependencyScan.path': lockPath,
        }),
      ]);

      await fs.writeFile(lockPath, uvLock(['litellm', '1.82.7']));
      await expect(
        scanner.scanGeneratedLockfile(context)
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    });

    it('prefers the workspace root discovery found over a stale lockfile in a member', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'pyproject.toml'),
        '[project]\nname = "root"\nversion = "0.1.0"\n[tool.uv.workspace]\nmembers = ["app"]\n'
      );
      await fs.outputFile(
        path.join(tmpDir, 'app', 'pyproject.toml'),
        '[project]\nname = "app"\nversion = "0.1.0"\n'
      );
      const pythonPackage = await discoverPythonPackage({
        entrypointDir: path.join(tmpDir, 'app'),
        rootDir: tmpDir,
      });
      // `uv lock` in a member writes the lockfile at the workspace root.
      await fs.writeFile(path.join(tmpDir, 'app', 'uv.lock'), uvLock());
      await fs.writeFile(
        path.join(tmpDir, 'uv.lock'),
        uvLock(['litellm', '1.82.7'])
      );
      const { scanner, span } = createScanner(true);

      await expect(
        scanner.scanGeneratedLockfile({
          span,
          rootDir: tmpDir,
          projectDir: path.join(tmpDir, 'app'),
          pythonPackage,
        })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    });

    it('falls back to the nearest uv.lock above the project when uv placed it elsewhere', async () => {
      const lockPath = path.join(tmpDir, 'uv.lock');
      await fs.writeFile(lockPath, uvLock(['litellm', '1.82.7']));
      await fs.mkdirp(path.join(tmpDir, 'packages', 'app'));
      const { scanner, span, tagsOf } = createScanner(true);

      await expect(
        scanner.scanGeneratedLockfile({
          span,
          rootDir: tmpDir,
          projectDir: path.join(tmpDir, 'packages', 'app'),
          pythonPackage: noPackage,
        })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({ 'python.dependencyScan.path': lockPath }),
      ]);
    });

    it('fails an enforced build when a lockfile cannot be read, but only reports it in shadow mode', async () => {
      await fs.writeFile(path.join(tmpDir, 'uv.lock'), uvLock());
      vi.spyOn(fs.promises, 'readFile').mockRejectedValue(
        Object.assign(new Error('EACCES: permission denied'), {
          code: 'EACCES',
        })
      );
      const shadow = createScanner(false);
      const enforce = createScanner(true);
      const context = {
        rootDir: tmpDir,
        projectDir: tmpDir,
        pythonPackage: noPackage,
      };

      await shadow.scanner.scanGeneratedLockfile({
        ...context,
        span: shadow.span,
      });
      await expect(
        enforce.scanner.scanGeneratedLockfile({
          ...context,
          span: enforce.span,
        })
      ).rejects.toMatchObject({ code: 'DEPENDENCY_SECURITY_CHECK_FAILED' });
      for (const { tagsOf } of [shadow, enforce]) {
        expect(tagsOf(SCAN_SPAN)).toEqual([
          expect.objectContaining({
            'python.dependencyScan.status': 'read-failed',
            'python.dependencyScan.ioError': 'EACCES',
            'python.dependencyScan.error': 'EACCES: permission denied',
          }),
        ]);
      }
    });

    it('only reports a generated lockfile it cannot find, and does not look above the root', async () => {
      const rootDir = path.join(tmpDir, 'repo');
      const projectDir = path.join(rootDir, 'app');
      await fs.mkdirp(projectDir);
      await fs.writeFile(
        path.join(tmpDir, 'uv.lock'),
        uvLock(['litellm', '1.82.7'])
      );
      const { scanner, span, tagsOf } = createScanner(true);

      await scanner.scanGeneratedLockfile({
        span,
        rootDir: `${rootDir}/`,
        projectDir,
        pythonPackage: noPackage,
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.status': 'missing',
          'python.dependencyScan.path': path.join(projectDir, 'uv.lock'),
        }),
      ]);
    });

    it('only reports a lockfile that cannot be read for a reason other than an I/O error', async () => {
      await fs.mkdirp(path.join(tmpDir, 'uv.lock'));
      const { scanner, span, tagsOf } = createScanner(true);

      await scanner.scanGeneratedLockfile({
        span,
        rootDir: tmpDir,
        projectDir: tmpDir,
        pythonPackage: noPackage,
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.status': 'read-failed',
          'python.dependencyScan.ioError': 'none',
        }),
      ]);
    });

    it('only reports a lockfile that cannot be parsed, even when enforcing', async () => {
      await fs.writeFile(path.join(tmpDir, 'uv.lock'), 'invalid = [');
      const { scanner, span, tagsOf } = createScanner(true);

      await scanner.scanGeneratedLockfile({
        span,
        rootDir: tmpDir,
        projectDir: tmpDir,
        pythonPackage: noPackage,
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.status': 'parse-failed',
          'python.dependencyScan.error': expect.any(String),
        }),
      ]);
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/status=parse-failed error="[^\n]+" path=/)
      );
    });

    it.each([
      false,
      true,
    ])('only reports malformed package coordinates (enforce=%s)', async enforce => {
      await fs.writeFile(
        path.join(tmpDir, 'uv.lock'),
        uvLock(['litellm', '1.0']).replace('version = "1.0"', 'version = 1.0')
      );
      const { scanner, span, tagsOf } = createScanner(enforce);

      await scanner.scanCommittedLockfiles({
        span,
        rootDir: tmpDir,
        pythonPackage: declaring({
          path: 'uv.lock',
          kind: PythonLockFileKind.UvLock,
        }),
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.status': 'parse-failed',
          'python.dependencyScan.error': expect.any(String),
        }),
      ]);
    });

    it.each([
      'requirements.txt',
      'requirements.in',
    ])('scans the %s the project was discovered from', async filename => {
      await fs.outputFile(
        path.join(tmpDir, 'service', filename),
        'requests==2.32.3\nlitellm==1.82.7\n'
      );
      const pythonPackage = await discoverPythonPackage({
        entrypointDir: path.join(tmpDir, 'service'),
        rootDir: tmpDir,
      });
      const { scanner, span, tagsOf } = createScanner(true);

      await expect(
        scanner.scanRequirements({
          span,
          rootDir: tmpDir,
          pythonPackage,
        })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
      expect(tagsOf(SCAN_SPAN)).toEqual([
        expect.objectContaining({
          'python.dependencyScan.surface': 'requirements',
          'python.dependencyScan.source': 'committed',
          'python.dependencyScan.status': 'matched',
          'python.dependencyScan.packageCount': '2',
          'python.dependencyScan.path': path.join(tmpDir, 'service', filename),
        }),
      ]);
    });

    it('blocks an exact pin behind a marker that is false at X.Y.0 but true for a patched interpreter', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'requirements.txt'),
        'litellm==1.82.7; python_full_version >= "3.12.1"\n'
      );
      const pythonPackage = await discoverPythonPackage({
        entrypointDir: tmpDir,
        rootDir: tmpDir,
      });
      const { scanner, span } = createScanner(true);

      await expect(
        scanner.scanRequirements({
          span,
          rootDir: tmpDir,
          pythonPackage,
        })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    });

    it('blocks an exact pin served through a mirror index', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'requirements.txt'),
        '--index-url https://mirror.example.com/simple\nlitellm==1.82.7\n'
      );
      const pythonPackage = await discoverPythonPackage({
        entrypointDir: tmpDir,
        rootDir: tmpDir,
      });
      const { scanner, span } = createScanner(true);

      await expect(
        scanner.scanRequirements({ span, rootDir: tmpDir, pythonPackage })
      ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    });

    it('does not scan a requirements file the project was not discovered from', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'pyproject.toml'),
        '[project]\nname = "app"\nversion = "0.1.0"\ndependencies = []\n'
      );
      await fs.writeFile(
        path.join(tmpDir, 'requirements.txt'),
        'litellm==1.82.7\n'
      );
      const pythonPackage = await discoverPythonPackage({
        entrypointDir: tmpDir,
        rootDir: tmpDir,
      });
      const { scanner, span, tagsOf } = createScanner(true);

      await scanner.scanRequirements({
        span,
        rootDir: tmpDir,
        pythonPackage,
      });
      expect(tagsOf(SCAN_SPAN)).toEqual([]);
    });
  });
});
