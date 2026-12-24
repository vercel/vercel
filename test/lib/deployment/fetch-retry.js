const nodeFetch = require('node-fetch');
const retryBailByDefault = require('./retry-bail-by-default.js');
const { isTransientError } = require('./transient-error.js');

const ABSOLUTE_URL_PATTERN = /^https?:\/\//i;
const DEFAULT_MAX_429_RETRIES = 5;
const MAX_429_DELAY_MS = 60_000;
const BASE_429_DELAY_MS = 1_000;

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into ms.
 * Returns null if the header is missing or unparseable.
 *
 * @param {string | null | undefined} headerValue
 * @param {number} [nowMs]
 * @returns {number | null}
 */
function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.ceil(seconds * 1000), MAX_429_DELAY_MS);
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.min(Math.max(0, parsedDate - nowMs), MAX_429_DELAY_MS);
  }

  return null;
}

function get429DelayMs(res, attempt, randomFn = Math.random) {
  const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
  const baseDelay =
    retryAfterMs !== null
      ? retryAfterMs
      : Math.min(BASE_429_DELAY_MS * 2 ** attempt, 30_000);
  const jitterMs = Math.floor(randomFn() * 1000);
  return Math.min(baseDelay + jitterMs, MAX_429_DELAY_MS);
}

async function fetchRetry(url, opts, ...rest) {
  if (!ABSOLUTE_URL_PATTERN.test(url)) {
    throw new Error(`fetch url must be absolute: "${url}"`);
  }

  let retryOn429 = false;
  let max429Retries = DEFAULT_MAX_429_RETRIES;
  let fetchImpl = nodeFetch;
  let sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms));
  let forwardOpts = opts;

  if (opts && typeof opts === 'object') {
    const {
      retryOn429: optRetryOn429,
      max429Retries: optMax429Retries,
      _fetchImpl,
      _sleepImpl,
      ...cleanOpts
    } = opts;
    retryOn429 = Boolean(optRetryOn429);
    if (typeof optMax429Retries === 'number') {
      max429Retries = optMax429Retries;
    }
    if (typeof _fetchImpl === 'function') {
      fetchImpl = _fetchImpl;
    }
    if (typeof _sleepImpl === 'function') {
      sleepImpl = _sleepImpl;
    }
    forwardOpts = cleanOpts;
  }

  const fetchArgs =
    forwardOpts === undefined && rest.length === 0
      ? []
      : [forwardOpts, ...rest];

  return await retryBailByDefault(
    async canRetry => {
      try {
        const requestIds = [];
        let rateLimitAttempts = 0;

        for (let i = 60; i >= 0; i--) {
          const res = await fetchImpl(url, ...fetchArgs);

          if (res.status === 429 && retryOn429) {
            if (rateLimitAttempts >= max429Retries) {
              return res;
            }
            const delayMs = get429DelayMs(res, rateLimitAttempts);
            rateLimitAttempts += 1;
            console.log(
              `Rate limited (429) fetching ${url} (attempt ${rateLimitAttempts}/${max429Retries}), backing off ${delayMs}ms`
            );
            await sleepImpl(delayMs);
            // Do not consume the 401 SSO retry budget on 429 backoffs.
            i += 1;
            continue;
          }

          if (res.status === 401) {
            const clonedRes = res.clone();
            const body = await clonedRes.text();

            if (body.includes('https://vercel.com/sso-api')) {
              requestIds.push(res.headers.get('x-vercel-id'));
              if (i === 0) {
                console.error(
                  `Failed request ids (because of 401s): `,
                  JSON.stringify(requestIds, null, 2)
                );
                throw new Error(
                  `Failed to fetch ${url}, received 401 status for over 1 minute`
                );
              }
            } else {
              return res;
            }
            await sleepImpl(1000);
          } else {
            return res;
          }
        }
      } catch (error) {
        if (isTransientError(error)) {
          throw canRetry(error);
        }
        throw error;
      }
    },
    { factor: 2, retries: 3 }
  );
}

fetchRetry.parseRetryAfterMs = parseRetryAfterMs;

module.exports = fetchRetry;
