import { describe, expect, it } from 'vitest';
import { parseConditionFlag } from '../../../../src/util/firewall/parse-conditions';

function parse(condition: Record<string, unknown>) {
  return parseConditionFlag(JSON.stringify(condition));
}

describe('parseConditionFlag with response conditions', () => {
  it('accepts a status code as a number or a string', () => {
    expect(parse({ type: 'response_code', op: 'eq', value: 401 })).toEqual({
      type: 'response_code',
      op: 'eq',
      value: '401',
    });
    expect(parse({ type: 'response_code', op: 'eq', value: '401' })).toEqual({
      type: 'response_code',
      op: 'eq',
      value: '401',
    });
  });

  it('accepts a list of status codes', () => {
    expect(
      parse({ type: 'response_code', op: 'inc', value: [401, 403] })
    ).toEqual({ type: 'response_code', op: 'inc', value: ['401', '403'] });
    expect(
      parse({ type: 'response_code', op: 'ninc', value: '401, 403' })
    ).toEqual({ type: 'response_code', op: 'ninc', value: ['401', '403'] });
  });

  it('accepts a status code range operator', () => {
    expect(parse({ type: 'response_code', op: 'gte', value: 500 })).toEqual({
      type: 'response_code',
      op: 'gte',
      value: 500,
    });
  });

  it.each([99, 1000, '4xx', 401.5])('rejects the status code %s', value => {
    expect(parse({ type: 'response_code', op: 'eq', value })).toContain(
      'Invalid status code'
    );
  });

  it('rejects a status code outside the range in a list', () => {
    expect(
      parse({ type: 'response_code', op: 'inc', value: [401, 42] })
    ).toContain('Invalid status code "42"');
  });

  it('rejects an empty list of status codes', () => {
    expect(parse({ type: 'response_code', op: 'inc', value: [] })).toContain(
      'requires a "value" field'
    );
  });

  it('rejects an empty response header value', () => {
    expect(
      parse({ type: 'response_header', key: 'x-error', op: 'eq', value: '' })
    ).toContain('requires a non-empty "value"');
  });

  it('rejects a string operator on a status code', () => {
    expect(parse({ type: 'response_code', op: 'pre', value: '4' })).toBe(
      'Invalid operator "pre" for condition type "response_code". Valid operators: eq, neq, inc, ninc, gt, gte, lt, lte'
    );
  });

  it('rejects neg on a status code and points at the negated operators', () => {
    expect(
      parse({ type: 'response_code', op: 'eq', neg: true, value: 401 })
    ).toContain('does not support "neg"');
  });

  it('requires a key on a response header', () => {
    expect(parse({ type: 'response_header', op: 'ex' })).toContain(
      'requires a "key" field'
    );
  });

  it('accepts a response header in either negated spelling', () => {
    expect(
      parse({ type: 'response_header', key: 'x-error', op: 'nex' })
    ).toEqual({ type: 'response_header', key: 'x-error', op: 'nex' });
    expect(
      parse({ type: 'response_header', key: 'x-error', op: 'ex', neg: true })
    ).toEqual({ type: 'response_header', key: 'x-error', op: 'ex', neg: true });
  });

  it('rejects a numeric operator on a response header', () => {
    expect(
      parse({ type: 'response_header', key: 'x-error', op: 'gt', value: 1 })
    ).toContain('Invalid operator "gt" for condition type "response_header"');
  });

  it('leaves the operators of request conditions unrestricted', () => {
    expect(parse({ type: 'geo_as_number', op: 'gt', value: 100 })).toEqual({
      type: 'geo_as_number',
      op: 'gt',
      value: 100,
    });
  });
});
