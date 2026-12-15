import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBuildContainer } from '../util';

/**
 * The build container sets this to `1` when it can turn an OCI image layout in
 * the build output into the function's image. A build can then deploy its
 * image from disk without relying on a registry push.
 */
export const CONTAINER_OCI_LAYOUT_ENV = 'VERCEL_CONTAINER_OCI_LAYOUT';

export function ociLayoutRequested(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env[CONTAINER_OCI_LAYOUT_ENV] === '1';
}

/**
 * Set to `1` when Dockerfile builds should also publish to Vercel Container
 * Registry during OCI layout deployments unless `publishContainerImages` is
 * explicitly configured in `vercel.json`.
 */
export const PUBLISH_CONTAINER_IMAGES_ENV = 'VERCEL_PUBLISH_CONTAINER_IMAGES';

export function publishContainerImagesByDefault(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env[PUBLISH_CONTAINER_IMAGES_ENV] === '1';
}

/** The image a deployment uses, from a registry or an OCI layout on disk. */
export type ImageOutput =
  | { kind: 'registry'; reference: string }
  | { kind: 'oci-layout'; directory: string; manifestDigest: string };

/**
 * Stage on `/vercel` so moving layers into `/vercel/output` can use renames.
 * Buildah's `.containers` directory can be a separate mount.
 */
export async function createOciLayoutStagingDir(
  prefix = 'vercel-container-layout-'
): Promise<string> {
  const parent = isBuildContainer() ? '/vercel' : tmpdir();
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, prefix));
}

export {
  extractVerifiedOciLayout,
  layoutRefPath,
  moveDirectory,
  verifyOciLayout,
} from './layout';
export { OciRegistryPuller } from './pull';
