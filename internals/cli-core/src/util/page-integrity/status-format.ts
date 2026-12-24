import type {
  PageIntegrityConfig,
  PageIntegrityEnabledState,
  PageIntegrityEnforcementWarning,
} from './types';

// The policy only applies while blocking is on. With blocking off, nothing is
// blocked whatever the saved policy says.
export function formatNewResources(
  { blocking }: PageIntegrityEnabledState,
  policy: PageIntegrityConfig['newResourceBlockingPolicy']
): string {
  if (!blocking.enabled) return 'Allowed (blocking is disabled)';
  return policy === 'block'
    ? 'Blocked until reviewed'
    : 'Allowed until reviewed';
}

// Matches the dashboard's status bar: notifications only count as on when
// someone receives them. Nothing is recorded while Page Integrity is off, so
// nothing would be sent either.
export function notificationsEnabled({
  enabled,
  notifications,
}: PageIntegrityConfig): boolean {
  if (!enabled || !notifications?.enabled) return false;
  return (
    notifications.autosubscribeOwners ||
    (notifications.userPreferences?.some(preference => preference.subscribed) ??
      false)
  );
}

export function formatNotifications(config: PageIntegrityConfig): string {
  return notificationsEnabled(config) ? 'Enabled' : 'Disabled';
}

/**
 * Returns null for warning types this CLI version doesn't know about. The
 * sample path comes from site traffic, so it stays out of the message.
 */
export function formatEnforcementWarning(
  warning: PageIntegrityEnforcementWarning
): string | null {
  if (warning.type !== 'strict_dynamic_detected') return null;
  return `Some pages send 'strict-dynamic' in ${warning.directive ?? 'script-src/default-src'}, so browsers ignore approved hosts there. Remove it from your Content-Security-Policy.`;
}
