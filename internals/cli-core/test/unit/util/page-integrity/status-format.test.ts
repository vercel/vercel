import { describe, expect, it } from 'vitest';
import { getPageIntegrityEnabledState } from '../../../../src/util/page-integrity/format';
import {
  formatEnforcementWarning,
  formatNewResources,
  formatNotifications,
} from '../../../../src/util/page-integrity/status-format';
import type { PageIntegrityConfig } from '../../../../src/util/page-integrity/types';

const lastSeen = Date.UTC(2026, 9, 14, 12, 30);

describe('status formatters', () => {
  const config: PageIntegrityConfig = {
    enabled: true,
    mode: 'enforce',
    enforcementScope: 'all',
    enforcePercentage: 100,
    enabledForPaths: [{ match: 'equals', value: '/checkout' }],
  };

  it.each([
    ['report-only', 'block', 'Allowed (blocking is disabled)'],
    ['enforce', 'allow', 'Allowed until reviewed'],
    ['enforce', 'block', 'Blocked until reviewed'],
  ] as const)('describes new resources in %s mode with the %s policy', (mode, policy, expected) => {
    const state = getPageIntegrityEnabledState({ ...config, mode });
    expect(formatNewResources(state, policy)).toBe(expected);
  });

  it.each([
    [undefined, 'Disabled'],
    [
      { enabled: true, autosubscribeOwners: false, userPreferences: [] },
      'Disabled',
    ],
    [
      {
        enabled: true,
        autosubscribeOwners: false,
        userPreferences: [{ subscribed: false }, { subscribed: true }],
      },
      'Enabled',
    ],
    [
      { enabled: true, autosubscribeOwners: true, userPreferences: [] },
      'Enabled',
    ],
    [
      { enabled: false, autosubscribeOwners: true, userPreferences: [] },
      'Disabled',
    ],
    [{ enabled: true, autosubscribeOwners: false }, 'Disabled'],
  ])('shows notifications %j as %s', (notifications, expected) => {
    expect(formatNotifications({ ...config, notifications })).toBe(expected);
  });

  it('shows notifications as disabled while Page Integrity is off', () => {
    expect(
      formatNotifications({
        ...config,
        enabled: false,
        notifications: {
          enabled: true,
          autosubscribeOwners: true,
          userPreferences: [],
        },
      })
    ).toBe('Disabled');
  });

  it('leaves the sample path out of the strict-dynamic warning', () => {
    expect(
      formatEnforcementWarning({
        type: 'strict_dynamic_detected',
        directive: 'script-src',
        lastSeen,
        samplePath: '/checkout',
      })
    ).toBe(
      "Some pages send 'strict-dynamic' in script-src, so browsers ignore approved hosts there. Remove it from your Content-Security-Policy."
    );
  });

  it('names both directives when the warning has none', () => {
    expect(
      formatEnforcementWarning({
        type: 'strict_dynamic_detected',
        directive: null,
        lastSeen,
        samplePath: null,
      })
    ).toMatch(/^Some pages send 'strict-dynamic' in script-src\/default-src,/);
  });

  it('skips warning types it does not know', () => {
    expect(
      formatEnforcementWarning({
        type: 'something_new',
        directive: null,
        lastSeen,
        samplePath: null,
      })
    ).toBeNull();
  });
});
