import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const gzipAsync = promisify(gzip);

/**
 * A smaller body is not compressed. This size is about what fits in the first
 * packets of a connection, so compression can't shorten the upload of less.
 */
export const MIN_GZIP_BYTES = 16 * 1024;

export interface RequestBody {
  body: string | Buffer;
  headers: Record<string, string>;
  /** The byte length of `body`. */
  bytes: number;
  /** The byte length of the JSON that `body` carries. */
  decodedBytes: number;
  gzip: boolean;
}

interface ApiResponse {
  status: number;
  headers: { get(name: string): string | null | undefined };
}

/**
 * Decides whether the creation requests of one deployment send a gzip body.
 *
 * The API sends `Accept-Encoding: gzip` on the responses of the creation
 * endpoint when it accepts a gzip body there. A request is compressed only
 * after such a response, so the first request of a deployment never is.
 */
export class GzipRequestBodies {
  private accepted = false;
  private refused = false;

  /** `allowed: false` keeps the body of this request uncompressed. */
  async encode(json: string, allowed = true): Promise<RequestBody> {
    const decodedBytes = Buffer.byteLength(json);
    const plain = {
      body: json,
      headers: {},
      bytes: decodedBytes,
      decodedBytes,
      gzip: false,
    };
    if (
      !allowed ||
      !this.accepted ||
      this.refused ||
      decodedBytes < MIN_GZIP_BYTES
    ) {
      return plain;
    }

    // A failure to compress must not fail the deployment.
    const body = await gzipAsync(json).catch(() => undefined);
    if (!body || body.byteLength >= decodedBytes) {
      return plain;
    }
    return {
      body,
      headers: {
        'Content-Encoding': 'gzip',
        'x-vercel-decoded-length': String(decodedBytes),
      },
      bytes: body.byteLength,
      decodedBytes,
      gzip: true,
    };
  }

  /**
   * Takes the response to a creation request. Returns `true` when the answer
   * to a gzip body can come from the encoding. The API created nothing then,
   * so the caller sends the request again, and no later request is
   * compressed.
   */
  settle(
    sent: RequestBody,
    response: ApiResponse,
    errorCode?: unknown
  ): boolean {
    if (sent.gzip && refusedGzip(response.status, errorCode)) {
      this.refused = true;
      return true;
    }
    this.accepted = acceptsGzip(response);
    return false;
  }
}

function refusedGzip(status: number, errorCode: unknown): boolean {
  if (status === 415) {
    return true;
  }
  // `bad_request` is the answer of an API that read the compressed bytes as
  // JSON. A 400 with no error code did not come from the API. Other codes,
  // such as `missing_files`, show that the API read the body.
  return (
    status === 400 &&
    (errorCode === undefined ||
      errorCode === 'invalid_request_encoding' ||
      errorCode === 'bad_request')
  );
}

function acceptsGzip(response: ApiResponse): boolean {
  const value = response.headers.get('accept-encoding');
  if (!value) {
    return false;
  }
  return value.split(',').some(item => {
    const [coding, ...params] = item.split(';').map(part => part.trim());
    return (
      coding.toLowerCase() === 'gzip' &&
      !params.some(param => /^q=0(\.0*)?$/i.test(param))
    );
  });
}
