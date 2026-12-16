import { expect, it } from 'vitest';
import type { ExperimentalServiceV2, ServiceConfig } from '@vercel/build-utils';
import { getProtectedV2Services } from '../../src/service-source-protection';

const image = 'vcr.vercel.com/acme/shop/api:v1';

function service(
  name: string,
  root: string,
  extra: Partial<ExperimentalServiceV2> = {}
): ExperimentalServiceV2 {
  return {
    schema: 'experimentalServicesV2',
    name,
    root,
    builder: { src: `${root}/index.html`, use: '@vercel/static' },
    ...extra,
  } as ExperimentalServiceV2;
}

const names = (services: ExperimentalServiceV2[]) => services.map(s => s.name);

it('leaves out an image service without a root', () => {
  const authored: Record<string, ServiceConfig> = {
    web: { root: '.' },
    api: { image },
  };
  expect(
    names(
      getProtectedV2Services(
        [service('web', '.'), service('api', '.', { image })],
        authored
      )
    )
  ).toEqual(['web']);
});

it('keeps an image service with an explicit root, including "."', () => {
  const authored: Record<string, ServiceConfig> = {
    web: { root: '.' },
    api: { root: '.', image },
    worker: { root: 'worker', image },
  };
  expect(
    names(
      getProtectedV2Services(
        [
          service('web', '.'),
          service('api', '.', { image }),
          service('worker', 'worker', { image }),
        ],
        authored
      )
    )
  ).toEqual(['web', 'api', 'worker']);
});

it('keeps image services the authored config does not describe', () => {
  // Services generated during the build are resolved from a different config;
  // without it, nothing proves the root was omitted.
  expect(
    names(
      getProtectedV2Services(
        [service('api', '.', { image }), service('jobs', 'jobs', { image })],
        undefined
      )
    )
  ).toEqual(['api', 'jobs']);
  expect(
    names(
      getProtectedV2Services([service('jobs', 'jobs', { image })], {
        jobs: { image },
      })
    )
  ).toEqual(['jobs']);
});
