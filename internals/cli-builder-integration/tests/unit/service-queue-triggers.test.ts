import {
  ContainerImage,
  FileBlob,
  Lambda,
  type ExperimentalService,
} from '@vercel/build-utils';
import { describe, expect, it } from 'vitest';
import { attachQueueServiceTrigger } from '../../src/do-build';

const service: ExperimentalService = {
  schema: 'experimentalServices',
  name: 'worker',
  type: 'worker',
  runtime: 'container',
  entrypoint: 'Dockerfile',
  topics: [{ topic: 'jobs', retryAfterSeconds: 30, initialDelaySeconds: 5 }],
  builder: { src: 'Dockerfile', use: '@vercel/container' },
};

describe('attachQueueServiceTrigger', () => {
  it('preserves and deduplicates subscriptions on container worker outputs', () => {
    const existingTrigger = {
      type: 'queue/v2beta' as const,
      topic: 'other',
      consumer: 'existing',
    };
    const image = new ContainerImage({
      files: {},
      handler: `vcr.vercel.com/acme/project/worker@sha256:${'a'.repeat(64)}`,
      runtime: 'container',
      experimentalTriggers: [existingTrigger],
    });
    const staticFile = new FileBlob({ data: 'static content' });
    const output = { container: image, 'index.html': staticFile };

    attachQueueServiceTrigger(output, service);
    attachQueueServiceTrigger(output, service);

    expect(image.experimentalTriggers).toEqual([
      existingTrigger,
      {
        type: 'queue/v2beta',
        topic: 'jobs',
        consumer: '_S__svc_Sworker_Sindex',
        retryAfterSeconds: 30,
        initialDelaySeconds: 5,
      },
    ]);
    expect(staticFile).not.toHaveProperty('experimentalTriggers');
  });

  it.each([
    'v2',
    'v3',
  ])('still attaches triggers to %s Lambda outputs', version => {
    const lambda = new Lambda({
      files: {},
      handler: 'index.handler',
      runtime: 'nodejs22.x',
    });
    const output = version === 'v2' ? { index: lambda } : lambda;

    attachQueueServiceTrigger(output, service);

    expect(lambda.experimentalTriggers).toEqual([
      {
        type: 'queue/v2beta',
        topic: 'jobs',
        consumer: '_S__svc_Sworker_Sindex',
        retryAfterSeconds: 30,
        initialDelaySeconds: 5,
      },
    ]);
  });
});
