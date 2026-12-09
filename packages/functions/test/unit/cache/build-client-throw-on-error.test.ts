import { describe, it, expect, beforeEach, afterEach, Mock, vi } from 'vitest';
import { BuildCache } from '../../../src/cache/build-client';

describe('BuildCache error handling', () => {
  const endpoint = 'http://localhost/v1/build-cache/';
  const headers = { Auth: 'test-auth' };
  const key = 'test-key';
  const value = { foo: 'bar' };
  let fetchMock: Mock;
  let onError: Mock;
  let cache: BuildCache;

  beforeEach(() => {
    fetchMock = vi.fn();
    onError = vi.fn();
    // @ts-ignore
    global.fetch = fetchMock;
    cache = new BuildCache({ endpoint, headers, onError });
  });

  afterEach(() => {
    // @ts-ignore
    delete global.fetch;
  });

  it('should resolve and call onError on non-200 responses by default', async () => {
    fetchMock.mockResolvedValue({ status: 500, statusText: 'Server Error' });
    await expect(cache.set(key, value)).resolves.toBeUndefined();
    await expect(cache.delete(key)).resolves.toBeUndefined();
    await expect(cache.expireTag('tag')).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(3);
  });

  describe('with throwOnError', () => {
    let strictCache: BuildCache;

    beforeEach(() => {
      strictCache = new BuildCache({
        endpoint,
        headers,
        onError,
        throwOnError: true,
      });
    });

    it('should reject set on non-200 response without calling onError', async () => {
      fetchMock.mockResolvedValueOnce({ status: 500, statusText: 'Boom' });
      await expect(strictCache.set(key, value)).rejects.toThrow(
        'Failed to set cache: 500 Boom'
      );
      expect(onError).not.toHaveBeenCalled();
    });

    it('should reject delete on non-200 response', async () => {
      fetchMock.mockResolvedValueOnce({ status: 500, statusText: 'Boom' });
      await expect(strictCache.delete(key)).rejects.toThrow(
        'Failed to delete cache: Boom'
      );
    });

    it('should reject expireTag on non-200 response', async () => {
      fetchMock.mockResolvedValueOnce({ status: 500, statusText: 'Boom' });
      await expect(strictCache.expireTag('tag')).rejects.toThrow(
        'Failed to revalidate tag: Boom'
      );
    });

    it('should reject with the fetch error', async () => {
      const error = new Error('network down');
      fetchMock.mockRejectedValue(error);
      await expect(strictCache.set(key, value)).rejects.toBe(error);
      await expect(strictCache.delete(key)).rejects.toBe(error);
      await expect(strictCache.expireTag('tag')).rejects.toBe(error);
    });

    it('should reject with a timeout error when the request is aborted', async () => {
      const abortError = new Error('aborted');
      abortError.name = 'AbortError';
      fetchMock.mockRejectedValueOnce(abortError);
      await expect(strictCache.expireTag('tag')).rejects.toThrow(
        'Cache request timed out after 500ms'
      );
    });

    it('should still resolve on success', async () => {
      fetchMock.mockResolvedValue({ status: 200 });
      await expect(strictCache.set(key, value)).resolves.toBeUndefined();
      await expect(strictCache.delete(key)).resolves.toBeUndefined();
      await expect(strictCache.expireTag('tag')).resolves.toBeUndefined();
    });

    it('should not throw from get', async () => {
      fetchMock.mockRejectedValueOnce(new Error('fail'));
      await expect(strictCache.get(key)).resolves.toBeNull();
      expect(onError).toHaveBeenCalled();
    });

    it('withThrowOnError should return a throwing client from a default one', async () => {
      fetchMock.mockResolvedValueOnce({ status: 500, statusText: 'Boom' });
      await expect(cache.withThrowOnError().expireTag('tag')).rejects.toThrow(
        'Failed to revalidate tag: Boom'
      );
    });
  });
});
