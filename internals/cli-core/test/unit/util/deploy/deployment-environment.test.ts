import { describe, expect, it } from 'vitest';
import type { CustomEnvironment } from '@vercel-internals/types';
import {
  getDeploymentEnvironment,
  getDeploymentEnvironmentLabel,
} from '../../../../src/util/deploy/deployment-environment';

const staging = {
  id: 'env_staging',
  slug: 'staging',
  type: 'preview',
} as CustomEnvironment;

describe('getDeploymentEnvironment', () => {
  it.each([
    [
      'production',
      { target: 'production' as const },
      'production',
      'Production',
    ],
    ['preview (null target)', { target: null }, 'preview', 'Preview'],
    ['preview (no target)', { target: undefined }, 'preview', 'Preview'],
    [
      'a custom environment',
      { target: null, customEnvironment: staging },
      'staging',
      'staging',
    ],
  ])('names %s', (_label, deployment, environment, label) => {
    expect(getDeploymentEnvironment(deployment)).toBe(environment);
    expect(getDeploymentEnvironmentLabel(deployment)).toBe(label);
  });
});
