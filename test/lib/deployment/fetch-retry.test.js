const fetchRetry = require('./fetch-retry.js');

const { parseRetryAfterMs } = fetchRetry;

function makeResponse(status, headers = {}) {
  const map = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    status,
    headers: {
      get: key => map.get(String(key).toLowerCase()) ?? null,
    },
    clone() {
      return this;
    },
    async text() {
      return '';
    },
  };
}

describe('parseRetryAfterMs', () => {
  it('parses integer and decimal seconds', () => {
    expect(parseRetryAfterMs('5')).toBe(5000);
    expect(parseRetryAfterMs('1.5')).toBe(1500);
    expect(parseRetryAfterMs('0')).toBe(0);
  });

  it('caps overly large Retry-After delays at 60 seconds', () => {
    expect(parseRetryAfterMs('300')).toBe(60_000);
  });

  it('parses HTTP-date values relative to now', () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    const future = new Date(now + 12_000).toUTCString();
    expect(parseRetryAfterMs(future, now)).toBe(12_000);
  });

  it('returns null for missing or invalid values', () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('')).toBeNull();
    expect(parseRetryAfterMs('not-a-date')).toBeNull();
  });
});

describe('fetchRetry 429 handling', () => {
  it('does not retry 429 responses unless retryOn429 is enabled', async () => {
    let calls = 0;
    const res = await fetchRetry('https://example.vercel.app/api', {
      _fetchImpl: async () => {
        calls += 1;
        return makeResponse(429, { 'retry-after': '1' });
      },
      _sleepImpl: async () => {},
    });

    expect(calls).toBe(1);
    expect(res.status).toBe(429);
  });

  it('retries 429 responses with Retry-After backoff when retryOn429 is true', async () => {
    let calls = 0;
    const sleeps = [];
    const res = await fetchRetry('https://api.vercel.com/v13/deployments', {
      retryOn429: true,
      max429Retries: 3,
      _fetchImpl: async () => {
        calls += 1;
        if (calls < 3) {
          return makeResponse(429, { 'retry-after': '2' });
        }
        return makeResponse(200);
      },
      _sleepImpl: async ms => {
        sleeps.push(ms);
      },
    });

    expect(calls).toBe(3);
    expect(res.status).toBe(200);
    expect(sleeps).toHaveLength(2);
    expect(sleeps.every(ms => ms >= 2000 && ms < 3000)).toBe(true);
  });

  it('returns the 429 response once max429Retries is exhausted', async () => {
    let calls = 0;
    const res = await fetchRetry('https://api.vercel.com/v13/deployments', {
      retryOn429: true,
      max429Retries: 2,
      _fetchImpl: async () => {
        calls += 1;
        return makeResponse(429);
      },
      _sleepImpl: async () => {},
    });

    expect(calls).toBe(3);
    expect(res.status).toBe(429);
  });
});
