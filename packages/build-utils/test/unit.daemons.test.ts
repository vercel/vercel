import { describe, expect, it } from 'vitest';
import {
  getDaemonImageRepository,
  getDaemonNames,
  getVcrImageProblem,
  normalizeVcrImageRef,
  VCR_IMAGE_PATTERN,
} from '../src';

describe('getDaemonNames', () => {
  it('lists configured daemons', () => {
    expect(
      getDaemonNames({
        daemons: {
          heartbeat: {
            root: 'daemon',
            entrypoint: 'Dockerfile',
            instances: { sfo1: 1 },
          },
          worker: { root: 'worker', entrypoint: 'Dockerfile', instances: {} },
        },
      })
    ).toEqual(['heartbeat', 'worker']);
  });

  it.each([
    undefined,
    null,
    {},
    { daemons: {} },
    { daemons: null },
    { daemons: ['heartbeat'] },
    { daemons: 'heartbeat' },
  ])('returns no names for %j', config => {
    expect(getDaemonNames(config)).toEqual([]);
  });
});

describe('getDaemonImageRepository', () => {
  it.each([
    ['heartbeat', 'daemon.heartbeat'],
    ['celery_worker', 'daemon.celery_worker'],
    ['worker-1', 'daemon.worker-1'],
    ['a--b', 'daemon.a-b'],
  ])('names the repository for %s', (name, repository) => {
    expect(getDaemonImageRepository(name)).toBe(repository);
  });

  it('never matches a service repository', () => {
    // Service names match `^[a-z]([a-z0-9_-]*[a-z0-9])?$`, so they can't contain `.`.
    expect(getDaemonImageRepository('web')).toContain('.');
  });
});

describe('VCR_IMAGE_PATTERN', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const pattern = new RegExp(VCR_IMAGE_PATTERN);

  it.each([
    'vcr.vercel.com/acme/shop/api:v1',
    `vcr.vercel.com/acme/shop/api@${digest}`,
    `vcr.vercel.com/acme/shop/api:v1@${digest}`,
    'vcr.vercel.com/acme-inc/my-shop/daemon.celery_beat:3a1b2c3d4e5f',
    'vcr.vercel.com/acme/shop/api',
  ])('accepts %s', image => {
    expect(pattern.test(image)).toBe(true);
  });

  it.each([
    'vcr.vercel.com/acme/shop/api:',
    'vcr.vercel.com/acme/shop/api@',
    'vcr.vercel.com/shop/api:v1',
    'vcr.vercel.com/acme/shop/team/api:v1',
    'ghcr.io/acme/shop/api:v1',
    'nginx:latest',
    'https://vcr.vercel.com/acme/shop/api:v1',
    'vcr.vercel.com/Acme/shop/api:v1',
    'vcr.vercel.com/acme/shop/api@sha256:abc',
  ])('rejects %s', image => {
    expect(pattern.test(image)).toBe(false);
  });
});

describe('getVcrImageProblem', () => {
  const digest = `sha256:${'a'.repeat(64)}`;

  it.each([
    'vcr.vercel.com/acme/shop/api:v1',
    `vcr.vercel.com/acme/shop/api@${digest}`,
    `vcr.vercel.com/acme/shop/api:v1@${digest}`,
    // No tag or digest means `:latest`.
    'vcr.vercel.com/acme/shop/api',
  ])('accepts %s', image => {
    expect(getVcrImageProblem(image)).toBeUndefined();
  });

  const otherRegistry =
    'must come from Vercel Container Registry, such as "vcr.vercel.com/<team>/<project>/<repository>:<tag>". Other registries aren\'t supported.';
  const badFormat =
    'must be in the form "vcr.vercel.com/<team>/<project>/<repository>", optionally followed by ":<tag>" or "@sha256:<digest>".';
  it.each([
    ['ghcr.io/acme/shop/api:v1', otherRegistry],
    ['nginx:latest', otherRegistry],
    ['https://vcr.vercel.com/acme/shop/api:v1', otherRegistry],
    ['', otherRegistry],
    ['vcr.vercel.com/acme/shop/api:', badFormat],
    ['vcr.vercel.com/shop/api:v1', badFormat],
    ['vcr.vercel.com/acme/shop/team/api:v1', badFormat],
    ['vcr.vercel.com/Acme/shop/api:v1', badFormat],
    ['vcr.vercel.com/acme/shop/api@sha256:abc', badFormat],
    [`vcr.vercel.com/acme/shop/api:${'a'.repeat(1024)}`, badFormat],
  ])('rejects %s', (image, problem) => {
    expect(getVcrImageProblem(image)).toBe(problem);
  });
});

describe('normalizeVcrImageRef', () => {
  const digest = `sha256:${'a'.repeat(64)}`;

  it('adds :latest to a ref with neither a tag nor a digest', () => {
    expect(normalizeVcrImageRef('vcr.vercel.com/acme/shop/api')).toBe(
      'vcr.vercel.com/acme/shop/api:latest'
    );
    expect(
      normalizeVcrImageRef('vcr.vercel.com/acme-inc/my-shop/daemon.celery_beat')
    ).toBe('vcr.vercel.com/acme-inc/my-shop/daemon.celery_beat:latest');
  });

  it.each([
    'vcr.vercel.com/acme/shop/api:v1',
    'vcr.vercel.com/acme/shop/api:latest',
    `vcr.vercel.com/acme/shop/api@${digest}`,
    `vcr.vercel.com/acme/shop/api:v1@${digest}`,
  ])('keeps %s as written', image => {
    expect(normalizeVcrImageRef(image)).toBe(image);
  });
});
