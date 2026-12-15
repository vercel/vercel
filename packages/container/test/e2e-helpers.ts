import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, it } from 'vitest';

const {
  testDeployment,
} = require('../../../test/lib/deployment/test-deployment.js');

export const E2E_TEST_OPTIONS = { timeout: 10 * 60 * 1000, retry: 1 } as const;

export function requireCliVersionForE2E(): void {
  beforeAll(() => {
    if (!process.env.VERCEL_CLI_VERSION) {
      throw new Error(
        'Set VERCEL_CLI_VERSION to the preview CLI tarball for this branch before running buildpack deployment tests.'
      );
    }
  });
}

// The fixtures deploy concurrently, so wall-clock time is roughly one
// deployment (about 4 minutes in CI). Cap the worst case: a fixture that hangs
// rather than failing fast gets one retry of 10 minutes, keeping the run within
// the CI step budget instead of the shared `retry: 3` × 12-minute default.
export function registerRuntimeFixtures(
  runtime: string,
  names: string[]
): void {
  requireCliVersionForE2E();
  for (const fixture of names) {
    it.concurrent(
      `deploys ${runtime} ${fixture}`,
      E2E_TEST_OPTIONS,
      async () => {
        await testDeployment(
          path.join(__dirname, 'fixtures', runtime, fixture)
        );
      }
    );
  }
}

export async function testOciLayoutDeployment(
  fixturePath: string,
  projectName: string
): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), `vercel-e2e-${projectName}-`));
  try {
    cpSync(fixturePath, dir, { recursive: true });
    const configPath = path.join(dir, 'vercel.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.name = projectName;
    config.build = {
      ...config.build,
      env: {
        ...config.build?.env,
        VERCEL_CONTAINER_OCI_LAYOUT: '1',
      },
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2));

    const probesPath = path.join(dir, 'probes.json');
    const probesDoc = JSON.parse(readFileSync(probesPath, 'utf8'));
    probesDoc.probes = [
      ...probesDoc.probes,
      { logMustContain: 'Fetching the buildpack run image' },
      { logMustNotContain: 'Ensuring registry repository' },
      { logMustNotContain: 'Image reference vcr.vercel.com/' },
    ];
    writeFileSync(probesPath, JSON.stringify(probesDoc, null, 2));

    await testDeployment(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export { testDeployment };
