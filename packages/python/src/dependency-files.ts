import toml from 'smol-toml';
import { satisfies, valid } from '@renovatebot/pep440';
import { parseRequirementsFile, parseUvLock } from '@vercel/python-analysis';
import type { PackageCoordinate } from './malware-catalog';
import { isRecord } from './utils';

const EXACT_PIN = /^\s*={2,3}\s*([^\s=*]+)\s*$/;

/**
 * Packages from any index or archive URL, since an index can mirror PyPI.
 * VCS, local, and project sources are only counted.
 */
export interface DependencyInventory {
  packages: PackageCoordinate[];
  skippedPackageCount: number;
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function isDirectArchive(value: unknown): boolean {
  return isRecord(value) && isHttpUrl(value.url);
}

export function readUvLockPackages(
  content: string,
  lockPath: string
): DependencyInventory {
  const inventory: DependencyInventory = {
    packages: [],
    skippedPackageCount: 0,
  };
  for (const pkg of parseUvLock(content, lockPath).packages) {
    if (pkg.source?.registry !== undefined || isDirectArchive(pkg.source)) {
      inventory.packages.push({ name: pkg.name, version: pkg.version });
    } else {
      inventory.skippedPackageCount++;
    }
  }
  return inventory;
}

function isReleasePylockPackage(
  pkg: unknown
): pkg is Required<PackageCoordinate> {
  return (
    isRecord(pkg) &&
    typeof pkg.name === 'string' &&
    typeof pkg.version === 'string' &&
    (isDirectArchive(pkg.archive) ||
      pkg.sdist !== undefined ||
      (Array.isArray(pkg.wheels) && pkg.wheels.length > 0))
  );
}

export function readPylockPackages(content: string): DependencyInventory {
  const { packages } = toml.parse(content);
  const inventory: DependencyInventory = {
    packages: [],
    skippedPackageCount: 0,
  };
  for (const pkg of Array.isArray(packages) ? (packages as unknown[]) : []) {
    if (isReleasePylockPackage(pkg)) {
      inventory.packages.push({ name: pkg.name, version: pkg.version });
    } else {
      inventory.skippedPackageCount++;
    }
  }
  return inventory;
}

function exactPin(specifier: string | undefined): string | undefined {
  const pin = specifier
    ?.split(',')
    .map(part => EXACT_PIN.exec(part)?.[1])
    .find(Boolean);
  return pin && valid(pin) && satisfies(pin, specifier!, { prereleases: true })
    ? pin
    : undefined;
}

/**
 * Lists requirements without resolving them. Markers are ignored so a
 * requirement is never dropped by a marker that may hold at install time.
 */
export async function readRequirementsPackages(
  content: string
): Promise<DependencyInventory> {
  const { requirements } = await parseRequirementsFile(content);
  const inventory: DependencyInventory = {
    packages: [],
    skippedPackageCount: 0,
  };
  for (const requirement of requirements) {
    if (!requirement.name || requirement.source || requirement.url) {
      inventory.skippedPackageCount++;
    } else {
      inventory.packages.push({
        name: requirement.name,
        version: exactPin(requirement.version),
      });
    }
  }
  return inventory;
}
