import type {
  ExecutableImage,
  ExecutableImageBuilder,
} from '@vercel/container';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateExecutable } from './validate-executable';

// Versioned independently of the producer's proposed Go output schema. The
// external adapter loads this module only when it encounters a Go output, and
// writes a container function from the image it returns.
export const version = 2;

export type GoFunctionType = 'route' | 'middleware';

const GO_CONTAINER_REPOSITORY = 'next-go';
// The platform resolves container functions only from vcr.vercel.com.
const DIGEST_PINNED_VCR_REF =
  /^vcr\.vercel\.com\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*@sha256:[a-f0-9]{64}$/;
const SHA256_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

/** A Go function packaged as a container image. */
export interface PreparedGoContainer {
  /**
   * The image the platform runs: a digest-pinned registry reference, or the
   * manifest digest of `image` when the image is an OCI layout.
   */
  handler: string;
  /** The OCI layout to copy into the function, when building layouts. */
  image?: { type: 'oci-layout'; directory: string };
}

interface BuildState {
  builder: Promise<ExecutableImageBuilder>;
  /** Where OCI layouts are staged until the adapter copies them. */
  layoutsDir: Promise<string>;
  /** One image per unique executable, keyed by its SHA-256. */
  images: Map<string, Promise<PreparedGoContainer>>;
}

let state: BuildState | undefined;

function getState(): BuildState {
  if (!state) {
    const builder = import('@vercel/container').then(container =>
      container.ExecutableImageBuilder.create({
        repository: GO_CONTAINER_REPOSITORY,
        env: process.env,
      })
    );
    // prepareGoFunction and close() report a failed builder.
    builder.catch(() => {});
    state = {
      builder,
      layoutsDir: mkdtemp(join(tmpdir(), 'next-go-images-')),
      images: new Map(),
    };
  }
  return state;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function toPreparedFunction(
  image: ExecutableImage,
  userServerPath: string,
  layoutDir: string
): Promise<PreparedGoContainer> {
  if (image.kind === 'registry') {
    if (
      typeof image.reference !== 'string' ||
      !DIGEST_PINNED_VCR_REF.test(image.reference)
    ) {
      throw new Error(
        `Expected a digest-pinned Vercel Container Registry image for Go server "${userServerPath}".`
      );
    }
    return { handler: image.reference };
  }
  if (
    image.kind !== 'oci-layout' ||
    typeof image.manifestDigest !== 'string' ||
    !SHA256_DIGEST_RE.test(image.manifestDigest) ||
    image.directory !== layoutDir ||
    !(await lstat(layoutDir).catch(() => undefined))?.isDirectory()
  ) {
    throw new Error(
      `Expected a verified OCI image layout for Go server "${userServerPath}".`
    );
  }
  return {
    handler: image.manifestDigest,
    image: { type: 'oci-layout', directory: layoutDir },
  };
}

async function buildImage(
  current: BuildState,
  userServerPath: string,
  executablePath: string,
  digest: string
): Promise<PreparedGoContainer> {
  const builder = await current.builder;
  const layoutDir = join(await current.layoutsDir, digest);
  const image = await builder.build({ executablePath, layoutDir });
  return toPreparedFunction(image, userServerPath, layoutDir);
}

/**
 * Packages a precompiled Go route or middleware as a container image.
 * Functions compiled into the same executable share one image.
 */
export async function prepareGoFunction(options: {
  userServerPath: string;
  type: GoFunctionType;
}): Promise<PreparedGoContainer> {
  if (options.type !== 'route' && options.type !== 'middleware') {
    throw new Error(
      `Unsupported Go function type ${JSON.stringify(options.type)}: expected "route" or "middleware".`
    );
  }
  // The prebuilt-static buildpack doesn't validate the binary.
  await validateExecutable(options.userServerPath);
  // The image builder only stages a regular file, never a symlink, so build
  // from the file the producer's output resolves to.
  const executablePath = await realpath(options.userServerPath);
  const digest = await sha256File(executablePath);
  const current = getState();
  let image = current.images.get(digest);
  if (!image) {
    image = buildImage(current, options.userServerPath, executablePath, digest);
    current.images.set(digest, image);
  }
  return image;
}

/**
 * Releases the image builder and staged layouts, if any image was built. The
 * adapter calls this once after writing every Go function, whether or not the
 * build succeeded.
 */
export async function close(): Promise<void> {
  const current = state;
  state = undefined;
  if (!current) return;
  try {
    const builder = await current.builder.catch(() => undefined);
    await builder?.close();
  } finally {
    await rm(await current.layoutsDir, { recursive: true, force: true });
  }
}
