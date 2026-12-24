import { describe, expect, it, vi } from 'vitest';
import {
  getEnvValueWarnings,
  getEnvKeyWarnings,
  formatWarnings,
  hasOnlyWhitespaceWarnings,
  normalizeStdinEnvValue,
  trimValue,
  getPublicPrefix,
  getFrameworkPublicPrefix,
  removePublicPrefixes,
  validateEnvValue,
} from '../../../../src/util/env/validate-env';

describe('validate-env', () => {
  it('matches only the linked framework public prefix', () => {
    expect(getFrameworkPublicPrefix('nuxtjs', 'NUXT_ENV_API_KEY')).toBe(
      'NUXT_ENV_'
    );
    expect(getFrameworkPublicPrefix('nextjs', 'NUXT_ENV_API_KEY')).toBeNull();
  });

  describe('getEnvValueWarnings', () => {
    it('returns no warnings for normal value', () => {
      expect(getEnvValueWarnings('normal-value')).toEqual([]);
    });

    it('warns when value starts with whitespace', () => {
      const warnings = getEnvValueWarnings(' value');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('starts with whitespace');
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('warns when value ends with whitespace', () => {
      const warnings = getEnvValueWarnings('value ');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('ends with whitespace');
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('warns when value contains return character (\\r)', () => {
      const warnings = getEnvValueWarnings('line1\rline2');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('contains newlines');
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('warns when value contains newline character (\\n)', () => {
      const warnings = getEnvValueWarnings('line1\nline2');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('contains newlines');
    });

    it('warns when value contains null character', () => {
      const warnings = getEnvValueWarnings('value\0more');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('contains null characters');
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('requires confirmation for empty value', () => {
      const warnings = getEnvValueWarnings('');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe('is empty');
      expect(warnings[0].requiresConfirmation).toBe(true);
    });

    it('warns when value is wrapped in double quotes', () => {
      const warnings = getEnvValueWarnings('"my-value"');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        'includes surrounding quotes (these will be stored literally)'
      );
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('warns when value is wrapped in single quotes', () => {
      const warnings = getEnvValueWarnings("'my-value'");
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        'includes surrounding quotes (these will be stored literally)'
      );
    });

    it('does not warn for 2-char quoted value (edge case)', () => {
      expect(getEnvValueWarnings('""')).toEqual([]);
      expect(getEnvValueWarnings("''")).toEqual([]);
    });

    it('does not warn for value with only opening quote', () => {
      expect(getEnvValueWarnings('"value')).toEqual([]);
      expect(getEnvValueWarnings("'value")).toEqual([]);
    });

    it('does not warn for value with only closing quote', () => {
      expect(getEnvValueWarnings('value"')).toEqual([]);
      expect(getEnvValueWarnings("value'")).toEqual([]);
    });

    it('returns multiple warnings for value with multiple issues', () => {
      // Note: ' "value" ' starts/ends with whitespace, not quotes
      const warnings = getEnvValueWarnings(' "value" ');
      expect(warnings).toHaveLength(2);
      expect(warnings.map(w => w.message)).toContain('starts with whitespace');
      expect(warnings.map(w => w.message)).toContain('ends with whitespace');
    });

    it('returns multiple warnings for quoted value with newline', () => {
      const warnings = getEnvValueWarnings('"line1\nline2"');
      expect(warnings).toHaveLength(2);
      expect(warnings.map(w => w.message)).toContain('contains newlines');
      expect(warnings.map(w => w.message)).toContain(
        'includes surrounding quotes (these will be stored literally)'
      );
    });

    // Stdin normalization tests
    describe('stdin normalization (trailing newline)', () => {
      it('does not warn for single trailing newline (echo "value")', () => {
        expect(getEnvValueWarnings('value\n')).toEqual([]);
      });

      it('warns for space before trailing newline (echo "value ")', () => {
        const warnings = getEnvValueWarnings('value \n');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe('ends with whitespace');
      });

      it('warns for multiline with trailing newline', () => {
        const warnings = getEnvValueWarnings('line1\nline2\n');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe('contains newlines');
      });

      it('does not treat single newline as empty', () => {
        const warnings = getEnvValueWarnings('\n');
        expect(warnings.map(w => w.message)).not.toContain('is empty');
      });
    });
  });

  describe('getEnvKeyWarnings', () => {
    it('returns no warnings for normal key', () => {
      expect(getEnvKeyWarnings('DATABASE_URL')).toEqual([]);
    });

    it('warns for NEXT_PUBLIC_ prefix', () => {
      const warnings = getEnvKeyWarnings('NEXT_PUBLIC_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`NEXT_PUBLIC_` exposes this value to anyone visiting your site'
      );
      expect(warnings[0].requiresConfirmation).toBe(false);
    });

    it('warns for REACT_APP_ prefix', () => {
      const warnings = getEnvKeyWarnings('REACT_APP_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`REACT_APP_` exposes this value to anyone visiting your site'
      );
    });

    it('warns for VITE_ prefix', () => {
      const warnings = getEnvKeyWarnings('VITE_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`VITE_` exposes this value to anyone visiting your site'
      );
    });

    it('warns for VUE_APP_ prefix', () => {
      const warnings = getEnvKeyWarnings('VUE_APP_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`VUE_APP_` exposes this value to anyone visiting your site'
      );
    });

    it('warns for GATSBY_ prefix', () => {
      const warnings = getEnvKeyWarnings('GATSBY_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`GATSBY_` exposes this value to anyone visiting your site'
      );
    });

    it('warns for NUXT_ENV_ prefix', () => {
      const warnings = getEnvKeyWarnings('NUXT_ENV_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`NUXT_ENV_` exposes this value to anyone visiting your site'
      );
    });

    it('warns for PUBLIC_ prefix', () => {
      const warnings = getEnvKeyWarnings('PUBLIC_API_URL');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`PUBLIC_` exposes this value to anyone visiting your site'
      );
    });

    it('is case-insensitive for prefix matching', () => {
      const warnings = getEnvKeyWarnings('next_public_api_url');
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toBe(
        '`NEXT_PUBLIC_` exposes this value to anyone visiting your site'
      );
    });

    // Sensitive pattern tests
    describe('sensitive patterns', () => {
      it('requires confirmation for public + KEY', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_API_KEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`NEXT_PUBLIC_` exposes `NEXT_PUBLIC_API_KEY` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + PASSWORD', () => {
        const warnings = getEnvKeyWarnings('REACT_APP_PASSWORD');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`REACT_APP_` exposes `REACT_APP_PASSWORD` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + SECRET', () => {
        const warnings = getEnvKeyWarnings('VITE_SECRET');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`VITE_` exposes `VITE_SECRET` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + PRIVATE', () => {
        const warnings = getEnvKeyWarnings('GATSBY_PRIVATE_KEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`GATSBY_` exposes `GATSBY_PRIVATE_KEY` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + TOKEN', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_ACCESS_TOKEN');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`NEXT_PUBLIC_` exposes `NEXT_PUBLIC_ACCESS_TOKEN` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + AUTH', () => {
        const warnings = getEnvKeyWarnings('NUXT_ENV_AUTH_TOKEN');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`NUXT_ENV_` exposes `NUXT_ENV_AUTH_TOKEN` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + JWT', () => {
        const warnings = getEnvKeyWarnings('PUBLIC_JWT_SECRET');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`PUBLIC_` exposes `PUBLIC_JWT_SECRET` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + SIGNATURE', () => {
        const warnings = getEnvKeyWarnings('VITE_SIGNATURE_KEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`VITE_` exposes `VITE_SIGNATURE_KEY` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('requires confirmation for public + ACCESS', () => {
        const warnings = getEnvKeyWarnings('REACT_APP_ACCESS_KEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toBe(
          '`REACT_APP_` exposes `REACT_APP_ACCESS_KEY` to anyone visiting your site'
        );
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      // Word boundary tests - should NOT match
      it('does not match KEYBOARD (no word boundary)', () => {
        const warnings = getEnvKeyWarnings('REACT_APP_KEYBOARD');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(false);
      });

      it('does not match MONKEY (no word boundary)', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_MONKEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(false);
      });

      it('does not match PASSWORDLESS (no word boundary)', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_PASSWORDLESS');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(false);
      });

      it('does not match ACCESSIBLE (no word boundary)', () => {
        const warnings = getEnvKeyWarnings('VITE_ACCESSIBLE');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(false);
      });

      it('matches KEY_ at start of word', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_KEY_ID');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('matches _KEY at end of word', () => {
        const warnings = getEnvKeyWarnings('NEXT_PUBLIC_API_KEY');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(true);
      });

      it('is case-insensitive for sensitive patterns', () => {
        const warnings = getEnvKeyWarnings('next_public_api_key');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].requiresConfirmation).toBe(true);
      });
    });
  });

  describe('formatWarnings', () => {
    it('returns null for empty warnings', () => {
      expect(formatWarnings([])).toBeNull();
    });

    it('formats single warning', () => {
      const warnings = [{ message: 'is empty', requiresConfirmation: true }];
      expect(formatWarnings(warnings)).toBe('Value is empty');
    });

    it('formats two warnings with "and"', () => {
      const warnings = [
        { message: 'is empty', requiresConfirmation: true },
        { message: 'is wrapped in quotes', requiresConfirmation: false },
      ];
      expect(formatWarnings(warnings)).toBe(
        'Value is empty and is wrapped in quotes'
      );
    });

    it('combines start/end whitespace warnings', () => {
      const warnings = [
        { message: 'starts with whitespace', requiresConfirmation: false },
        { message: 'ends with whitespace', requiresConfirmation: false },
      ];
      expect(formatWarnings(warnings)).toBe(
        'Value starts and ends with whitespace'
      );
    });

    it('formats three+ warnings with commas and "and"', () => {
      const warnings = [
        { message: 'is empty', requiresConfirmation: true },
        { message: 'contains newlines', requiresConfirmation: false },
        { message: 'is wrapped in quotes', requiresConfirmation: false },
      ];
      expect(formatWarnings(warnings)).toBe(
        'Value is empty, contains newlines, and is wrapped in quotes'
      );
    });

    it('combines whitespace with other warnings', () => {
      const warnings = [
        { message: 'starts with whitespace', requiresConfirmation: false },
        { message: 'ends with whitespace', requiresConfirmation: false },
        { message: 'contains newlines', requiresConfirmation: false },
      ];
      expect(formatWarnings(warnings)).toBe(
        'Value starts and ends with whitespace and contains newlines'
      );
    });
  });

  describe('hasOnlyWhitespaceWarnings', () => {
    it('returns false for empty warnings', () => {
      expect(hasOnlyWhitespaceWarnings([])).toBe(false);
    });

    it('returns true for only "starts with whitespace"', () => {
      const warnings = [
        { message: 'starts with whitespace', requiresConfirmation: false },
      ];
      expect(hasOnlyWhitespaceWarnings(warnings)).toBe(true);
    });

    it('returns true for only "ends with whitespace"', () => {
      const warnings = [
        { message: 'ends with whitespace', requiresConfirmation: false },
      ];
      expect(hasOnlyWhitespaceWarnings(warnings)).toBe(true);
    });

    it('returns true for both whitespace warnings', () => {
      const warnings = [
        { message: 'starts with whitespace', requiresConfirmation: false },
        { message: 'ends with whitespace', requiresConfirmation: false },
      ];
      expect(hasOnlyWhitespaceWarnings(warnings)).toBe(true);
    });

    it('returns false for non-whitespace warnings', () => {
      const warnings = [
        { message: 'is wrapped in quotes', requiresConfirmation: false },
      ];
      expect(hasOnlyWhitespaceWarnings(warnings)).toBe(false);
    });

    it('returns false for mixed whitespace and other warnings', () => {
      const warnings = [
        { message: 'starts with whitespace', requiresConfirmation: false },
        { message: 'contains newlines', requiresConfirmation: false },
      ];
      expect(hasOnlyWhitespaceWarnings(warnings)).toBe(false);
    });
  });

  describe('trimValue', () => {
    it('trims leading whitespace', () => {
      expect(trimValue('  value')).toBe('value');
    });

    it('trims trailing whitespace', () => {
      expect(trimValue('value  ')).toBe('value');
    });

    it('trims both leading and trailing whitespace', () => {
      expect(trimValue('  value  ')).toBe('value');
    });

    it('strips trailing newline before trimming', () => {
      expect(trimValue('value\n')).toBe('value');
    });

    it('handles trailing newline with whitespace', () => {
      expect(trimValue('  value  \n')).toBe('value');
    });

    it('preserves value with no whitespace', () => {
      expect(trimValue('value')).toBe('value');
    });

    it('trims tabs', () => {
      expect(trimValue('\tvalue\t')).toBe('value');
    });
  });

  describe('getPublicPrefix', () => {
    it('returns NEXT_PUBLIC_ for Next.js public vars', () => {
      expect(getPublicPrefix('NEXT_PUBLIC_API_KEY')).toBe('NEXT_PUBLIC_');
    });

    it('returns REACT_APP_ for Create React App vars', () => {
      expect(getPublicPrefix('REACT_APP_URL')).toBe('REACT_APP_');
    });

    it('returns VITE_ for Vite vars', () => {
      expect(getPublicPrefix('VITE_SECRET')).toBe('VITE_');
    });

    it('is case-insensitive', () => {
      expect(getPublicPrefix('next_public_key')).toBe('NEXT_PUBLIC_');
    });

    it('returns null for non-public vars', () => {
      expect(getPublicPrefix('DATABASE_URL')).toBeNull();
      expect(getPublicPrefix('API_KEY')).toBeNull();
    });
  });

  describe('removePublicPrefixes', () => {
    it('removes a public prefix', () => {
      expect(removePublicPrefixes('NEXT_PUBLIC_API_KEY', 'nextjs')).toBe(
        'API_KEY'
      );
      expect(removePublicPrefixes('VITE_SECRET', null)).toBe('SECRET');
    });

    it('removes a public prefix in a different case', () => {
      expect(removePublicPrefixes('next_public_api_key', null)).toBe('api_key');
    });

    it('removes each public prefix, also when one prefix is there two times', () => {
      expect(
        removePublicPrefixes('BROWSER_BROWSER_API_KEY', 'sveltekit', [
          'BROWSER_',
          'VITE_',
        ])
      ).toBe('API_KEY');
      expect(
        removePublicPrefixes('VITE_BROWSER_PUBLIC_API_KEY', 'sveltekit', [
          'BROWSER_',
          'VITE_',
        ])
      ).toBe('API_KEY');
    });

    it('removes the prefix of the linked framework only', () => {
      expect(removePublicPrefixes('NUXT_ENV_API_KEY', 'nuxtjs')).toBe(
        'API_KEY'
      );
      expect(removePublicPrefixes('NUXT_ENV_API_KEY', 'nextjs')).toBe(
        'NUXT_ENV_API_KEY'
      );
    });

    it('matches a custom prefix with its case', () => {
      expect(
        removePublicPrefixes('browser_API_KEY', 'sveltekit', ['BROWSER_'])
      ).toBe('browser_API_KEY');
    });

    it('ignores an empty custom prefix', () => {
      expect(removePublicPrefixes('API_KEY', 'sveltekit', ['', 'VITE_'])).toBe(
        'API_KEY'
      );
    });

    it('returns an empty name when the key has only prefixes', () => {
      expect(
        removePublicPrefixes('BROWSER_VITE_', 'sveltekit', ['BROWSER_'])
      ).toBe('');
    });

    it('returns a key without a public prefix as it is', () => {
      expect(
        removePublicPrefixes('DATABASE_URL', 'sveltekit', ['BROWSER_'])
      ).toBe('DATABASE_URL');
    });
  });

  describe('validateEnvValue', () => {
    const createMockOpts = (overrides = {}) => ({
      envName: 'TEST_VAR',
      initialValue: 'test-value',
      skipConfirm: false,
      promptForValue: vi.fn(),
      selectAction: vi.fn(),
      showWarning: vi.fn(),
      showLog: vi.fn(),
      ...overrides,
    });

    it('returns initial value unchanged when no warnings', async () => {
      const opts = createMockOpts({ initialValue: 'valid-value' });
      const result = await validateEnvValue(opts);

      expect(result.finalValue).toBe('valid-value');
      expect(result.alreadyConfirmed).toBe(false);
      expect(opts.showWarning).not.toHaveBeenCalled();
      expect(opts.selectAction).not.toHaveBeenCalled();
    });

    it('skips confirmation when skipConfirm is true', async () => {
      const opts = createMockOpts({
        initialValue: ' value-with-whitespace ',
        skipConfirm: true,
      });
      const result = await validateEnvValue(opts);

      expect(result.finalValue).toBe(' value-with-whitespace ');
      expect(opts.showWarning).toHaveBeenCalled();
      expect(opts.selectAction).not.toHaveBeenCalled();
    });

    it('accepts value when user selects "Leave as is"', async () => {
      const opts = createMockOpts({
        initialValue: ' whitespace ',
        selectAction: vi.fn().mockResolvedValue('c'),
      });
      const result = await validateEnvValue(opts);

      expect(result.finalValue).toBe(' whitespace ');
      expect(opts.selectAction).toHaveBeenCalledTimes(1);
    });

    it('sets alreadyConfirmed when accepting value with requiresConfirmation warning', async () => {
      const opts = createMockOpts({
        initialValue: '',
        selectAction: vi.fn().mockResolvedValue('c'),
      });
      const result = await validateEnvValue(opts);

      expect(result.finalValue).toBe('');
      expect(result.alreadyConfirmed).toBe(true);
    });

    it('does not set alreadyConfirmed for non-confirmation warnings', async () => {
      const opts = createMockOpts({
        initialValue: ' whitespace ',
        selectAction: vi.fn().mockResolvedValue('c'),
      });
      const result = await validateEnvValue(opts);

      expect(result.alreadyConfirmed).toBe(false);
    });

    it('prompts for new value when user selects "Re-enter"', async () => {
      const opts = createMockOpts({
        initialValue: ' bad ',
        selectAction: vi.fn().mockResolvedValueOnce('r').mockResolvedValue('c'),
        promptForValue: vi.fn().mockResolvedValue('good'),
      });
      const result = await validateEnvValue(opts);

      expect(opts.promptForValue).toHaveBeenCalledTimes(1);
      expect(result.finalValue).toBe('good');
    });

    it('trims value when user selects "Trim whitespace"', async () => {
      const opts = createMockOpts({
        initialValue: '  value  ',
        selectAction: vi.fn().mockResolvedValue('t'),
      });
      const result = await validateEnvValue(opts);

      expect(result.finalValue).toBe('value');
      expect(opts.showLog).toHaveBeenCalledWith('Trimmed whitespace');
    });

    it('offers trim option only for whitespace warnings', async () => {
      const opts = createMockOpts({
        initialValue: ' whitespace ',
        selectAction: vi.fn().mockResolvedValue('c'),
      });
      await validateEnvValue(opts);

      const choices = opts.selectAction.mock.calls[0][0];
      expect(choices).toHaveLength(3);
      expect(choices[2]).toEqual({ name: 'Trim whitespace', value: 't' });
    });

    it('does not offer trim for non-whitespace warnings', async () => {
      const opts = createMockOpts({
        initialValue: '"quoted"',
        selectAction: vi.fn().mockResolvedValue('c'),
      });
      await validateEnvValue(opts);

      const choices = opts.selectAction.mock.calls[0][0];
      expect(choices).toHaveLength(2);
      expect(choices.map((c: { value: string }) => c.value)).not.toContain('t');
    });

    it('re-validates after trimming (may produce new warnings)', async () => {
      const opts = createMockOpts({
        initialValue: '   ',
        selectAction: vi.fn().mockResolvedValueOnce('t').mockResolvedValue('c'),
      });
      const result = await validateEnvValue(opts);

      // After trim, value is empty which requires confirmation
      expect(result.finalValue).toBe('');
      expect(opts.selectAction).toHaveBeenCalledTimes(2);
    });

    it('loops until valid value entered', async () => {
      const opts = createMockOpts({
        initialValue: ' bad ',
        selectAction: vi
          .fn()
          .mockResolvedValueOnce('r')
          .mockResolvedValueOnce('r')
          .mockResolvedValue('c'),
        promptForValue: vi
          .fn()
          .mockResolvedValueOnce(' still-bad ')
          .mockResolvedValue('good'),
      });
      const result = await validateEnvValue(opts);

      expect(opts.promptForValue).toHaveBeenCalledTimes(2);
      expect(result.finalValue).toBe('good');
    });
  });

  describe('normalizeStdinEnvValue', () => {
    it('strips a trailing newline from a single-line stdin value', () => {
      expect(normalizeStdinEnvValue('my-api-key\n')).toEqual({
        value: 'my-api-key',
        strippedTrailingNewline: true,
      });
    });

    it('preserves multiline stdin values', () => {
      expect(normalizeStdinEnvValue('line1\nline2\n')).toEqual({
        value: 'line1\nline2\n',
        strippedTrailingNewline: false,
      });
    });
  });
});
