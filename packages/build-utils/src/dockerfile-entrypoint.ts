/**
 * A Dockerfile stage name, as passed to `docker build --target`. Lowercase
 * only: BuildKit lowercases stage names, but buildah matches them exactly.
 */
const DOCKERFILE_STAGE_RE = /^[a-z][a-z0-9_.-]{0,255}$/;

/**
 * Split a container entrypoint like `docker/Dockerfile#worker` into the
 * Dockerfile path and the stage to build. Only a `#` in the last path segment
 * starts a stage, so `#` in a directory name stays part of the path.
 * `buildTarget` is `undefined` when the entrypoint names no stage.
 */
export function splitDockerfileEntrypoint(entrypoint: string): {
  path: string;
  buildTarget?: string;
} {
  const lastSeparator = Math.max(
    entrypoint.lastIndexOf('/'),
    entrypoint.lastIndexOf('\\')
  );
  const hash = entrypoint.indexOf('#', lastSeparator + 1);
  if (hash === -1) {
    return { path: entrypoint };
  }
  return {
    path: entrypoint.slice(0, hash),
    buildTarget: entrypoint.slice(hash + 1),
  };
}

/** Whether `stage` is a valid Dockerfile stage name to build. */
export function isValidDockerfileStage(stage: string): boolean {
  return DOCKERFILE_STAGE_RE.test(stage);
}

/** User-facing rule for a valid stage, to append to error messages. */
export const DOCKERFILE_STAGE_HINT =
  'A stage after `#` must start with a lowercase letter and contain only lowercase letters, digits, `.`, `_` and `-`, up to 256 characters.';
