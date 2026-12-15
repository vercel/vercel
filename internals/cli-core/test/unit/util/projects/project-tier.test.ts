import { describe, expect, it } from 'vitest';
import { hasProjectTier } from '../../../../src/util/projects/project-tier';

describe('hasProjectTier', () => {
  it('is true for a project on the tier', () => {
    expect(hasProjectTier({ tier: 'priority' }, 'priority')).toBe(true);
  });

  it('is true for a project on a higher tier', () => {
    expect(hasProjectTier({ tier: 'critical' }, 'priority')).toBe(true);
  });

  it('is false for a project on a lower tier', () => {
    expect(hasProjectTier({ tier: 'priority' }, 'critical')).toBe(false);
  });

  it('is false for a project on no tier, or no project', () => {
    expect(hasProjectTier({}, 'priority')).toBe(false);
    expect(hasProjectTier(undefined, 'priority')).toBe(false);
  });

  it('is false for a tier this build does not know', () => {
    expect(hasProjectTier({ tier: 'platinum' } as never, 'priority')).toBe(
      false
    );
  });
});
