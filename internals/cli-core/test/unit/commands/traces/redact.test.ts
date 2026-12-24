import { describe, expect, it } from 'vitest';
import {
  readAttrHints,
  redactPath,
  redactSql,
  redactUrl,
  redactUrlsInText,
} from '../../../../src/commands/traces/redact';

describe('redactUrl and redactPath', () => {
  it.each([
    [
      'https://user:s3cr3t@api.example.com:8443/v1/users?token=abc&id=1#frag',
      'https://api.example.com:8443/v1/users?<redacted>',
    ],
    ['https://api.example.com/v1/users', 'https://api.example.com/v1/users'],
    ['https://example.com', 'https://example.com'],
    [
      'postgres://admin:pw@db.internal:5432/app?sslmode=require',
      'postgres://db.internal:5432/app?<redacted>',
    ],
    ['redis://:pw@cache.internal:6379/0', 'redis://cache.internal:6379/0'],
    ['data:text/plain;base64,c2VjcmV0', 'data:<redacted>'],
    [
      'https://user:pw@not a valid host/path?secret=1#hash',
      'https://not a valid host/path?<redacted>',
    ],
    ['http://user:p@ss@[bad/x?t=1', 'http://[bad/x?<redacted>'],
    ['x'.repeat(20), 'x'.repeat(20)],
  ])('redactUrl(%j) -> %j', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });

  it.each([
    ['/api/users', '/api/users'],
    ['/api/users?token=secret&page=2#top', '/api/users?<redacted>'],
    ['/api/users#frag', '/api/users'],
    ['//u:pass@h.com/x?t=1', '//h.com/x?<redacted>'],
    [
      'https://user:pw@example.com/api?key=secret',
      'https://example.com/api?<redacted>',
    ],
  ])('redactPath(%j) -> %j', (input, expected) => {
    expect(redactPath(input)).toBe(expected);
  });

  it.each([
    [
      'fetch GET https://user:pw@api.example.com/v1/invoices?teamId=secret.',
      'fetch GET https://api.example.com/v1/invoices?<redacted>.',
    ],
    [
      'fetch GET http://[::1]:3000/api?key=SECRET',
      'fetch GET http://[::1]:3000/api?<redacted>',
    ],
    ['https://h.com/x?token=abc)def', 'https://h.com/x?<redacted>'],
    [
      'GET /api/auth/callback?code=secret123',
      'GET /api/auth/callback?<redacted>',
    ],
    [
      'call(/x?token=SECRET) and err at "/y?key=SECRET2"',
      'call(/x?<redacted>) and err at "/y?<redacted>"',
    ],
    ['redirect //u:pass@h.com/x?t=1', 'redirect //h.com/x?<redacted>'],
    ["https://h.com/x?token=abc'def", 'https://h.com/x?<redacted>'],
    ['https://h.com/x?token=abc<def', 'https://h.com/x?<redacted>'],
    ['failed\n/api/x?token=SECRET', 'failed\\n/api/x?<redacted>'],
    ['failed\r\n//u:p@h.com/x?t=SECRET', 'failed\\n//h.com/x?<redacted>'],
    ['GET\t/x?token=SECRET', 'GET/x?<redacted>'],
    ['a\u200b/x?token=SECRET', 'a/x?<redacted>'],
    ['GET /items/k=v(1)[2]?token=SECRET', 'GET /items/k=v(1)[2]?<redacted>'],
    ['url=/api/k=v?token=SECRET', 'url=/api/k=v?<redacted>'],
    [
      'GET /login?token=SECRET&next=https://app.example.com/dashboard',
      'GET /login?<redacted>',
    ],
    [
      'url=/login?token=SECRET&next=https://app.example.com/dashboard',
      'url=/login?<redacted>',
    ],
    [
      'https://example.com/a,/login?token=SECRET',
      'https://example.com/a,/login?<redacted>',
    ],
    [
      'https://example.com/a=/b?token=SECRET',
      'https://example.com/a=/b?<redacted>',
    ],
    [
      "fetch GET https://user:p'ss@api.example.com/v1?token=SECRET",
      'fetch GET https://api.example.com/v1?<redacted>',
    ],
    [
      'fetch GET https://user:p)ss@api.example.com/v1?token=SECRET',
      'fetch GET https://api.example.com/v1?<redacted>',
    ],
    [
      "('https://user:p's)s@api.example.com/v1?token=SECRET')",
      "('https://api.example.com/v1?<redacted>')",
    ],
    [
      "redirect //user:p's)s@api.example.com/v1?token=SECRET",
      'redirect //api.example.com/v1?<redacted>',
    ],
    [
      '{"url":"https://example.com","email":"a@b.com"}',
      '{"url":"https://example.com","email":"a@b.com"}',
    ],
    ['GET /callback#access_token=SECRET', 'GET /callback'],
    ['call(/callback#access_token=SECRET)', 'call(/callback)'],
    ['url=/callback#id_token=SECRET', 'url=/callback'],
    ['item#1,/callback#access_token=SECRET', 'item#1,/callback'],
    ['vercel/vercel#123', 'vercel/vercel#123'],
  ])('redactUrlsInText(%j) -> %j', (input, expected) => {
    expect(redactUrlsInText(input)).toBe(expected);
  });

  it('scans long adversarial inputs in linear time', () => {
    const inputs = [
      'a'.repeat(100_000),
      `https://example.com/a${'.'.repeat(100_000)}`,
      'a://['.repeat(25_000),
      '//['.repeat(25_000),
      `https://a${'['.repeat(50_000)}`,
      `https://${"'@".repeat(25_000)}'`,
      '(/'.repeat(25_000),
      `${'a'.repeat(50_000)}#`,
    ];
    const start = performance.now();
    for (const input of inputs) {
      expect(redactUrlsInText(input)).toBe(input);
    }
    expect(redactUrl('a'.repeat(50_000))).toBe('a'.repeat(50_000));
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('redactSql', () => {
  it.each([
    [
      'SELECT "User"."id" FROM "public"."User" WHERE "email" = \'alice@example.com\' AND "pin" = 1234',
      'postgresql',
      'SELECT "User"."id" FROM "public"."User" WHERE "email" = ? AND "pin" = ?',
    ],
    [
      'SELECT * FROM u WHERE email = "alice@example.com"',
      'mysql',
      'SELECT * FROM u WHERE email = ?',
    ],
    [
      'SELECT * FROM u WHERE email = "alice@example.com"',
      'sqlite',
      'SELECT * FROM u WHERE email = ?',
    ],
    [
      'SELECT * FROM u WHERE email = "alice@example.com"',
      undefined,
      'SELECT * FROM u WHERE email = ?',
    ],
    [
      "INSERT INTO t VALUES ('C:\\', 'hunter2')",
      'postgresql',
      'INSERT INTO t VALUES (?, ?)',
    ],
    [
      "SELECT * FROM users WHERE bio = 'it''s a secret' AND note = E'a\\'b'",
      'postgresql',
      'SELECT * FROM users WHERE bio = ? AND note = ?',
    ],
    [
      "SELECT * FROM users WHERE note = 'a\\'b'",
      'mysql',
      'SELECT * FROM users WHERE note = ?',
    ],
    [
      "SELECT * FROM users WHERE token = 'truncated-secret-without-closing-quote",
      undefined,
      'SELECT * FROM users WHERE token = ?',
    ],
    [
      'SELECT $tag$top secret$tag$, $$another secret$$, $unclosed$still secret',
      'postgresql',
      'SELECT ?, ?, ?',
    ],
    [
      'SELECT t1.col2, a.1 FROM users_2 WHERE id = $1 AND flags = 0xDEADBEEF AND score > .5 AND ratio < 3.14e2',
      'postgresql',
      'SELECT t1.col2, a.1 FROM users_2 WHERE id = $1 AND flags = ? AND score > ? AND ratio < ?',
    ],
    [
      'SELECT * FROM users -- user=secret\nWHERE id = 42 /* trace=abc */',
      undefined,
      'SELECT * FROM users WHERE id = ?',
    ],
    [
      'SELECT * FROM users /* unclosed comment with secret',
      undefined,
      'SELECT * FROM users',
    ],
    ['SELECT 1 # secret comment\nFROM dual', 'mysql', 'SELECT ? FROM dual'],
    [
      'SELECT * FROM users WHERE name = "unclosed secret',
      'postgresql',
      'SELECT * FROM users WHERE name = ?',
    ],
    ['SET session:abc supersecret EX 3600', 'redis', 'SET <redacted>'],
    ['PING', 'redis', 'PING'],
    [
      '{"find":"users","filter":{"email":"alice@example.com"},"limit":10}',
      'mongodb',
      '{"find":?,"filter":{"email":?},"limit":?}',
    ],
    [
      '{"find":"users","filter":{"email":"alice@secret',
      'mongodb',
      '{"find":?,"filter":{"email":?',
    ],
    [
      '{"query":{"term":{"token":"secret-token"}}}',
      undefined,
      '{"query":{"term":{"token":?}}}',
    ],
    ['find users {"email":"alice@example.com"}', 'mongodb', 'find <redacted>'],
  ])('redactSql(%j, %j) -> %j', (sql, dbSystem, expected) => {
    expect(redactSql(sql, dbSystem)).toBe(expected);
  });
});

describe('readAttrHints', () => {
  it('returns redacted hints in priority order using db.system', () => {
    const hints = readAttrHints({
      'url.full': 'https://u:p@example.com/p?k=secret',
      'db.query.text': 'GET user:token:123',
      'db.system.name': 'redis',
      'http.response.status_code': 503,
      secret: 'must-not-appear',
    });
    expect(hints).toEqual([
      { key: 'url.full', value: 'https://example.com/p?<redacted>' },
      { key: 'db.query.text', value: 'GET <redacted>' },
      { key: 'http.response.status_code', value: '503' },
    ]);
  });
});
