import { describe, it, expect } from 'vitest';
import {
  parseOutputFormat,
  getOutputFormat,
  validateJsonOutput,
  shouldHideSpinners,
  shouldPrintClaudeCodeHint,
  shouldPrintVersionBanner,
  wantsMachineReadableOutput,
} from '../../../src/util/output-format';
import { formatOption, jsonOption } from '../../../src/util/arg-common';

const interactive = { nonInteractive: false };
const nonInteractive = { nonInteractive: true };

describe('output-format', () => {
  describe('parseOutputFormat', () => {
    it('should return "json" for valid json format', () => {
      expect(parseOutputFormat('json')).toBe('json');
    });

    it('should be case-insensitive', () => {
      expect(parseOutputFormat('JSON')).toBe('json');
      expect(parseOutputFormat('Json')).toBe('json');
      expect(parseOutputFormat('jSoN')).toBe('json');
    });

    it('should throw error for invalid format', () => {
      expect(() => parseOutputFormat('xml')).toThrow(
        'Invalid output format: "xml". Valid formats: json'
      );
      expect(() => parseOutputFormat('csv')).toThrow(
        'Invalid output format: "csv". Valid formats: json'
      );
      expect(() => parseOutputFormat('')).toThrow(
        'Invalid output format: "". Valid formats: json'
      );
    });
  });

  describe('getOutputFormat', () => {
    it('should return "json" when --format=json is set', () => {
      expect(getOutputFormat({ '--format': 'json' })).toBe('json');
    });

    it('should return "json" when --json flag is set', () => {
      expect(getOutputFormat({ '--json': true })).toBe('json');
    });

    it('should return undefined when no format flag is set', () => {
      expect(getOutputFormat({})).toBeUndefined();
    });

    it('should prefer --format over --json when both are set', () => {
      expect(getOutputFormat({ '--format': 'json', '--json': true })).toBe(
        'json'
      );
    });

    it('should return undefined when --json is false', () => {
      expect(getOutputFormat({ '--json': false })).toBeUndefined();
    });

    it('should handle case-insensitive --format values', () => {
      expect(getOutputFormat({ '--format': 'JSON' })).toBe('json');
      expect(getOutputFormat({ '--format': 'Json' })).toBe('json');
    });

    it('should throw for invalid --format values', () => {
      expect(() => getOutputFormat({ '--format': 'xml' })).toThrow(
        'Invalid output format: "xml"'
      );
    });
  });

  describe('validateJsonOutput', () => {
    it('should return valid result with jsonOutput true when --format=json', () => {
      const result = validateJsonOutput({ '--format': 'json' });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.jsonOutput).toBe(true);
      }
    });

    it('should return valid result with jsonOutput true when --json flag is set', () => {
      const result = validateJsonOutput({ '--json': true });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.jsonOutput).toBe(true);
      }
    });

    it('should return valid result with jsonOutput false when no flags are set', () => {
      const result = validateJsonOutput({});
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.jsonOutput).toBe(false);
      }
    });

    it('should return error result for invalid format', () => {
      const result = validateJsonOutput({ '--format': 'xml' });
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.error).toContain('Invalid output format: "xml"');
      }
    });

    it('should handle case-insensitive json format', () => {
      const result = validateJsonOutput({ '--format': 'JSON' });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.jsonOutput).toBe(true);
      }
    });
  });

  describe('wantsMachineReadableOutput / shouldPrintVersionBanner', () => {
    it('treats vercel api as machine-readable (JSON stdout by default)', () => {
      expect(
        wantsMachineReadableOutput('api', ['node', 'vercel', 'api', '/v2/user'])
      ).toBe(true);
      expect(
        shouldPrintVersionBanner(
          'api',
          ['node', 'vercel', 'api', '/v2/user'],
          interactive
        )
      ).toBe(false);
    });

    it('keeps human chrome for api --help', () => {
      expect(
        wantsMachineReadableOutput('api', ['node', 'vercel', 'api', '--help'])
      ).toBe(false);
      expect(
        shouldPrintVersionBanner(
          'api',
          ['node', 'vercel', 'api', '--help'],
          interactive
        )
      ).toBe(true);
      expect(
        shouldPrintVersionBanner(
          'api',
          ['node', 'vercel', 'api', '-h'],
          interactive
        )
      ).toBe(true);
    });

    it('treats --json as machine-readable', () => {
      expect(
        wantsMachineReadableOutput('webhooks', [
          'node',
          'vercel',
          'webhooks',
          'ls',
          '--json',
        ])
      ).toBe(true);
      expect(
        shouldPrintVersionBanner(
          'webhooks',
          ['node', 'vercel', 'webhooks', 'ls', '--json'],
          interactive
        )
      ).toBe(false);
    });

    it('treats --format=json / --format json as machine-readable', () => {
      expect(
        wantsMachineReadableOutput('crons', [
          'node',
          'vercel',
          'crons',
          'ls',
          '--format=json',
        ])
      ).toBe(true);
      expect(
        wantsMachineReadableOutput('crons', [
          'node',
          'vercel',
          'crons',
          'ls',
          '--format=JSON',
        ])
      ).toBe(true);
      expect(
        wantsMachineReadableOutput('crons', [
          'node',
          'vercel',
          'crons',
          'ls',
          '--format',
          'json',
        ])
      ).toBe(true);
      expect(
        shouldPrintVersionBanner(
          'crons',
          ['node', 'vercel', 'crons', 'ls', '--format', 'JSON'],
          interactive
        )
      ).toBe(false);
    });

    it('keeps human chrome for normal commands', () => {
      expect(wantsMachineReadableOutput('deploy', ['node', 'vercel'])).toBe(
        false
      );
      expect(
        shouldPrintVersionBanner('deploy', ['node', 'vercel'], interactive)
      ).toBe(true);
      expect(
        wantsMachineReadableOutput('list', ['node', 'vercel', 'list'])
      ).toBe(false);
      expect(
        shouldPrintVersionBanner(
          'curl',
          ['node', 'vercel', 'curl', 'https://x'],
          interactive
        )
      ).toBe(true);
    });
  });

  describe('shouldPrintVersionBanner for the mode of the run', () => {
    const argv = (...args: string[]) => ['node', 'vercel', ...args];

    it('prints the banner for an interactive run', () => {
      expect(shouldPrintVersionBanner(undefined, argv(), interactive)).toBe(
        true
      );
      expect(shouldPrintVersionBanner('list', argv('list'), interactive)).toBe(
        true
      );
      expect(
        shouldPrintVersionBanner('build', argv('build'), interactive)
      ).toBe(true);
    });

    it('hides the banner for a non-interactive run', () => {
      expect(shouldPrintVersionBanner(undefined, argv(), nonInteractive)).toBe(
        false
      );
      expect(
        shouldPrintVersionBanner('list', argv('list'), nonInteractive)
      ).toBe(false);
      expect(
        shouldPrintVersionBanner('build', argv('build'), nonInteractive)
      ).toBe(false);
    });

    it('follows the mode for --help', () => {
      for (const args of [
        argv('--help'),
        argv('deploy', '-h'),
        argv('api', '--help'),
        argv('list', '--json', '--help'),
      ]) {
        expect(shouldPrintVersionBanner(args[2], args, interactive)).toBe(true);
        expect(shouldPrintVersionBanner(args[2], args, nonInteractive)).toBe(
          false
        );
      }
    });

    it('always prints the banner for vercel --version', () => {
      for (const run of [interactive, nonInteractive]) {
        expect(
          shouldPrintVersionBanner(undefined, argv('--version'), {
            ...run,
            versionOnly: true,
          })
        ).toBe(true);
      }
    });

    it('prints no banner for machine-readable output in each mode', () => {
      for (const run of [
        interactive,
        nonInteractive,
        { ...interactive, versionOnly: true },
        { ...nonInteractive, versionOnly: true },
      ]) {
        expect(
          shouldPrintVersionBanner('list', argv('list', '--json'), run)
        ).toBe(false);
        expect(
          shouldPrintVersionBanner(
            'list',
            argv('list', '--format', 'json'),
            run
          )
        ).toBe(false);
        expect(
          shouldPrintVersionBanner('api', argv('api', '/v2/user'), run)
        ).toBe(false);
        expect(
          shouldPrintVersionBanner(undefined, argv('--version', '--json'), run)
        ).toBe(false);
      }
    });
  });

  describe('shouldHideSpinners', () => {
    const argv = (...args: string[]) => ['node', 'vercel', ...args];

    it.each([
      ['an agent', argv('project', 'ls'), true, true],
      ['--json', argv('project', 'ls', '--json'), false, true],
      ['--format json', argv('ls', '--format', 'json'), false, true],
      ['a person with no --json', argv('project', 'ls'), false, false],
      ['vercel api with no --json', argv('api', 'ls'), false, false],
      [
        '--json with --help',
        argv('project', 'ls', '--json', '-h'),
        false,
        false,
      ],
    ])('for %s', (_name, args, isAgent, hidden) => {
      expect(shouldHideSpinners(args, { isAgent })).toBe(hidden);
    });
  });

  describe('shouldPrintClaudeCodeHint', () => {
    const argv = (...args: string[]) => ['node', 'vercel', ...args];
    const claudeCode = { CLAUDECODE: '1' };

    it.each([
      ['a command in Claude Code', argv('project', 'ls'), claudeCode, true],
      ['--json', argv('project', 'ls', '--json'), claudeCode, false],
      ['--format=json', argv('ls', '--format=json'), claudeCode, false],
      ['vercel api', argv('api', '/v2/user'), claudeCode, false],
      ['a run outside Claude Code', argv('project', 'ls'), {}, false],
    ])('for %s', (_name, args, env, printed) => {
      expect(shouldPrintClaudeCodeHint(args[2], args, env)).toBe(printed);
    });
  });

  describe('formatOption', () => {
    it('should have correct properties', () => {
      expect(formatOption.name).toBe('format');
      expect(formatOption.shorthand).toBe('F');
      expect(formatOption.type).toBe(String);
      expect(formatOption.argument).toBe('FORMAT');
      expect(formatOption.deprecated).toBe(true);
      expect(formatOption.description).toBe('Specify the output format (json)');
    });
  });

  describe('jsonOption', () => {
    it('should have correct properties', () => {
      expect(jsonOption.name).toBe('json');
      expect(jsonOption.shorthand).toBeNull();
      expect(jsonOption.type).toBe(Boolean);
      expect(jsonOption.deprecated).toBe(false);
      expect(jsonOption.description).toBe('Output as JSON');
    });
  });
});
