import { describe, expect, it } from 'vitest';
import { parseWait } from '../../../src/util/parse-wait';

describe('parseWait', () => {
  it('waits for the default without --timeout or --no-wait', () => {
    expect(parseWait({}, '5m')).toEqual({
      waitMs: 300_000,
      timeout: '5m',
      noWait: false,
    });
  });

  it('waits for --timeout, as the user wrote it', () => {
    expect(parseWait({ '--timeout': ' 90s ' }, '5m')).toEqual({
      waitMs: 90_000,
      timeout: '90s',
      noWait: false,
    });
  });

  it("doesn't wait with --no-wait", () => {
    expect(parseWait({ '--no-wait': true }, '5m')).toEqual({
      waitMs: 0,
      timeout: '0s',
      noWait: true,
    });
  });

  it('rejects --timeout with --no-wait', () => {
    expect(parseWait({ '--no-wait': true, '--timeout': '10s' }, '5m')).toEqual(
      "Can't use --timeout with --no-wait."
    );
  });

  it.each([
    '60',
    '0s',
    '-5s',
    'soon',
    '',
  ])('rejects --timeout %j, which is not a duration with a unit', timeout => {
    expect(parseWait({ '--timeout': timeout }, '5m')).toEqual(
      `Invalid --timeout "${timeout}". Use a duration with a unit, such as 30s or 2m.`
    );
  });
});
