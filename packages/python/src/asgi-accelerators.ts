import { debug } from '@vercel/build-utils';
import type { InstalledPythonDistributions } from './installed-distributions';
import type { UvRunner } from './uv';

/**
 * Optional uvicorn speedups. The runtime's vendored uvicorn runs with
 * `loop="auto"` and `http="auto"`, so it switches to them when they are
 * importable and falls back to asyncio and h11 otherwise.
 */
export const ASGI_ACCELERATOR_REQUIREMENTS = {
  httptools: 'httptools==0.9.0',
  uvloop: 'uvloop==0.24.0',
} as const;

export type AsgiAcceleratorName = keyof typeof ASGI_ACCELERATOR_REQUIREMENTS;

export const DISABLE_ASGI_ACCELERATORS_ENV =
  'VERCEL_PYTHON_DISABLE_ASGI_ACCELERATORS';

/**
 * The accelerators to inject: those not already installed, when the venv
 * contains Starlette (directly or through FastAPI).
 */
export function getMissingAsgiAccelerators({
  installedDistributions,
  env,
}: {
  installedDistributions: Pick<
    InstalledPythonDistributions,
    'getInstalledVersion'
  >;
  env: NodeJS.ProcessEnv;
}): AsgiAcceleratorName[] {
  const flag = env[DISABLE_ASGI_ACCELERATORS_ENV];
  if (flag === '1' || flag === 'true') {
    return [];
  }
  if (installedDistributions.getInstalledVersion('starlette') === null) {
    return [];
  }
  return (
    Object.keys(ASGI_ACCELERATOR_REQUIREMENTS) as AsgiAcceleratorName[]
  ).filter(name => installedDistributions.getInstalledVersion(name) === null);
}

/**
 * Install each accelerator from a wheel. A failure (e.g. no wheel for the
 * target Python) only costs the speedup, so it warns instead of failing.
 * Returns the names that were installed.
 */
export async function installAsgiAccelerators({
  names,
  uv,
  venvPath,
  projectDir,
  pipPlatformArgs,
}: {
  names: AsgiAcceleratorName[];
  uv: UvRunner;
  venvPath: string;
  projectDir: string;
  pipPlatformArgs: string[];
}): Promise<AsgiAcceleratorName[]> {
  const installed: AsgiAcceleratorName[] = [];
  for (const name of names) {
    const requirement = ASGI_ACCELERATOR_REQUIREMENTS[name];
    debug(`Installing ${requirement}`);
    try {
      await uv.pip({
        venvPath,
        projectDir,
        args: [
          'install',
          '--link-mode',
          'copy',
          '--no-require-hashes',
          '--only-binary',
          name,
          ...pipPlatformArgs,
          requirement,
        ],
      });
      installed.push(name);
    } catch (err) {
      console.warn(
        `Warning: could not install ${requirement}; continuing without it. ` +
          `${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return installed;
}
