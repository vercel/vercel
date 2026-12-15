import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  testDeployment,
} = require('../../../test/lib/deployment/test-deployment.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, 'fixtures-e2e');
const fixtures = fs
  .readdirSync(fixturesPath)
  .filter(name => fs.statSync(path.join(fixturesPath, name)).isDirectory())
  .sort();

beforeAll(() => {
  if (!process.env.VERCEL_CLI_VERSION) {
    throw new Error(
      'Set VERCEL_CLI_VERSION to the preview CLI tarball for this branch before running backends E2E tests.'
    );
  }
});

for (const fixture of fixtures) {
  it.concurrent(
    `deploys ${fixture}`,
    { timeout: 10 * 60 * 1000, retry: 1 },
    async () => {
      await expect(
        testDeployment(path.join(fixturesPath, fixture))
      ).resolves.toBeDefined();
    }
  );
}
