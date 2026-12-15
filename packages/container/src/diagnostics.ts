import { join } from 'node:path';
import {
  writeProjectManifest,
  createDiagnostics,
  MANIFEST_VERSION,
  type Diagnostics,
  type PackageManifest,
} from '@vercel/build-utils';

/**
 * Where a build's manifest is kept, under `.vercel/`. Builds that share a
 * `workPath` can run concurrently, so each daemon gets its own.
 */
function manifestSlot(daemonName?: string): string {
  return daemonName === undefined
    ? 'container'
    : join('container', 'daemons', daemonName);
}

export async function generateProjectManifest({
  workPath,
  framework,
  serviceType,
  daemonName,
}: {
  workPath: string;
  framework?: string | null;
  serviceType?: string | null;
  daemonName?: string;
}): Promise<void> {
  try {
    const manifest: PackageManifest = {
      version: MANIFEST_VERSION,
      runtime: 'container',
      ...(framework ? { framework } : {}),
      ...(serviceType ? { serviceType } : {}),
      dependencies: [],
    };
    await writeProjectManifest(manifest, workPath, manifestSlot(daemonName));
  } catch {
    // Never throw — build must succeed
  }
}

export const diagnostics: Diagnostics = options =>
  createDiagnostics(manifestSlot(options.config?.daemon?.name))(options);
