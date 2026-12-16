import { describe, expect, it } from 'vitest';
import { FileBlob, Lambda } from '@vercel/build-utils';
import { groupLambdas } from '../../../../src/util/describe/vendor/packages/group-lambdas/src/group-lambdas';

const perimeterA = 'pmtr_0123456789abcdefghijklmnopqr';
const perimeterB = 'pmtr_abcdefghijklmnopqr0123456789';

function createLambda(perimeter?: string) {
  return new Lambda({
    files: { 'index.js': new FileBlob({ data: 'export default {}' }) },
    handler: 'index.js',
    runtime: 'nodejs22.x',
    experimentalAllowBundling: true,
    perimeter,
  });
}

describe.each([undefined, 'all'] as const)('groupLambdas force=%s', force => {
  async function group(first?: string, second?: string) {
    return groupLambdas(
      { first: createLambda(first), second: createLambda(second) },
      { force, maxBundleSizeMb: undefined, debug: undefined }
    );
  }

  it('bundles functions with the same perimeter', async () => {
    const result = await group(perimeterA, perimeterA);

    expect(result.first).toBe(result.second);
    expect(result.first.perimeter).toBe(perimeterA);
  });

  it('keeps functions with different perimeters separate', async () => {
    const result = await group(perimeterA, perimeterB);

    expect(result.first).not.toBe(result.second);
    expect(result.first.perimeter).toBe(perimeterA);
    expect(result.second.perimeter).toBe(perimeterB);
  });

  it('keeps functions with and without a perimeter separate', async () => {
    const result = await group(perimeterA, undefined);

    expect(result.first).not.toBe(result.second);
    expect(result.first.perimeter).toBe(perimeterA);
    expect(result.second.perimeter).toBeUndefined();
  });

  it('still bundles functions without a perimeter', async () => {
    const result = await group();

    expect(result.first).toBe(result.second);
    expect(result.first.perimeter).toBeUndefined();
  });
});
