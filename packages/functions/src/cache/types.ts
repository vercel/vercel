/**
 * Interface representing the runtime cache.
 */
export interface RuntimeCache {
  /**
   * Deletes a value from the cache.
   *
   * @param {string} key - The key of the value to delete.
   * @returns {Promise<void>} A promise that resolves when the value is deleted.
   */
  delete: (key: string) => Promise<void>;

  /**
   * Retrieves a value from the cache.
   *
   * @param {string} key - The key of the value to retrieve.
   * @returns {Promise<unknown | null>} A promise that resolves to the value, or null if not found.
   */
  get: (key: string) => Promise<unknown | null>;

  /**
   * Sets a value in the cache.
   *
   * @param {string} key - The key of the value to set.
   * @param {unknown} value - The value to set.
   * @param {Object} [options] - Optional settings for the cache entry.
   * @param {string} [options.name] - Optional user-friendly name for the cache entry used for o11y. Defaults to the provided `key` when omitted; pass `''` to suppress sending a name.
   * @param {string[]} [options.tags] - Optional tags to associate with the cache entry.
   * @param {number} [options.ttl] - Optional time-to-live for the cache entry, in seconds.
   * @returns {Promise<void>} A promise that resolves when the value is set.
   */
  set: (
    key: string,
    value: unknown,
    options?: { name?: string; tags?: string[]; ttl?: number }
  ) => Promise<void>;

  /**
   * Expires cache entries by tag.
   *
   * @param {string | string[]} tag - The tag or tags of the cache entries to expire.
   * @returns {Promise<void>} A promise that resolves when the cache entries expiration request is received.
   */
  expireTag: (tag: string | string[]) => Promise<void>;
}

/**
 * Interface representing options for configuring the cache.
 */
export interface CacheOptions {
  /**
   * Optional custom hash function for generating keys.
   *
   * @param {string} key - The key to hash.
   * @returns {string | Promise<string>} The hashed key.
   */
  keyHashFunction?: (key: string) => string | Promise<string>;

  /**
   * Optional namespace to prefix cache keys.
   */
  namespace?: string;

  /**
   * Optional separator string for the namespace.
   */
  namespaceSeparator?: string;
  /**
   * When `true`, `set`, `delete` and `expireTag` reject with the underlying
   * error (for example a non-200 response or a timeout) instead of logging it
   * and resolving, so callers can tell that the operation failed. `get` is
   * unaffected and still returns `null` on failure. Defaults to `false`.
   */
  throwOnError?: boolean;
}
