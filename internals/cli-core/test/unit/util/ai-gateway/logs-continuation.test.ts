import { describe, expect, it } from 'vitest';
import {
  decodeLogsContinuation,
  encodeLogsContinuation,
  type LogsContinuation,
} from '../../../../src/util/ai-gateway/logs-continuation';

const continuation: LogsContinuation = {
  list: 'requests',
  teamId: 'team_acme',
  query: { order: 'asc', projectId: ['prj_web'], httpStatus: ['429', '5xx'] },
  cursor: 'c1',
};
const payload = { v: 1, ...continuation };
const raw = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('AI Gateway list continuation tokens', () => {
  it('round-trips a continuation as base64url JSON, without empty parameters', () => {
    const query = { ...continuation.query, clientSessionId: '', keyId: [] };
    const token = encodeLogsContinuation({ ...continuation, query });

    expect(token).toBe(raw(payload));
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeLogsContinuation(token, 'requests')).toEqual(continuation);
  });

  it.each([
    ['an empty value', ''],
    ['an API cursor', 'c1'],
    ['text outside base64url', raw(payload).replace('e', '+')],
    ['base64url that is not JSON', Buffer.from('{').toString('base64url')],
    ['another version', raw({ ...payload, v: 2 })],
    ['the other list', raw({ ...payload, list: 'sessions' })],
    ['a team ID that is not one', raw({ ...payload, teamId: 'team acme' })],
    [
      'a parameter the query does not have',
      raw({ ...payload, query: { since: '1h' } }),
    ],
    ['no API cursor', raw({ ...payload, cursor: '' })],
  ])('decodes %s as undefined', (_name, token) => {
    expect(decodeLogsContinuation(token, 'requests')).toBeUndefined();
  });
});
