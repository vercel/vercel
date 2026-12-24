import { readFile } from 'node:fs/promises';
import { VercelAppTokenError } from './auth-errors';

/**
 * Returns a function that reads the workload's OIDC token from a file. Give
 * the function as the `oidcToken` option of `createVercelAppTokenProvider`,
 * for example for a Kubernetes projected service account token.
 *
 * The function reads the file again on each call, so a token that rotates on
 * disk stays current. If a read of the file does not finish, later calls wait
 * for that read instead of starting a new one.
 *
 * @param {string} filePath - The path of the file that holds the OIDC token.
 * @returns {() => Promise<string>} A function that resolves to the OIDC token in the file.
 * @throws {VercelAppTokenError} From the returned function, if the file is empty. File read errors are passed on as they are.
 *
 * @example
 *
 * ```js
 * const getVercelAppToken = createVercelAppTokenProvider({
 *   clientId: 'cl_abc123',
 *   teamId: 'team_xyz789',
 *   oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
 * });
 * ```
 */
export function oidcTokenFromFile(filePath: string): () => Promise<string> {
  if (!filePath) {
    throw new TypeError('`filePath` is required.');
  }
  let pendingRead: Promise<string> | undefined;
  // A file read that never settles (for example on a hung network mount)
  // blocks a thread of the libuv threadpool, which has 4 threads by default.
  // Later calls wait for the same read, so that retries cannot block all the
  // threads and stop DNS lookups and file access in the whole process.
  return () => {
    pendingRead ??= readTokenFile(filePath).finally(() => {
      pendingRead = undefined;
    });
    return pendingRead;
  };
}

async function readTokenFile(filePath: string): Promise<string> {
  const token = (await readFile(filePath, 'utf8')).trim();
  if (!token) {
    throw new VercelAppTokenError(`The OIDC token file is empty: ${filePath}`);
  }
  return token;
}
