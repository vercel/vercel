import { describe, expect, it } from 'vitest';
import { parsePathFlags } from '../../../../src/util/page-integrity/paths';

describe('parsePathFlags', () => {
  it('maps each flag to its match type', () => {
    expect(
      parsePathFlags({
        '--path': ['/checkout/:path*'],
        '--exact': ['/cart'],
        '--regex': ['^/(promo|sale)/.*$'],
      })
    ).toEqual({
      paths: [
        { match: 'path-to-regexp', value: '/checkout/:path*' },
        { match: 'equals', value: '/cart' },
        { match: 'regex', value: '^/(promo|sale)/.*$' },
      ],
    });
  });

  it('trims values and drops duplicates of the same match type', () => {
    expect(
      parsePathFlags({ '--path': [' /a ', '/a'], '--exact': ['/a'] })
    ).toEqual({
      paths: [
        { match: 'path-to-regexp', value: '/a' },
        { match: 'equals', value: '/a' },
      ],
    });
  });

  it('returns no paths when no flag is given', () => {
    expect(parsePathFlags({})).toEqual({ paths: [] });
  });

  it.each([
    [{ '--path': ['checkout'] }, '--path must start with /. Got "checkout".'],
    [{ '--exact': ['cart'] }, '--exact must start with /. Got "cart".'],
    [{ '--regex': ['  '] }, "--regex can't be empty."],
    [
      { '--path': [`/${'a'.repeat(500)}`] },
      '--path can be at most 500 characters.',
    ],
    [
      { '--exact': Array.from({ length: 101 }, (_, i) => `/p${i}`) },
      'Page Integrity can monitor at most 100 paths.',
    ],
  ])('rejects %j', (flags, error) => {
    expect(parsePathFlags(flags)).toEqual({ error });
  });

  it('lets a regex start without a slash', () => {
    expect(parsePathFlags({ '--regex': ['^/cart$'] })).toEqual({
      paths: [{ match: 'regex', value: '^/cart$' }],
    });
  });
});
