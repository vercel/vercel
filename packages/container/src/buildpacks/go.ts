import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { BUILDPACK_IMAGES, vercelBuildpack } from './distribution';
import type { BuildpackRuntime } from './registry';

// Diagnostic fallback when go.mod leaves toolchain selection to the buildpack.
const DEFAULT_GO_VERSION = '1';

// Before Go 1.21, the go directive named a language version, not a release.
const OLDEST_TOOLCHAIN_MINOR = 21;

/**
 * `@vercel/go`'s standalone server entrypoints, in the order it tries them.
 * A project detected as the Go preset has at least one.
 */
export const GO_CANDIDATE_ENTRYPOINTS = [
  'main.go',
  'cmd/api/main.go',
  'cmd/server/main.go',
] as const;

/** A numeric Go release: `1.25` or `1.25.3`. */
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/;

const GO_DIRECTIVE_RE = /^\s*go[ \t]+(\S+)[ \t]*(?:\/\/[^\r\n]*)?$/m;
const TOOLCHAIN_DIRECTIVE_RE =
  /^\s*toolchain[ \t]+go(\S+)[ \t]*(?:\/\/[^\r\n]*)?$/m;

interface ImageVersion {
  /** As declared, for diagnostics. */
  tag: string;
  /** Major, minor, patch (0 when undeclared), for ordering. */
  parts: [number, number, number];
}

/** The numeric toolchain request to report in diagnostics, matching the buildpack. */
function parseImageVersion(
  value: string | undefined
): ImageVersion | undefined {
  if (value === undefined || !VERSION_RE.test(value)) return undefined;
  const parts = value.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) return undefined;
  if (parts[0] > 1 || (parts[0] === 1 && parts[1] >= OLDEST_TOOLCHAIN_MINOR)) {
    return { tag: value, parts: [parts[0], parts[1], parts[2] ?? 0] };
  }
  return undefined;
}

/** Compares releases numerically; a bare `1.N` ties its `1.N.0`. */
function compareImageVersions(a: ImageVersion, b: ImageVersion): number {
  return (
    a.parts[0] - b.parts[0] ||
    a.parts[1] - b.parts[1] ||
    a.parts[2] - b.parts[2]
  );
}

/**
 * Report the newer of go.mod's numeric toolchain and minimum versions. The
 * buildpack resolves and caches the toolchain independently of the base image.
 */
function selectGoVersion(workPath: string): string {
  const goMod = join(workPath, 'go.mod');
  if (!existsSync(goMod)) return DEFAULT_GO_VERSION;
  const contents = readFileSync(goMod, 'utf8');
  const toolchain = parseImageVersion(
    TOOLCHAIN_DIRECTIVE_RE.exec(contents)?.[1]
  );
  const minimum = parseImageVersion(GO_DIRECTIVE_RE.exec(contents)?.[1]);
  const declared = [toolchain, minimum]
    .filter((version): version is ImageVersion => version !== undefined)
    .sort((a, b) => compareImageVersions(b, a));
  return declared[0]?.tag ?? DEFAULT_GO_VERSION;
}

/**
 * Vercel-owned Go buildpack; see `buildpacks/go` in vercel/buildpacks. It
 * compiles one `main` package and launches the executable directly, without
 * the IPC proxy `@vercel/go` wraps it in on Lambda.
 */
export const go: BuildpackRuntime = {
  runtime: 'go',
  projectMarkers: ['go.mod'],
  buildpacks: [vercelBuildpack('go')],
  async resolveImage(workPath, buildEnv) {
    const cgo = buildEnv?.CGO_ENABLED === '1';
    return {
      version: selectGoVersion(workPath),
      buildImage: cgo
        ? BUILDPACK_IMAGES.goBuild
        : BUILDPACK_IMAGES.goBuildStatic,
      runImage: cgo ? BUILDPACK_IMAGES.run : BUILDPACK_IMAGES.runStatic,
    };
  },
  defaultEntrypoint({ workPath, zeroConfig }) {
    const candidate = GO_CANDIDATE_ENTRYPOINTS.find(name =>
      existsSync(join(workPath, name))
    );
    // The package directory, so the buildpack builds all of its files.
    if (candidate) return posix.dirname(candidate);
    if (zeroConfig) {
      const last = GO_CANDIDATE_ENTRYPOINTS.length - 1;
      throw new Error(
        `Couldn't find the Go program to build. Add ${GO_CANDIDATE_ENTRYPOINTS.slice(0, last).join(', ')}, or ${GO_CANDIDATE_ENTRYPOINTS[last]}, or set the VERCEL_ENTRYPOINT environment variable to its package directory or a .go file in it.`
      );
    }
    return undefined;
  },
};
