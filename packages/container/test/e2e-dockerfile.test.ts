import path from 'node:path';
import { buildFileTree } from '@vercel/client';
import { it } from 'vitest';
import {
  E2E_TEST_OPTIONS,
  requireCliVersionForE2E,
  testDeployment,
} from './e2e-helpers';

requireCliVersionForE2E();

it.concurrent(
  'deploys a Dockerfile as an OCI layout while publishing to VCR',
  E2E_TEST_OPTIONS,
  async () => {
    await testDeployment(
      path.join(__dirname, 'fixtures', 'dockerfile', '01-publish-oci-layout')
    );
  }
);

// `testDeployment` uploads every file in a fixture, as a Git checkout has them.
// This fixture uploads the files `vercel deploy` would, so the build only
// leaves out `ignored.txt` if the CLI uploaded `.dockerignore`.
it.concurrent(
  'deploys a Dockerfile with the .dockerignore uploaded by vercel deploy',
  E2E_TEST_OPTIONS,
  async () => {
    const fixturePath = path.join(
      __dirname,
      'fixtures',
      'dockerfile',
      '00-dockerignore'
    );
    const { fileList } = await buildFileTree(
      fixturePath,
      { isDirectory: true },
      () => {}
    );
    await testDeployment(fixturePath, {
      files: fileList.map(file => path.relative(fixturePath, file)),
    });
  }
);
