import { z } from 'zod';

/**
 * CLI-owned `--next` tokens for the AI Gateway requests and sessions lists: the
 * API cursor with the query it is bound to. They are not credentials.
 */

const CONTINUATION_VERSION = 1;

const values = z.array(z.string());

const continuationSchema = z.object({
  v: z.literal(CONTINUATION_VERSION),
  list: z.enum(['requests', 'sessions']),
  teamId: z.string().regex(/^\w+$/),
  query: z
    .strictObject({
      order: z.enum(['asc', 'desc']),
      clientSessionId: z.string(),
      projectId: values,
      environment: values,
      aiModel: values,
      aiProvider: values,
      keyId: values,
      httpStatus: values,
      codingAgent: values,
      authMethod: values,
      credentialOwnerId: values,
    })
    .partial(),
  cursor: z.string().min(1),
});

export type LogsContinuation = Omit<z.infer<typeof continuationSchema>, 'v'>;

/** Leaves out the parameters of `query` without a value, as the request does. */
export function encodeLogsContinuation({
  list,
  teamId,
  query,
  cursor,
}: LogsContinuation): string {
  const sent = Object.entries(query).filter(([, value]) => value?.length);
  const payload = {
    v: CONTINUATION_VERSION,
    list,
    teamId,
    query: Object.fromEntries(sent),
    cursor,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** The continuation of `list` in `token`, or `undefined` for any other value. */
export function decodeLogsContinuation(
  token: string,
  list: LogsContinuation['list']
): LogsContinuation | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  const parsed = continuationSchema.safeParse(raw);
  if (!parsed.success || parsed.data.list !== list) {
    return undefined;
  }
  const { v: _version, ...continuation } = parsed.data;
  return continuation;
}
