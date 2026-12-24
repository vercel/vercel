const path = require('path');
const { getProjectName } = require('./test-deployment.js');

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('getProjectName', () => {
  // Existing e2e projects are keyed by these names, and some fixtures depend
  // on what those projects allow (new projects reject `experimentalServices`,
  // for example). Changing a name moves the fixture to a new project.
  it('uses the fixture directory basename', () => {
    expect(
      getProjectName(
        path.join(REPO_ROOT, 'packages/node/test/fixtures/01-cowsay')
      )
    ).toBe('01-cowsay');
    expect(
      getProjectName(
        path.join(
          REPO_ROOT,
          'internals/service-topology/test/fixtures/15-services-worker-celery'
        )
      )
    ).toBe('15-services-worker-celery');
    expect(getProjectName(path.join(REPO_ROOT, 'examples/vitepress'))).toBe(
      'vitepress'
    );
  });

  it('lowercases and replaces underscores and dots with dashes', () => {
    expect(getProjectName('/tmp/vercel-e2e-My_Fixture.1')).toBe(
      'vercel-e2e-my-fixture-1'
    );
  });
});
