import { describe, expect, it } from 'vitest';
import {
  readPylockPackages,
  readRequirementsPackages,
  readUvLockPackages,
} from '../src/dependency-files';

function uvLockPackage(name: string, source: string) {
  return `[[package]]\nname = "${name}"\nversion = "1.0"\nsource = ${source}\n`;
}

describe('readUvLockPackages()', () => {
  it('lists packages from any index or archive URL and counts the rest', () => {
    const content = [
      'version = 1',
      uvLockPackage('root-app', '{ virtual = "." }'),
      uvLockPackage('local-editable', '{ editable = "./editable" }'),
      uvLockPackage('local-archive', '{ path = "./local.whl" }'),
      uvLockPackage('git-dep', '{ git = "https://github.com/a/b?rev=abc" }'),
      uvLockPackage('file-url', '{ url = "file:///tmp/f-1.0.whl" }'),
      uvLockPackage('url-dep', '{ url = "https://example.com/u-1.0.whl" }'),
      uvLockPackage('pypi', '{ registry = "https://pypi.org/simple" }'),
      uvLockPackage(
        'mirror',
        '{ registry = "https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple" }'
      ),
      uvLockPackage('proxy', '{ registry = "http://127.0.0.1:4873/-/simple" }'),
      uvLockPackage('flat-index', '{ registry = "./wheels" }'),
    ].join('\n');

    expect(readUvLockPackages(content, 'uv.lock')).toEqual({
      packages: [
        { name: 'url-dep', version: '1.0' },
        { name: 'pypi', version: '1.0' },
        { name: 'mirror', version: '1.0' },
        { name: 'proxy', version: '1.0' },
        { name: 'flat-index', version: '1.0' },
      ],
      skippedPackageCount: 5,
    });
  });

  it('throws for a malformed lockfile', () => {
    expect(() => readUvLockPackages('invalid = [', 'uv.lock')).toThrow();
  });
});

describe('readPylockPackages()', () => {
  const pypiWheel =
    'wheels = [{ url = "https://files.pythonhosted.org/packages/example.whl" }]';

  it.each([
    [pypiWheel, true],
    [
      'sdist = { url = "https://files.pythonhosted.org/packages/example.tar.gz" }',
      true,
    ],
    [`index = "https://pypi.org/simple"\n${pypiWheel}`, true],
    [
      'index = "https://mirror.example.com/simple"\nwheels = [{ url = "https://mirror.example.com/example.whl" }]',
      true,
    ],
    [
      'index = "http://127.0.0.1:4873/-/simple"\nwheels = [{ url = "http://127.0.0.1:4873/files/example.whl" }]',
      true,
    ],
    ['wheels = [{ path = "./wheels/example.whl" }]', true],
    ['sdist = { path = "./wheels/example.tar.gz" }', true],
    ['wheels = []', false],
    [
      'vcs = { type = "git", url = "https://github.com/a/b", commit-id = "abc" }',
      false,
    ],
    ['directory = { path = ".", editable = true }', false],
    ['archive = { url = "https://example.com/example-1.0.tar.gz" }', true],
    [
      'archive = { url = "https://example.com/example-1.0.tar.gz", path = "./example-1.0.tar.gz" }',
      true,
    ],
    ['archive = { path = "./example-1.0.tar.gz" }', false],
    ['archive = { url = "file:///tmp/example-1.0.tar.gz" }', false],
  ])('scans the package from %s: %s', (source, scanned) => {
    const content = `lock-version = "1.0"\n[[packages]]\nname = "example"\nversion = "1.0"\n${source}\n`;
    expect(readPylockPackages(content)).toEqual(
      scanned
        ? {
            packages: [{ name: 'example', version: '1.0' }],
            skippedPackageCount: 0,
          }
        : { packages: [], skippedPackageCount: 1 }
    );
  });

  it('counts a package without a version', () => {
    const content =
      'lock-version = "1.0"\n[[packages]]\nname = "example"\narchive = { url = "https://example.com/example-1.0.tar.gz" }\n';
    expect(readPylockPackages(content)).toEqual({
      packages: [],
      skippedPackageCount: 1,
    });
  });

  it('throws for a malformed lockfile', () => {
    expect(() => readPylockPackages('invalid = [')).toThrow();
  });
});

describe('readRequirementsPackages()', () => {
  it('reads pinned and unpinned requirements without resolving them', async () => {
    expect(
      await readRequirementsPackages(`
example[extra]==1.0 \\
  --hash=sha256:abcd # comment
Nested_Package===2.0rc1
unpinned
ranged>=1.0
wildcard==1.*
contradictory==1.0,!=1.0
-e ./local
./another-local
direct @ https://example.com/direct-1.0-py3-none-any.whl
`)
    ).toEqual({
      packages: [
        { name: 'example', version: '1.0' },
        { name: 'nested-package', version: '2.0rc1' },
        { name: 'unpinned', version: undefined },
        { name: 'ranged', version: undefined },
        { name: 'wildcard', version: undefined },
        { name: 'contradictory', version: undefined },
      ],
      skippedPackageCount: 3,
    });
  });

  it('recognizes an exact pin combined with other specifiers', async () => {
    expect(await readRequirementsPackages('example>=1,===1.0,<2\n')).toEqual({
      packages: [{ name: 'example', version: '1.0' }],
      skippedPackageCount: 0,
    });
  });

  it('keeps requirements whatever their environment markers say', async () => {
    // These hold at runtime even where an evaluator assumes X.Y.0.
    expect(
      await readRequirementsPackages(
        'litellm==1.82.7; python_full_version >= "3.12.1"\nother==1.0; platform_release != ""\nwin==1.0; sys_platform == "win32"\n'
      )
    ).toEqual({
      packages: [
        { name: 'litellm', version: '1.82.7' },
        { name: 'other', version: '1.0' },
        { name: 'win', version: '1.0' },
      ],
      skippedPackageCount: 0,
    });
  });

  it.each([
    '--index-url https://pypi.org/simple/',
    '--index-url https://mirror.example.com/simple',
    '--extra-index-url https://pkgs.example.com/simple',
    '--find-links https://pkgs.example.com/wheels',
    '--no-index',
  ])('reads requirements whatever index option the file sets: %s', async option => {
    expect(
      await readRequirementsPackages(`${option}\nexample==1.0\nother==2.0\n`)
    ).toEqual({
      packages: [
        { name: 'example', version: '1.0' },
        { name: 'other', version: '2.0' },
      ],
      skippedPackageCount: 0,
    });
  });

  it('throws for a file that includes another', async () => {
    await expect(
      readRequirementsPackages('-r base.txt\nexample==1.0\n')
    ).rejects.toThrow();
  });
});
