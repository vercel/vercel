import { describe, expect, it } from 'vitest';
import {
  validateCSVStructure,
  validateRedirectsArray,
} from '../../../../src/commands/redirects/validate-redirects';

describe('bulk redirect status fields', () => {
  it('rejects the unsupported status column before upload', () => {
    for (const header of ['status', '"status"', ' status ', 'Status']) {
      const csv = `source,destination,${header}\r\n/old,/new,301`;
      const result = validateCSVStructure(csv);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('statusCode');
    }
  });

  it('ignores status in a quoted column name with escaped quotes', () => {
    const csv =
      'source,destination,"note ""text"",status,other",statusCode\n/a,/b,tag,301';
    expect(validateCSVStructure(csv).valid).toBe(true);
  });

  it('rejects status even when statusCode is also present', () => {
    const csv = 'status,source,destination,statusCode\n302,/a,/b,301';
    expect(validateCSVStructure(csv).valid).toBe(false);
    const result = validateRedirectsArray([
      { source: '/a', destination: '/b', status: 302, statusCode: 301 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('statusCode');
  });

  it('identifies the JSON row that uses status', () => {
    const redirect = { source: '/old', destination: '/new' };
    const result = validateRedirectsArray([
      { ...redirect, statusCode: 301 },
      { ...redirect, status: 308 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Redirect 2');
    expect(result.error).toContain('statusCode');
  });

  it('accepts the documented field and redirects without a status', () => {
    const redirect = { source: '/old', destination: '/new' };
    expect(
      validateRedirectsArray([redirect, { ...redirect, statusCode: 301 }]).valid
    ).toBe(true);
    for (const header of ['statusCode', 'permanent', '"note,status,other"']) {
      const csv = `source,destination,${header}\n/old,/new,301`;
      expect(validateCSVStructure(csv).valid).toBe(true);
    }
  });
});
