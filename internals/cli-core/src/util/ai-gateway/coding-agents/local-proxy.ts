/**
 * Helpers for recognizing AI Gateway Local (Desktop 2.0 proxy mode) settings so
 * `vercel ai-gateway setup` only cleans up what a Desktop 2.0 move wrote.
 */

/** `vgl_<agent>_<MAC>`, as AI Gateway Local mints them. The MAC is 32 base64url characters today; a longer one still passes. */
export const LOCAL_TOKEN = /^vgl_([a-z0-9][a-z0-9-]{0,63})_[A-Za-z0-9_-]{32,}$/;

/** True when `value` is an AI Gateway Local token minted for `agent`. */
export function isLocalToken(value: unknown, agent: string): value is string {
  if (typeof value !== 'string') return false;
  const match = LOCAL_TOKEN.exec(value);
  return match !== null && match[1] === agent;
}

/** A loopback http URL (`127.0.0.1` or `localhost`): where a Desktop 2.0 move points an agent. */
export function isLoopbackHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'http:' &&
      ['127.0.0.1', 'localhost'].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}
