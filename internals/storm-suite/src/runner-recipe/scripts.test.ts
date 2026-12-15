import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  BUILD_SCRIPT,
  GO_VERSION,
  INSTALL_SCRIPT,
  nodeMajorToolchainStep,
  READ_TOOLCHAIN_VERSIONS,
  RUST_TOOLCHAIN_FILE,
  TOOLCHAIN_BASE_FILES,
  TOOLCHAIN_SCRIPT,
  UV_VERSION,
  YARN_VERSION,
} from './scripts.ts';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

describe('the CI workflow', () => {
  /**
   * The `with.<input>` values of every step using `action@...` in a
   * workflow file, without a YAML parser: each `uses:` line, then the lines
   * after it until the step ends (a line indented less than `uses:`).
   */
  function pinnedInputs(workflow: string, action: string, input: string) {
    const lines = workflow.split('\n');
    const values = new Set<string>();
    lines.forEach((line, index) => {
      const uses = /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(line);
      if (!uses?.[1]?.startsWith(`${action}@`)) return;
      const keyColumn = line.indexOf('uses:');
      for (const next of lines.slice(index + 1)) {
        const nextIndent = /^\s*/.exec(next)?.[0].length ?? 0;
        if (next.trim() !== '' && nextIndent < keyColumn) break;
        const value = new RegExp(`^\\s*${input}:\\s*['"]?([^'"#\\s]+)`).exec(
          next
        )?.[1];
        if (value) values.add(value);
      }
    });
    return [...values];
  }

  test('pins uv and Go to the versions the CI workflow uses', () => {
    const workflow = readFileSync(
      join(repoRoot, '.github/workflows/storm-suite.yml'),
      'utf8'
    );
    expect(pinnedInputs(workflow, 'actions/setup-go', 'go-version')).toEqual([
      GO_VERSION,
    ]);
    expect(pinnedInputs(workflow, 'astral-sh/setup-uv', 'version')).toEqual([
      UV_VERSION,
    ]);
  });
});

describe('TOOLCHAIN_SCRIPT', () => {
  // READ_TOOLCHAIN_VERSIONS in a directory holding `files`, as the build
  // sandbox holds the staged base files.
  function readVersions(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'storm-toolchain-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return execFileSync(process.execPath, ['-'], {
      cwd: dir,
      input: READ_TOOLCHAIN_VERSIONS,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  test('reads pnpm and Rust from the staged base files', () => {
    expect(TOOLCHAIN_BASE_FILES).toEqual(['package.json', RUST_TOOLCHAIN_FILE]);
    expect(
      readVersions({
        'package.json': JSON.stringify({ packageManager: 'pnpm@10.29.3+sha' }),
        [RUST_TOOLCHAIN_FILE]:
          '[toolchain]\nchannel = "1.96.1"\ntargets = ["wasm32-wasip2", "x"]\n',
      })
    ).toBe('10.29.3 1.96.1 wasm32-wasip2 x\n');
    expect(
      readVersions({
        'package.json': JSON.stringify({ packageManager: 'pnpm@10.29.3' }),
        [RUST_TOOLCHAIN_FILE]: '[toolchain]\nchannel = "1.96.1"\n',
      })
    ).toBe('10.29.3 1.96.1\n');
    expect(() =>
      readVersions({
        'package.json': '{}',
        [RUST_TOOLCHAIN_FILE]: '[toolchain]\nchannel = "1.96.1"\n',
      })
    ).toThrow();
  });

  test("reads the repo's own files", () => {
    const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');
    expect(
      readVersions(
        Object.fromEntries(TOOLCHAIN_BASE_FILES.map(path => [path, read(path)]))
      )
    ).toMatch(/^\d+\.\d+\.\d+ \S+( \S+)*\n$/);
  });

  test('installs the read pnpm, yarn, Rust, its targets, uv, a uv Python, and Go', () => {
    expect(TOOLCHAIN_SCRIPT).toContain('--default-toolchain "$RUST_CHANNEL"');
    expect(TOOLCHAIN_SCRIPT).toContain(
      'rustup target add --toolchain "$RUST_CHANNEL" $RUST_TARGETS'
    );
    expect(TOOLCHAIN_SCRIPT).toContain('"pnpm@$PNPM_VERSION"');
    expect(TOOLCHAIN_SCRIPT).toContain(`"yarn@${YARN_VERSION}"`);
    expect(TOOLCHAIN_SCRIPT).toContain('uv python install');
    expect(TOOLCHAIN_SCRIPT).toContain(`astral.sh/uv/${UV_VERSION}/install.sh`);
    expect(TOOLCHAIN_SCRIPT).toContain(`go${GO_VERSION}.linux-\${GO_ARCH}`);
    expect(TOOLCHAIN_SCRIPT).toContain(
      'case "$(uname -m)" in aarch64|arm64) GO_ARCH=arm64 ;; *) GO_ARCH=amd64 ;; esac'
    );
    expect(TOOLCHAIN_SCRIPT).toContain('apt-get install');
    expect(TOOLCHAIN_SCRIPT).toContain('sudo dnf install -y -q git gcc');
    expect(TOOLCHAIN_SCRIPT).not.toContain('stable');
    expect(TOOLCHAIN_SCRIPT).toMatch(
      /^set -euo pipefail\ncd \/vercel\/sandbox\n/
    );
  });
});

describe('nodeMajorToolchainStep()', () => {
  test('installs the requested Node major into $HOME/.local/bin and persists PATH', () => {
    for (const major of [20, 22] as const) {
      const step = nodeMajorToolchainStep(major);
      expect(step.label).toBe(`Installing Node.js ${major}`);
      expect(step.script).toContain(`STORM_NODE_MAJOR=${major}`);
      expect(step.script).toContain('"$HOME/.bash_profile" "$HOME/.bashrc"');
      expect(step.script).toContain(
        `https://nodejs.org/dist/latest-v${major}.x/SHASUMS256.txt`
      );
      expect(step.script).toMatch(/^set -euo pipefail\ncd \/vercel\/sandbox\n/);
    }
  });
});

describe('INSTALL_SCRIPT and BUILD_SCRIPT', () => {
  test('install with the lockfile, and build with only the local turbo cache', () => {
    expect(INSTALL_SCRIPT).toContain('pnpm install --frozen-lockfile');
    expect(BUILD_SCRIPT).toContain(
      'turbo --no-update-notifier run build:package --filter=vercel --cache=local:rw'
    );
    expect(BUILD_SCRIPT).toContain('--output-logs=new-only --log-order=stream');
    for (const script of [INSTALL_SCRIPT, BUILD_SCRIPT]) {
      expect(script).toContain('unset TURBO_TOKEN TURBO_TEAM TURBO_API');
      expect(script).toContain('$HOME/.cargo/bin');
      expect(script).toMatch(/^set -euo pipefail\ncd \/vercel\/sandbox\n/);
    }
  });
});
