import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveProjectCwd } from '../../../../src/util/projects/find-project-root';

// These tests use the real file system and the real services detection.
// `find-project-root.test.ts` replaces both with mocks.

const servicesConfig = {
  services: { api: { root: 'services/api', entrypoint: 'main.py' } },
};

describe('resolveProjectCwd() with config files on disk', () => {
  let projectRoot: string;
  let serviceDir: string;
  let markerPath: string;

  // A config that leaves a marker file when Node.js runs it.
  async function writeVercelTs() {
    await writeFile(
      join(projectRoot, 'vercel.ts'),
      `import { writeFileSync } from 'fs';\n` +
        `writeFileSync(${JSON.stringify(markerPath)}, 'ran');\n` +
        `export default ${JSON.stringify(servicesConfig)};\n`
    );
  }

  beforeEach(async () => {
    vi.stubEnv('VERCEL_USE_EXPERIMENTAL_SERVICES', '');
    projectRoot = await realpath(
      await mkdtemp(join(tmpdir(), 'resolve-project-cwd-'))
    );
    serviceDir = join(projectRoot, 'services', 'api');
    markerPath = join(projectRoot, 'vercel-ts-ran');
    await mkdir(join(projectRoot, '.git'));
    await mkdir(serviceDir, { recursive: true });
    await writeFile(join(serviceDir, 'main.py'), 'app = None\n');
    await writeFile(join(serviceDir, 'requirements.txt'), 'fastapi\n');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('should not run vercel.ts of a parent directory', async () => {
    await writeVercelTs();

    const result = await resolveProjectCwd(serviceDir);

    expect(result).toBe(serviceDir);
    expect(existsSync(markerPath)).toBe(false);
    expect(existsSync(join(projectRoot, '.vercel'))).toBe(false);
  });

  it('should use the compiled config and not run vercel.ts', async () => {
    await writeVercelTs();
    await mkdir(join(projectRoot, '.vercel'));
    await writeFile(
      join(projectRoot, '.vercel', 'vercel.json'),
      JSON.stringify(servicesConfig)
    );

    const result = await resolveProjectCwd(serviceDir);

    expect(result).toBe(projectRoot);
    expect(existsSync(markerPath)).toBe(false);
  });

  it('should use vercel.toml when the compiled config is older', async () => {
    await mkdir(join(projectRoot, '.vercel'));
    await writeFile(join(projectRoot, '.vercel', 'vercel.json'), '{}');
    await writeFile(
      join(projectRoot, 'vercel.toml'),
      `[services.api]\nroot = "services/api"\nentrypoint = "main.py"\n`
    );

    const result = await resolveProjectCwd(serviceDir);

    expect(result).toBe(projectRoot);
  });
});
