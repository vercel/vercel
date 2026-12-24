import fs from 'fs';
import { dirname, join, resolve } from 'path';
import { NowBuildError, type Span } from '@vercel/build-utils';
import {
  PythonLockFileKind,
  PythonManifestConvertedKind,
  type PythonLockFile,
  type PythonPackage,
} from '@vercel/python-analysis';
import {
  type DependencyInventory,
  readPylockPackages,
  readRequirementsPackages,
  readUvLockPackages,
} from './dependency-files';
import { PypiMalwareCatalog, type PypiMalwareMatch } from './malware-catalog';
import {
  type MalwareManifest,
  MalwareManifestError,
  readMalwareManifest,
} from './malware-manifest';

const MAX_ERROR_LENGTH = 500;

interface TelemetryNames {
  spanName: string;
  logLabel: string;
  attributePrefix: string;
}

const MANIFEST_TELEMETRY: TelemetryNames = {
  spanName: 'vc.builder.python.malwareManifest',
  logLabel: 'PyPI malware manifest',
  attributePrefix: 'python.malwareManifest',
};

const SCAN_TELEMETRY: TelemetryNames = {
  spanName: 'vc.builder.python.dependencyScan',
  logLabel: 'PyPI dependency scan',
  attributePrefix: 'python.dependencyScan',
};

type TelemetryFields = Record<string, string | number | undefined>;

type ScanSurface = PythonLockFileKind | 'requirements';
type ScanSource = 'committed' | 'generated';
type ReadPackages = (content: string) => Promise<DependencyInventory>;

// The read errors that fail an enforced npm lockfile scan.
const IO_ERROR_CODES: ReadonlySet<string> = new Set([
  'EIO',
  'EACCES',
  'EPERM',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ESTALE',
  'ENOSPC',
]);

type ScanOutcome =
  | { status: 'missing' }
  | { status: 'read-failed'; error: string; ioError?: string }
  | { status: 'parse-failed'; error: string }
  | { status: 'clean'; inventory: DependencyInventory }
  | {
      status: 'matched';
      inventory: DependencyInventory;
      matchedPackageCount: number;
      firstMatch: PypiMalwareMatch;
    };

interface ScanContext {
  span: Span;
  rootDir: string;
}

function modeLabel(enforce: boolean): 'enforce' | 'shadow' {
  return enforce ? 'enforce' : 'shadow';
}

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split('\n')[0].slice(0, MAX_ERROR_LENGTH);
}

function formatLogValue(value: string | number): string {
  return typeof value === 'string' && /[\s"]/.test(value)
    ? JSON.stringify(value)
    : String(value);
}

// The `[vc]` prefix hides the log line from customers.
function reportTelemetry(
  span: Span,
  { logLabel, attributePrefix }: TelemetryNames,
  fields: TelemetryFields
): void {
  const entries = Object.entries(fields).filter(
    (entry): entry is [string, string | number] => entry[1] !== undefined
  );
  // Reporting must never change the outcome of a check.
  try {
    span.setAttributes(
      Object.fromEntries(
        entries.map(([key, value]) => [
          `${attributePrefix}.${key}`,
          String(value),
        ])
      )
    );
    console.log(
      `[vc] ${logLabel}: ${entries.map(([key, value]) => `${key}=${formatLogValue(value)}`).join(' ')}`
    );
  } catch {}
}

function outcomeFields(outcome: ScanOutcome): TelemetryFields {
  switch (outcome.status) {
    case 'missing':
      return { status: outcome.status };
    case 'read-failed':
      return {
        status: outcome.status,
        ioError: outcome.ioError ?? 'none',
        error: outcome.error,
      };
    case 'parse-failed':
      return { status: outcome.status, error: outcome.error };
    case 'clean':
      return {
        status: outcome.status,
        packageCount: outcome.inventory.packages.length,
        skippedPackageCount: outcome.inventory.skippedPackageCount,
        matchedPackageCount: 0,
      };
    case 'matched':
      return {
        status: outcome.status,
        packageCount: outcome.inventory.packages.length,
        skippedPackageCount: outcome.inventory.skippedPackageCount,
        matchedPackageCount: outcome.matchedPackageCount,
        blockedPackageName: outcome.firstMatch.name,
        blockedPackageVersion: outcome.firstMatch.version,
        ruleId: outcome.firstMatch.ruleId,
      };
  }
}

/**
 * uv writes the lockfile at the workspace root. The root discovery found wins
 * over a stale lockfile nearer `projectDir`.
 */
function findGeneratedLockfile({
  rootDir,
  projectDir,
  pythonPackage,
}: {
  rootDir: string;
  projectDir: string;
  pythonPackage: PythonPackage;
}): string {
  const root = resolve(rootDir);
  const candidates: string[] = [];
  if (pythonPackage.workspaceManifest) {
    candidates.push(
      join(root, dirname(pythonPackage.workspaceManifest.path), 'uv.lock')
    );
  }
  for (let dir = resolve(projectDir); ; dir = dirname(dir)) {
    candidates.push(join(dir, 'uv.lock'));
    if (dir === root || dir === dirname(dir)) {
      break;
    }
  }
  return (
    candidates.find(lockPath => fs.existsSync(lockPath)) ??
    join(projectDir, 'uv.lock')
  );
}

function dependencyCheckFailedError(): NowBuildError {
  return new NowBuildError({
    code: 'DEPENDENCY_SECURITY_CHECK_FAILED',
    message:
      'Vercel could not complete dependency security checks. Please retry the deployment.',
  });
}

/**
 * Like the npm lockfile scanner, a blocked package or unreadable file fails
 * only an enforced build. A missing or unparseable file is only reported.
 */
export class DependencyScanner {
  constructor(
    private readonly catalog: PypiMalwareCatalog,
    private readonly enforce: boolean
  ) {}

  /**
   * An unusable manifest is only reported: build-container already fails
   * enforced builds for it, and a newer schema must not fail them here.
   */
  static async load({
    span,
    env = process.env,
    manifestRootDir,
  }: {
    span: Span;
    env?: NodeJS.ProcessEnv;
    manifestRootDir?: string;
  }): Promise<DependencyScanner | undefined> {
    if (env.VERCEL_PYPI_LOCKFILE_SCANNER !== '1') {
      return undefined;
    }
    const enforce = env.VERCEL_ENABLE_PYPI_BLOCKED_PACKAGE_ENFORCEMENT === '1';

    return span.child(MANIFEST_TELEMETRY.spanName).trace(async manifestSpan => {
      const report = (fields: TelemetryFields) =>
        reportTelemetry(manifestSpan, MANIFEST_TELEMETRY, {
          mode: modeLabel(enforce),
          ...fields,
        });

      let manifest: MalwareManifest;
      try {
        manifest = await readMalwareManifest({
          path: env.VERCEL_MALWARE_MANIFEST_PATH || undefined,
          rootDir: manifestRootDir,
        });
      } catch (err) {
        report({
          status: 'failed',
          reason: err instanceof MalwareManifestError ? err.reason : 'unknown',
          error: errorMessage(err),
        });
        return undefined;
      }

      if (manifest.status !== 'loaded') {
        report({
          status: manifest.status,
          schemaVersion:
            manifest.status === 'no-pypi-rules'
              ? manifest.schemaVersion
              : undefined,
        });
        return undefined;
      }

      const catalog = new PypiMalwareCatalog(manifest.rules, env);
      report({
        status: manifest.status,
        schemaVersion: manifest.schemaVersion,
        ruleCount: manifest.rules.length,
        activeRuleCount: catalog.activeRuleCount,
      });
      return new DependencyScanner(catalog, enforce);
    });
  }

  // A workspace member installs from the root's lockfile even when it has its
  // own, so both are scanned.
  async scanCommittedLockfiles({
    span,
    rootDir,
    pythonPackage,
  }: ScanContext & { pythonPackage: PythonPackage }): Promise<void> {
    const lockFiles = new Map<string, PythonLockFile>();
    for (const lockFile of [
      pythonPackage.manifest?.lockFile,
      pythonPackage.workspaceLockFile,
    ]) {
      if (lockFile) {
        lockFiles.set(lockFile.path, lockFile);
      }
    }
    for (const { path, kind } of lockFiles.values()) {
      await this.scanLockfile(span, {
        path: join(rootDir, path),
        kind,
        source: 'committed',
      });
    }
  }

  async scanGeneratedLockfile({
    span,
    rootDir,
    projectDir,
    pythonPackage,
  }: ScanContext & {
    projectDir: string;
    pythonPackage: PythonPackage;
  }): Promise<void> {
    await this.scanLockfile(span, {
      path: findGeneratedLockfile({ rootDir, projectDir, pythonPackage }),
      kind: PythonLockFileKind.UvLock,
      source: 'generated',
    });
  }

  // Without a lockfile, only exact pins and all-version rules can match.
  async scanRequirements({
    span,
    rootDir,
    pythonPackage,
  }: ScanContext & { pythonPackage: PythonPackage }): Promise<void> {
    const origin = pythonPackage.manifest?.origin;
    if (
      origin?.kind !== PythonManifestConvertedKind.RequirementsTxt &&
      origin?.kind !== PythonManifestConvertedKind.RequirementsIn
    ) {
      return;
    }
    await this.scan(span, {
      path: join(rootDir, origin.path),
      surface: 'requirements',
      source: 'committed',
      readPackages: readRequirementsPackages,
    });
  }

  private async scanLockfile(
    span: Span,
    {
      path,
      kind,
      source,
    }: { path: string; kind: PythonLockFileKind; source: ScanSource }
  ): Promise<void> {
    await this.scan(span, {
      path,
      surface: kind,
      source,
      readPackages: async content =>
        kind === PythonLockFileKind.UvLock
          ? readUvLockPackages(content, path)
          : readPylockPackages(content),
    });
  }

  private async scan(
    parentSpan: Span,
    {
      path,
      surface,
      source,
      readPackages,
    }: {
      path: string;
      surface: ScanSurface;
      source: ScanSource;
      readPackages: ReadPackages;
    }
  ): Promise<void> {
    // The span is reported even when the scan fails the build.
    await parentSpan.child(SCAN_TELEMETRY.spanName).trace(async span => {
      const outcome = await this.evaluateFile(path, readPackages);
      reportTelemetry(span, SCAN_TELEMETRY, {
        surface,
        source,
        mode: modeLabel(this.enforce),
        ...outcomeFields(outcome),
        path,
      });

      if (!this.enforce) {
        return;
      }
      if (outcome.status === 'matched') {
        throw new NowBuildError({
          code: 'BLOCKED_PACKAGE',
          message: outcome.firstMatch.message,
          link: outcome.firstMatch.link,
        });
      }
      if (outcome.status === 'read-failed' && outcome.ioError) {
        throw dependencyCheckFailedError();
      }
    });
  }

  private async evaluateFile(
    path: string,
    readPackages: ReadPackages
  ): Promise<ScanOutcome> {
    let content: string;
    try {
      content = await fs.promises.readFile(path, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return { status: 'missing' };
      }
      return {
        status: 'read-failed',
        error: errorMessage(err),
        ioError: code && IO_ERROR_CODES.has(code) ? code : undefined,
      };
    }

    try {
      const inventory = await readPackages(content);
      const { matchedPackageCount, firstMatch } = this.catalog.matchPackages(
        inventory.packages
      );
      return firstMatch
        ? { status: 'matched', inventory, matchedPackageCount, firstMatch }
        : { status: 'clean', inventory };
    } catch (err) {
      return { status: 'parse-failed', error: errorMessage(err) };
    }
  }
}
