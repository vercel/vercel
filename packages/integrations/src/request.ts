import { IntegrationTokenError } from './errors';
import { version } from './version';

/**
 * Base URL for the Vercel API. The resource token endpoint is exposed under
 * `/integrations/resources/:resource/token` relative to this base.
 */
export const API_BASE_URL = 'https://api.vercel.com/v1';

/**
 * Performs an authenticated POST without a body and returns the parsed JSON
 * response. Throws {@link IntegrationTokenError} on a non-2xx response.
 */
export async function postJson<T>({
  url,
  token,
}: {
  url: URL;
  token: string;
}): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': `@vercel/integrations@${version}`,
    },
  });

  if (!response.ok) {
    throw await createIntegrationTokenError(response);
  }

  return (await response.json()) as T;
}

async function createIntegrationTokenError(
  response: Response
): Promise<IntegrationTokenError> {
  const text = await response.text();
  const parsed = parseJsonObject(text);
  const apiError = isRecord(parsed?.error) ? parsed.error : null;

  if (apiError) {
    const { code, message, ...metadata } = apiError;
    return new IntegrationTokenError({
      status: response.status,
      code: typeof code === 'string' ? code : 'request_failed',
      message:
        typeof message === 'string'
          ? message
          : getFallbackErrorMessage(response),
      metadata,
    });
  }

  return new IntegrationTokenError({
    status: response.status,
    code: 'request_failed',
    message: getFallbackErrorMessage(response),
    metadata: {
      ...(isRecord(parsed) ? { body: parsed } : {}),
      ...(!parsed && text ? { body: text } : {}),
    },
  });
}

function getFallbackErrorMessage(response: Response): string {
  return `Integration token request failed with ${response.status} ${response.statusText}`;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
