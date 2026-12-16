import path from 'node:path';
import { it } from 'vitest';
import {
  E2E_TEST_OPTIONS,
  requireCliVersionForE2E,
  testOciLayoutDeployment,
} from './e2e-helpers';

requireCliVersionForE2E();

const ociLayoutFixtures: { runtime: string; fixture: string; name: string }[] =
  [
    {
      runtime: 'go',
      fixture: '00-net-http',
      name: '00-go-net-http-oci-layout',
    },
    {
      runtime: 'go',
      fixture: '06-cgo',
      name: '06-go-cgo-oci-layout',
    },
    {
      runtime: 'rust',
      fixture: '00-http',
      name: '00-rust-http-oci-layout',
    },
  ];

for (const { runtime, fixture, name } of ociLayoutFixtures) {
  it.concurrent(
    `deploys ${runtime} ${fixture} (OCI layout)`,
    E2E_TEST_OPTIONS,
    async () => {
      await testOciLayoutDeployment(
        path.join(__dirname, 'fixtures', runtime, fixture),
        name
      );
    }
  );
}
