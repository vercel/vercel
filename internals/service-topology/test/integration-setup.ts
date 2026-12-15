import fs from 'fs';
import { join } from 'path';
import { expect, it, vi } from 'vitest';

const { intoStripedChunks } = require('../../../utils/chunk-tests');
const {
  testDeployment,
} = require('../../../test/lib/deployment/test-deployment');

vi.setConfig({ testTimeout: 10 * 60 * 1000, hookTimeout: 10 * 60 * 1000 });

const TOTAL_GROUPS = 4;

export function registerServiceTopologyTests(groupIndex?: number): void {
  const fixturesPath = join(__dirname, 'fixtures', 'e2e');
  let e2eFixtures = fs
    .readdirSync(fixturesPath)
    .filter(name => fs.statSync(join(fixturesPath, name)).isDirectory())
    .sort();

  if (typeof groupIndex !== 'undefined') {
    e2eFixtures = intoStripedChunks(TOTAL_GROUPS, e2eFixtures)[groupIndex - 1];
  }

  for (const fixture of e2eFixtures) {
    it.concurrent(`Test e2e fixture "${fixture}"`, async () => {
      const deployment = await testDeployment(join(fixturesPath, fixture));
      expect(deployment).toBeDefined();
    });
  }
}
