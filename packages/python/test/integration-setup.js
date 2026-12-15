const fs = require('fs');
const path = require('path');
const { intoStripedChunks } = require('../../../utils/chunk-tests');

const {
  testDeployment,
} = require('../../../test/lib/deployment/test-deployment.js');

vi.setConfig({ testTimeout: 4 * 60 * 1000, hookTimeout: 4 * 60 * 1000 });

module.exports = function setupTests(groupIndex) {
  const fixturesPath = path.resolve(__dirname, 'fixtures');
  const testsThatFailToBuild = new Map([
    ['10-fail-build-invalid-pipfile', 'Could not parse config file'],
    [
      '11-fail-build-invalid-python36',
      'Python version "3.6" detected in Pipfile.lock is discontinued and must be upgraded.',
    ],
    // The fixture's own manifest blocks a harmless package, so this also
    // proves VERCEL_MALWARE_MANIFEST_PATH is read and blocking is enforced.
    ['66-pypi-blocked-package', 'Test manifest blocked cowpy==1.1.5.'],
  ]);
  const allFixtures = fs.readdirSync(fixturesPath).sort();
  const skipFixtures = [];

  let chunkedFixtures = allFixtures.filter(
    fixture => !skipFixtures.includes(fixture)
  );
  if (typeof groupIndex !== 'undefined') {
    chunkedFixtures = intoStripedChunks(7, chunkedFixtures)[groupIndex - 1];

    console.log('testing group', groupIndex, chunkedFixtures);
  }

  for (const fixture of chunkedFixtures) {
    const errMsg = testsThatFailToBuild.get(fixture);
    if (errMsg) {
      it.concurrent(`should fail to build ${fixture}`, async () => {
        let err;
        try {
          await testDeployment(path.join(fixturesPath, fixture));
        } catch (caught) {
          err = caught;
        }
        // A fixture listed here must actually fail: a build that succeeds
        // leaves `err` undefined and fails the assertion below.
        expect(err?.deployment?.errorMessage).toContain(errMsg);
      });
      continue;
    }
    it.concurrent(`should build ${fixture}`, async () => {
      await expect(
        testDeployment(path.join(fixturesPath, fixture))
      ).resolves.toBeDefined();
    });
  }
};
