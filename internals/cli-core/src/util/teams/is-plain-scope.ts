/**
 * Whether a `--scope` value (or `scope` in `vercel.json`, which the checkout
 * controls) is shaped like a team ID or slug: letters, digits, `-` and `_`,
 * at most 48 characters, as the API accepts. Startup applies such a value as
 * the team without looking it up, and commands may show it, so anything else,
 * such as terminal escape sequences, must be looked up first.
 */
export function isPlainScope(scope: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(scope);
}
