import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { sameValue } from '../src/equal';

describe('sameValue', () => {
  it("doesn't tell a parsed TOML table from the same plain object", () => {
    const doc = parseToml('top = 1\n[a]\nb = ["x"]\n[a.c]\nd = true\n');
    // The reason it exists: smol-toml's tables have no prototype.
    expect(Object.getPrototypeOf(doc.a)).toBeNull();
    expect(sameValue(doc, { top: 1, a: { b: ['x'], c: { d: true } } })).toBe(
      true
    );
    expect(sameValue(doc, { top: 1, a: { b: ['y'], c: { d: true } } })).toBe(
      false
    );
    expect(sameValue(doc, { top: 1, a: { b: ['x'] } })).toBe(false);
  });

  it('keeps a key named __proto__ a key, and compares dates', () => {
    const doc = parseToml(
      '"__proto__" = { polluted = true }\nwhen = 1979-05-27\n'
    );
    expect(sameValue(doc, { when: doc.when })).toBe(false);
    expect(
      sameValue(
        doc,
        parseToml('"__proto__" = { polluted = true }\nwhen = 1979-05-27\n')
      )
    ).toBe(true);
    expect(
      sameValue(
        doc,
        parseToml('"__proto__" = { polluted = true }\nwhen = 1979-05-28\n')
      )
    ).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
