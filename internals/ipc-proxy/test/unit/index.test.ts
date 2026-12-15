import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  getBootstrapDir,
  getProxyBinaryPath,
  getStandaloneExecutableFiles,
  createStandaloneLambda,
} from '../../src/index';
import { FileBlob } from '@vercel/build-utils';

describe('getBootstrapDir', () => {
  it('returns a directory that exists', () => {
    const dir = getBootstrapDir();
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('contains the expected Go source files', () => {
    const dir = getBootstrapDir();
    const files = fs.readdirSync(dir);
    expect(files).toContain('proxy.go');
    expect(files).toContain('utils.go');
    expect(files).toContain('go.mod');
  });

  it('go.mod declares the ipc-proxy module', () => {
    const dir = getBootstrapDir();
    const goMod = fs.readFileSync(path.join(dir, 'go.mod'), 'utf8');
    expect(goMod).toContain('module ipc-proxy');
    expect(goMod).toContain('go 1.23');
  });
});

describe('getProxyBinaryPath', () => {
  // Assumes `pnpm build` has produced bin/ (always true in CI before tests).
  it('returns an existing binary for x86_64', () => {
    const binPath = getProxyBinaryPath('x86_64');
    expect(binPath.endsWith('proxy-linux-amd64')).toBe(true);
    expect(fs.existsSync(binPath)).toBe(true);
    expect(fs.statSync(binPath).size).toBeGreaterThan(0);
  });

  it('returns an existing binary for arm64', () => {
    const binPath = getProxyBinaryPath('arm64');
    expect(binPath.endsWith('proxy-linux-arm64')).toBe(true);
    expect(fs.existsSync(binPath)).toBe(true);
    expect(fs.statSync(binPath).size).toBeGreaterThan(0);
  });

  it('contains only the two architecture binaries and an optional license', () => {
    const binDir = path.dirname(getProxyBinaryPath('x86_64'));
    expect(
      fs
        .readdirSync(binDir)
        .filter(name => name !== 'LICENSE.nextjs')
        .sort()
    ).toEqual(['proxy-linux-amd64', 'proxy-linux-arm64']);
  });
});

describe('createStandaloneLambda', () => {
  it.each([
    'x86_64',
    'arm64',
  ] as const)('packages the same executable for Go and Rust on %s', async architecture => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-proxy-shared-'));
    const userServerPath = path.join(dir, 'user-server');
    fs.writeFileSync(userServerPath, 'user-server');
    try {
      const sharedBinary = fs.readFileSync(getProxyBinaryPath(architecture));
      const lambdas = await Promise.all(
        (['go', 'rust'] as const).map(runtimeLanguage =>
          createStandaloneLambda({
            userServerPath,
            architecture,
            runtimeLanguage,
          })
        )
      );
      for (const [index, lambda] of lambdas.entries()) {
        expect(lambda.runtimeLanguage).toBe(index === 0 ? 'go' : 'rust');
        expect(lambda.architecture).toBe(architecture);
        expect(lambda.handler).toBe('executable');
        expect(lambda.runtime).toBe('executable');
        expect(lambda.supportsResponseStreaming).toBe(true);
        const executable = lambda.files.executable as FileBlob;
        expect(executable.mode).toBe(0o755);
        expect((executable.data as Buffer).equals(sharedBinary)).toBe(true);
        expect((lambda.files['user-server'] as FileBlob).data).toEqual(
          Buffer.from('user-server')
        );
        expect((lambda.files['user-server'] as FileBlob).mode).toBe(0o755);
      }
      expect(
        ((lambdas[0].files.executable as FileBlob).data as Buffer).equals(
          (lambdas[1].files.executable as FileBlob).data as Buffer
        )
      ).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('getStandaloneExecutableFiles', () => {
  it.each([
    'x86_64',
    'arm64',
  ] as const)('describes files for a %s function without reading the user server', architecture => {
    const userServerPath = '/build/output/not-yet-materialized';
    expect(
      getStandaloneExecutableFiles({ userServerPath, architecture })
    ).toEqual({
      executable: { fsPath: getProxyBinaryPath(architecture), mode: 0o755 },
      'user-server': { fsPath: userServerPath, mode: 0o755 },
    });
  });
});
