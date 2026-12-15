const fs = require('fs');
const path = require('path');
const { intoStripedChunks } = require('../../../utils/chunk-tests');

const {
  testDeployment,
} = require('../../../test/lib/deployment/test-deployment.js');

// Rust builds from source on every deployment, so give cargo room.
vi.setConfig({ testTimeout: 6 * 60 * 1000, hookTimeout: 6 * 60 * 1000 });

module.exports = function setupTests(groupIndex) {
  const fixturesPath = path.resolve(__dirname, 'fixtures');
  let fixtures = fs.readdirSync(fixturesPath).sort();

  if (typeof groupIndex !== 'undefined') {
    fixtures = intoStripedChunks(2, fixtures)[groupIndex - 1];

    console.log('testing group', groupIndex, fixtures);
  }

  for (const fixture of fixtures) {
    it.concurrent(`should build ${fixture}`, async () => {
      await expect(
        testDeployment(path.join(fixturesPath, fixture))
      ).resolves.toBeDefined();
    });
  }
};
