import { describe, expect, it } from 'vitest';
import {
  parseBudgetFilterOptions,
  parseBudgetScopeOptions,
  scopeOptionArgs,
} from '../../../../src/util/budget/target';

describe('parseBudgetScopeOptions', () => {
  it('returns null without a scope option', () => {
    expect(parseBudgetScopeOptions({})).toEqual({ value: null });
  });

  it.each([
    [{ '--organization': 'acme' }, { scope: 'organization', value: 'acme' }],
    [{ '--project': 'web' }, { scope: 'project', value: 'web' }],
    [
      { '--product': ' Function Duration ' },
      { scope: 'product', value: 'Function Duration' },
    ],
  ])('parses %j', (opts, value) => {
    expect(parseBudgetScopeOptions(opts)).toEqual({ value });
  });

  it.each([
    [
      { '--project': 'web', '--product': 'prod_fn' },
      "Can't use --project with --product.",
    ],
    [
      { '--product': 'prod_fn', '--organization': 'acme' },
      "Can't use --organization with --product.",
    ],
    [{ '--project': '' }, 'Provide a project name or ID with --project.'],
    [{ '--product': ' ' }, 'Provide a product name or ID with --product.'],
    [
      { '--organization': '' },
      'Provide an organization slug or ID with --organization.',
    ],
  ])('rejects %j', (opts, error) => {
    expect(parseBudgetScopeOptions(opts)).toEqual({ error });
  });
});

describe('parseBudgetFilterOptions', () => {
  it('returns every scope without options', () => {
    expect(parseBudgetFilterOptions({})).toEqual({
      value: { input: null, types: null },
    });
  });

  it('reads repeated and comma-separated types, in a fixed order, without repeats', () => {
    expect(
      parseBudgetFilterOptions({ '--type': ['product, team', 'team'] })
    ).toEqual({ value: { input: null, types: ['team', 'product'] } });
  });

  it('keeps a scope option', () => {
    expect(parseBudgetFilterOptions({ '--project': 'web' })).toEqual({
      value: { input: { scope: 'project', value: 'web' }, types: null },
    });
  });

  it.each([
    [{ '--type': ['nope'] }, 'Unknown budget type "nope".'],
    [{ '--type': ['team,'] }, 'Unknown budget type "".'],
    [
      { '--type': ['product'], '--product': 'prod_fn' },
      "Can't use --type with --product.",
    ],
    [
      { '--project': 'web', '--product': 'prod_fn' },
      "Can't use --project with --product.",
    ],
  ])('rejects %j', (opts, error) => {
    const parsed = parseBudgetFilterOptions(opts);
    expect('error' in parsed && parsed.error).toContain(error);
  });
});

describe('scopeOptionArgs', () => {
  it('repeats the option and quotes values with spaces', () => {
    expect(scopeOptionArgs(null)).toBe('');
    expect(scopeOptionArgs({ scope: 'project', value: 'web' })).toBe(
      ' --project web'
    );
    expect(
      scopeOptionArgs({ scope: 'product', value: 'Function Duration' })
    ).toBe(' --product "Function Duration"');
  });
});
