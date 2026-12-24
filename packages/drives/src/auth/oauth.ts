import os from 'os';
import { z } from 'zod';
import { VERSION } from '../version.js';

const USER_AGENT = `${os.hostname()} @ vercel/drives/${VERSION} node-${
  process.version
} ${os.platform()} (${os.arch()})`;

const ISSUER = new URL('https://vercel.com');
const CLIENT_ID = 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp';

const AuthorizationServerMetadata = z.object({
  device_authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
});
type AuthorizationServerMetadata = z.infer<typeof AuthorizationServerMetadata>;
let authorizationMetadata: AuthorizationServerMetadata;

const DeviceAuthorization = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string().url(),
  verification_uri_complete: z.string().url(),
  expires_in: z.number(),
  interval: z.number(),
});

async function authorizationServerMetadata(): Promise<AuthorizationServerMetadata> {
  if (authorizationMetadata) return authorizationMetadata;

  const response = await fetch(
    new URL('.well-known/openid-configuration', ISSUER),
    {
      headers: { 'Content-Type': 'application/json', 'user-agent': USER_AGENT },
    }
  );

  authorizationMetadata = AuthorizationServerMetadata.parse(
    await response.json()
  );
  return authorizationMetadata;
}

export async function OAuth() {
  const metadata = await authorizationServerMetadata();
  return {
    async deviceAuthorizationRequest(): Promise<DeviceAuthorizationRequest> {
      const response = await fetch(metadata.device_authorization_endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'user-agent': USER_AGENT,
        },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          scope: 'openid offline_access',
        }),
      });

      const json = await response.json();
      const parsed = DeviceAuthorization.safeParse(json);

      if (!parsed.success) {
        throw new OAuthError(
          'Failed to parse device authorization response from the Vercel authorization server.',
          json
        );
      }

      return {
        device_code: parsed.data.device_code,
        user_code: parsed.data.user_code,
        verification_uri: parsed.data.verification_uri,
        verification_uri_complete: parsed.data.verification_uri_complete,
        expiresAt: Date.now() + parsed.data.expires_in * 1000,
        interval: parsed.data.interval,
      };
    },
    async deviceAccessTokenRequest(
      device_code: string
    ): Promise<[Error] | [null, Response]> {
      try {
        return [
          null,
          await fetch(metadata.token_endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'user-agent': USER_AGENT,
            },
            body: new URLSearchParams({
              client_id: CLIENT_ID,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
              device_code,
            }),
            signal: AbortSignal.timeout(10 * 1000),
          }),
        ];
      } catch (error) {
        if (error instanceof Error) return [error];
        return [
          new Error('An unknown error occurred. See the logs for details.', {
            cause: error,
          }),
        ];
      }
    },
    async processTokenResponse(
      response: Response
    ): Promise<[OAuthError] | [null, TokenSet]> {
      const json = await response.json();
      const processed = TokenSet.safeParse(json);

      if (!processed.success) {
        return [
          new OAuthError(
            'Failed to parse token response from the Vercel authorization server.',
            json
          ),
        ];
      }

      return [null, processed.data];
    },
    async refreshToken(token: string): Promise<TokenSet> {
      const response = await fetch(metadata.token_endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'user-agent': USER_AGENT,
        },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          grant_type: 'refresh_token',
          refresh_token: token,
        }),
      });

      const [tokensError, tokenSet] = await this.processTokenResponse(response);
      if (tokensError) throw tokensError;
      return tokenSet;
    },
  };
}

export type OAuth = Awaited<ReturnType<typeof OAuth>>;

const TokenSet = z.object({
  access_token: z.string(),
  token_type: z.literal('Bearer'),
  expires_in: z.number(),
  refresh_token: z.string().optional(),
  scope: z.string().optional(),
});

type TokenSet = z.infer<typeof TokenSet>;

const OAuthErrorResponse = z.object({
  error: z.enum([
    'invalid_request',
    'invalid_client',
    'invalid_grant',
    'unauthorized_client',
    'unsupported_grant_type',
    'invalid_scope',
    'server_error',
    'authorization_pending',
    'slow_down',
    'access_denied',
    'expired_token',
    'unsupported_token_type',
  ]),
  error_description: z.string().optional(),
  error_uri: z.string().optional(),
});

type OAuthErrorResponse = z.infer<typeof OAuthErrorResponse>;

function processOAuthErrorResponse(
  json: unknown
): OAuthErrorResponse | TypeError {
  try {
    return OAuthErrorResponse.parse(json);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return new TypeError(`Invalid OAuth error response: ${error.message}`);
    }
    return new TypeError('Failed to parse OAuth error response');
  }
}

class OAuthError extends Error {
  name = 'OAuthError';
  code: OAuthErrorResponse['error'];
  cause: Error;
  constructor(message: string, response: unknown) {
    super(message);
    const error = processOAuthErrorResponse(response);
    if (error instanceof TypeError) {
      this.cause = new Error(
        'Unexpected response from the Vercel authorization server.'
      );
      this.code = 'server_error';
      return;
    }
    let cause = error.error;
    if (error.error_description) cause += `: ${error.error_description}`;
    if (error.error_uri) cause += ` (${error.error_uri})`;

    this.cause = new Error(cause);
    this.code = error.error;
  }
}

export function isOAuthError(error: unknown): error is OAuthError {
  return error instanceof OAuthError;
}

export interface DeviceAuthorizationRequest {
  device_code: string;
  user_code: string;
  interval: number;
  verification_uri: string;
  verification_uri_complete: string;
  expiresAt: number;
}
