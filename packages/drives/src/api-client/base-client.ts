import type { Options as RetryOptions } from 'async-retry';
import { APIError } from './api-error.js';
import { z, ZodType } from 'zod';
import { array } from '../utils/array.js';
import { withRetry, type RequestOptions } from './with-retry.js';
import { Agent, Dispatcher1Wrapper, fetch as undiciFetch } from 'undici';

export interface RequestParams extends RequestInit {
  headers?: Record<string, string>;
  method?: string;
  onRetry?(error: any, options: RequestOptions): void;
  isRetryable?(response: Response): boolean;
  query?: Record<string, number | string | null | undefined | string[]>;
  retry?: Partial<RetryOptions>;
  retryNetworkErrors?: boolean;
}

const DEFAULT_AGENT = new Agent();
const LEGACY_COMPATIBLE_AGENT = new Dispatcher1Wrapper(DEFAULT_AGENT);

export class BaseClient {
  protected token?: string;
  private fetch: ReturnType<typeof withRetry<RequestInit>>;
  private debug: boolean;
  private baseUrl: string;
  private agent: Agent | Dispatcher1Wrapper;

  constructor(params: {
    debug?: boolean;
    baseUrl: string;
    token?: string;
    fetch?: typeof globalThis.fetch;
  }) {
    this.fetch = withRetry(
      params.fetch ?? (undiciFetch as unknown as typeof globalThis.fetch)
    );
    this.baseUrl = params.baseUrl;
    this.debug = params.debug ?? process.env.DEBUG_FETCH === 'true';
    this.token = params.token;
    this.agent = params.fetch ? LEGACY_COMPATIBLE_AGENT : DEFAULT_AGENT;
  }

  protected async request(path: string, opts?: RequestParams) {
    const url = new URL(`${this.baseUrl}${path}`);
    if (opts?.query) {
      for (const [key, value] of Object.entries(opts.query)) {
        array(value).forEach(value => {
          url.searchParams.append(key, value.toString());
        });
      }
    }

    const start = Date.now();
    const response = await this.fetch(url.toString(), {
      ...opts,
      body: opts?.body,
      method: opts?.method || 'GET',
      headers: this.token
        ? { Authorization: `Bearer ${this.token}`, ...opts?.headers }
        : opts?.headers,
      // @ts-expect-error Node.js' and undici's Agent have different types
      dispatcher: this.agent,
      signal: opts?.signal,
    });

    if (this.debug) {
      const duration = Date.now() - start;
      console.log(`[API] ${url} (${response.status}) ${duration}ms`);
      if (response.status === 429) {
        const retry = parseInt(response.headers.get('Retry-After') ?? '', 10);
        const hours = Math.floor(retry / 60 / 60);
        const minutes = Math.floor(retry / 60) % 60;
        const seconds = retry % 60;
        console.warn(
          `[API] ${url} Rate Limited, Retry After ${hours}h ${minutes}m ${seconds}s`
        );
      }
    }

    return response;
  }
}

export interface Parsed<Data> {
  response: Response;
  text: string;
  json: Data;
}

const ErrorResponseBody = z.object({
  error: z.object({
    message: z.string(),
  }),
});

function extractServerMessage(json: unknown): string | undefined {
  const parsed = ErrorResponseBody.safeParse(json);
  return parsed.success ? parsed.data.error.message : undefined;
}

export async function parse<Data, ErrorData>(
  validator: ZodType<Data>,
  response: Response,
  responseText?: string
): Promise<Parsed<Data> | APIError<ErrorData>> {
  const text =
    responseText ??
    (await response.text().catch(err => {
      return new APIError<ErrorData>(response, {
        message: `Can't read response text: ${String(err)}`,
      });
    }));

  if (typeof text !== 'string') {
    return text;
  }

  let json: Data | ErrorData;

  try {
    json = JSON.parse(text || '{}');
  } catch (error) {
    return new APIError<ErrorData>(response, {
      message: `Can't parse JSON: ${String(error)}`,
      text,
    });
  }

  if (!response.ok) {
    const serverMessage = extractServerMessage(json);
    return new APIError<ErrorData>(response, {
      message: serverMessage
        ? `Status code ${response.status} is not ok: ${serverMessage}`
        : `Status code ${response.status} is not ok`,
      json: json as ErrorData,
      text,
    });
  }

  const validated = validator.safeParse(json);
  if (!validated.success) {
    return new APIError<ErrorData>(response, {
      message: `Response JSON is not valid: ${validated.error}`,
      json: json as ErrorData,
      text,
    });
  }

  return {
    json: validated.data,
    response,
    text,
  };
}

export async function parseOrThrow<Data, ErrorData>(
  validator: ZodType<Data>,
  response: Response,
  responseText?: string
): Promise<Parsed<Data>> {
  const result = await parse<Data, ErrorData>(
    validator,
    response,
    responseText
  );
  if (result instanceof APIError) {
    throw result;
  }

  return result;
}
