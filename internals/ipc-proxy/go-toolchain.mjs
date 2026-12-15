// Resolves the Go toolchain used to compile static binaries at package build
// time, so neither CI nor deploy builds need Go preinstalled.
import { Readable } from 'node:stream';
import { homedir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { chmod, lstat, mkdir, readFile } from 'node:fs/promises';
import { pathExists, remove } from 'fs-extra';
import { extract } from 'tar';
import execa from 'execa';

const GO_VERSION = '1.23.12';

const platformMap = {
  darwin: 'darwin',
  linux: 'linux',
  win32: 'windows',
};

const archMap = {
  x64: 'amd64',
  arm64: 'arm64',
};

function goBinaryCandidates() {
  const named = process.platform === 'win32' ? 'go.exe' : 'go';
  const candidates = [];

  // Prefer an explicit absolute path from CI (avoids PATH + junction issues).
  if (process.env.GO_BIN) {
    candidates.push(process.env.GO_BIN);
  }

  if (process.env.GOROOT) {
    candidates.push(join(process.env.GOROOT, 'bin', named));
    // actions/setup-go on Windows junctions C:\hostedtoolcache -> D:\...
    // Node has been observed failing to spawn via the C: junction even when
    // GOROOT is set; also try the D: target directly.
    if (process.platform === 'win32') {
      const driveAlt = process.env.GOROOT.replace(/^C:\\/i, 'D:\\');
      if (driveAlt !== process.env.GOROOT) {
        candidates.push(join(driveAlt, 'bin', named));
      }
    }
  }

  candidates.push('go');
  return [...new Set(candidates)];
}

async function probeGoBinary(goBin) {
  try {
    const { stdout } = await execa(goBin, ['version'], {
      timeout: 60_000,
      // Windows: allow resolving .cmd/.exe; absolute paths still work.
      windowsHide: true,
    });
    const versionMatch = stdout.match(/go(\d+)\.(\d+)/);
    if (!versionMatch?.[1] || !versionMatch[2]) {
      console.warn(`go version unparseable from ${goBin}: ${stdout}`);
      return false;
    }

    const major = parseInt(versionMatch[1], 10);
    const minor = parseInt(versionMatch[2], 10);
    if (major < 1 || (major === 1 && minor < 23)) {
      console.warn(`go too old at ${goBin}: ${stdout.trim()}`);
      return false;
    }

    return true;
  } catch (err) {
    console.warn(
      `go probe failed for ${goBin}: ${err && err.message ? err.message : err}`
    );
    return false;
  }
}

/**
 * Resolve a working Go >= 1.23 binary. Turbo task children on windows-2022
 * release runners have failed to inherit setup-go's PATH, and spawning via the
 * C:\hostedtoolcache junction has also failed — prefer GO_BIN / D: paths.
 */
async function resolveGoBinary() {
  for (const candidate of goBinaryCandidates()) {
    if (await probeGoBinary(candidate)) {
      console.log(`Using Go toolchain: ${candidate}`);
      return candidate;
    }
  }
  return null;
}

// Private per-account cache: the compiler runs as this account.
async function ensurePrivateCacheDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (!st.isDirectory()) {
    throw new Error(`Go toolchain cache ${dir} is not a directory`);
  }
  const uid = process.getuid?.();
  if (uid !== undefined && st.uid !== uid) {
    throw new Error(
      `Go toolchain cache ${dir} is not owned by the current user`
    );
  }
  if ((st.mode & 0o077) !== 0) {
    await chmod(dir, 0o700);
  }
}

// Fallback for environments without Go on PATH. Returns env overrides merged
// onto `process.env`. Unix-only: the `.tar.gz` archive isn't the Windows format.
//
// NOTE: CI should never reach here — utils/chunk-tests.js marks CLI and other
// dependents with needsGo so actions/setup-go installs Go before pnpm install.
// This fallback is for local dev / non-CI environments. It must not hang
// indefinitely: CI-level hang seen in 29276172195 was an unbounded fetch to
// dl.google.com stalling on macOS runners without system Go.
async function downloadGo() {
  if (process.platform === 'win32') {
    throw new Error(
      'Go >= 1.23 is required to build Go binaries but no working toolchain was found. ' +
        `Tried: ${goBinaryCandidates().join(', ')}. ` +
        `GOROOT=${process.env.GOROOT ?? '(unset)'} GO_BIN=${process.env.GO_BIN ?? '(unset)'}. ` +
        'Install Go (https://go.dev/dl/) or set GO_BIN to an absolute go.exe path.'
    );
  }

  // Hard guard for GitHub Actions: prefer explicit failure over implicit
  // download that can hang and burn 60-120m of runner time. GitHub Actions jobs
  // should have Go preinstalled via actions/setup-go when needsGo is true (see
  // test.yml + chunk-tests.js). This is scoped to GITHUB_ACTIONS specifically
  // (not the broader CI flag) so other CI environments — e.g. the Vercel
  // deployment build, which sets CI but has no needsGo matrix and no
  // preinstalled Go — can still use the timeout/retry-protected download
  // fallback below. Local devs who truly need the fallback can also use it.
  if (process.env.GITHUB_ACTIONS) {
    throw new Error(
      `Go >= ${GO_VERSION} is required to build Go binaries but was not found on PATH. ` +
        'In GitHub Actions this indicates needsGo was not set for this job — add the package to GO_BUILD_ROOTS or fix transitive needsGo propagation in utils/chunk-tests.js. ' +
        'In the Vercel deployment preview build this should not happen; if it does, ensure Go is cached or preinstalled in that build environment.'
    );
  }

  const goPlatform = platformMap[process.platform] || process.platform;
  const goArch = archMap[process.arch] || process.arch;
  const cacheRoot = join(
    process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
    'vercel-ipc-proxy'
  );
  const destDir = join(cacheRoot, `go-${GO_VERSION}-${goPlatform}-${goArch}`);
  const goBin = join(destDir, 'bin', 'go');

  await ensurePrivateCacheDir(cacheRoot);
  await ensurePrivateCacheDir(destDir);

  const overrides = () => ({
    PATH: `${join(destDir, 'bin')}${delimiter}${process.env.PATH || ''}`,
    GOROOT: destDir,
  });

  if (await pathExists(goBin)) {
    try {
      // Guard against a truncated / corrupted download (the failure seen in CI:
      // `package context is not in std (.../src/context)`). A valid GOROOT
      // always contains `src/context/context.go`.
      await readFile(join(destDir, 'src', 'context', 'context.go'));
      return { goBin, env: overrides() };
    } catch {
      // Corrupted cache: re-download.
      await remove(destDir);
    }
  }

  const filename = `go${GO_VERSION}.${goPlatform}-${goArch}.tar.gz`;
  const url = `https://dl.google.com/go/${filename}`;

  console.log(`Downloading Go ${GO_VERSION}: ${url}`);

  await remove(destDir);
  await ensurePrivateCacheDir(destDir);

  const maxAttempts = 3;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok || !res.body) {
        throw new Error(`Failed to download Go: ${url} (${res.status})`);
      }

      await new Promise((resolve, reject) => {
        const body = Readable.fromWeb(res.body);
        const extractor = extract({ cwd: destDir, strip: 1 });
        body.on('error', reject);
        extractor.on('error', reject);
        extractor.on('finish', resolve);
        body.pipe(extractor);
      });

      lastError = undefined;
      break;
    } catch (err) {
      lastError = err;
      // Clean slate before retry so a partial extraction doesn't poison the next attempt.
      await remove(destDir).catch(() => {});
      await ensurePrivateCacheDir(destDir);
      if (attempt < maxAttempts) {
        const backoff = attempt * 1500;
        console.log(
          `Go download failed (attempt ${attempt}/${maxAttempts}): ${err}`
        );
        console.log(`Retrying in ${backoff}ms...`);
        await new Promise(r => setTimeout(r, backoff));
      }
    }
  }

  if (lastError) {
    throw new Error(
      `Failed to download Go after ${maxAttempts} attempts: ${lastError?.message ?? lastError}`
    );
  }

  return { goBin, env: overrides() };
}

function envOverridesForGoBin(goBin) {
  if (goBin === 'go') return {};
  return {
    PATH: `${dirname(goBin)}${delimiter}${process.env.PATH || ''}`,
    GOROOT: process.env.GOROOT || dirname(dirname(goBin)),
    GO_BIN: goBin,
  };
}

/** A working Go >= 1.23 binary and the environment to run it with. */
export async function resolveGo() {
  const resolved = await resolveGoBinary();
  if (resolved) {
    return {
      goBin: resolved,
      env: { ...process.env, ...envOverridesForGoBin(resolved) },
    };
  }
  const { goBin, env } = await downloadGo();
  return { goBin, env: { ...process.env, ...env } };
}
