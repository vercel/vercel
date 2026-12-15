import type { AwsCredentialIdentityProvider } from '@smithy/types';
import {
  getToken,
  getTokenResponse,
  type ConnectOptions,
  type ConnectTokenParams,
} from '../token.js';

/** AWS SDK-compatible credentials, without a dependency on AWS SDK types. */
export interface ConnectAwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  /** Provided by {@link connectAwsCredentialsProvider} for SDK refreshes. */
  expiration?: Date;
}

export interface ConnectAwsCredentialsParams {
  /** IAM role ARN to assume. Defaults to the connector's configured role. */
  roleArn?: string;
}

/**
 * Get AWS credentials from a Vercel Connect AWS OIDC connector.
 *
 * Parses the JSON returned by {@link getToken} into AWS SDK credential fields.
 * Requests an app-scoped token and uses Connect's token cache.
 *
 * For long-lived AWS SDK clients, use {@link connectAwsCredentialsProvider} so
 * the SDK receives credential expiration and can refresh automatically.
 */
export async function getAwsCredentials(
  connector: string,
  params?: ConnectAwsCredentialsParams,
  options?: ConnectOptions
): Promise<ConnectAwsCredentials> {
  const token = await getToken(connector, tokenParams(params), options);
  return JSON.parse(token) as ConnectAwsCredentials;
}

/**
 * Create a lazy AWS SDK credentials provider backed by Vercel Connect.
 *
 * Accepts the same arguments as {@link getAwsCredentials}. The provider includes
 * the token response's expiration as a `Date`, allowing AWS SDK clients to
 * refresh temporary credentials. This is a conservative refresh deadline and
 * may be earlier than the AWS credentials' actual expiration.
 */
export function connectAwsCredentialsProvider(
  connector: string,
  params?: ConnectAwsCredentialsParams,
  options?: ConnectOptions
): () => Promise<ConnectAwsCredentials> {
  return (async () => {
    const { token, expiresAt } = await getTokenResponse(
      connector,
      tokenParams(params),
      options
    );
    return {
      ...(JSON.parse(token) as ConnectAwsCredentials),
      expiration: new Date(expiresAt),
    };
  }) satisfies AwsCredentialIdentityProvider;
}

function tokenParams({
  roleArn,
}: ConnectAwsCredentialsParams = {}): ConnectTokenParams {
  return {
    subject: { type: 'app' },
    ...(roleArn === undefined ? {} : { scopes: [roleArn] }),
  };
}
