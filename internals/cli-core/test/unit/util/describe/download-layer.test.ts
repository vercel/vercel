import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { downloadLayer } from '../../../../src/util/describe/download-layer';

const url = 'https://example.com/layer.zip?signature=secret';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('downloadLayer', () => {
  it('downloads the layer without retrying on success', async () => {
    fetchMock.mockResolvedValue(new Response('zip'));
    expect(await downloadLayer(client, url)).toEqual(
      new TextEncoder().encode('zip')
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([408, 429, 500, 502, 503])('retries HTTP %s', async status => {
    const failure = new Response('unavailable', { status });
    fetchMock
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(new Response('zip'));
    const result = downloadLayer(client, url);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(new TextEncoder().encode('zip'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(failure.body?.locked).toBe(false);
    expect(failure.bodyUsed).toBe(true);
  });

  it.each([
    'TypeError',
    'TimeoutError',
  ])('retries %s with a fresh timeout signal', async name => {
    fetchMock
      .mockRejectedValueOnce(Object.assign(new Error(url), { name }))
      .mockResolvedValueOnce(new Response('zip'));
    const result = downloadLayer(client, url);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(new TextEncoder().encode('zip'));
    expect(fetchMock.mock.calls[0][1]?.signal).not.toBe(
      fetchMock.mock.calls[1][1]?.signal
    );
  });

  it('retries an interrupted response body', async () => {
    const response = new Response('partial');
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new Error(url));
    fetchMock
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(new Response('complete'));
    const result = downloadLayer(client, url);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(new TextEncoder().encode('complete'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([400, 403, 404])('does not retry HTTP %s', async status => {
    fetchMock.mockResolvedValue(new Response('denied', { status }));
    await expect(downloadLayer(client, url)).rejects.toMatchObject({
      reason: 'layer_download_failed',
      message: expect.stringContaining(`HTTP ${status}`),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops after three attempts without exposing transport errors', async () => {
    fetchMock.mockRejectedValue(new Error(url));
    const result = expect(downloadLayer(client, url)).rejects.toMatchObject({
      reason: 'layer_download_failed',
      message:
        'Could not download a required runtime layer.\n  Cause: network_error\n  Attempts: 3\nRetry this describe command.',
    });
    await vi.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('honors Retry-After before retrying', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'retry-after': '10' } })
      )
      .mockResolvedValueOnce(new Response('zip'));
    const result = downloadLayer(client, url);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(new TextEncoder().encode('zip'));
  });

  it('bails when Retry-After exceeds the wait budget', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 503, headers: { 'retry-after': '120' } })
    );
    await expect(downloadLayer(client, url)).rejects.toMatchObject({
      reason: 'layer_download_failed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
