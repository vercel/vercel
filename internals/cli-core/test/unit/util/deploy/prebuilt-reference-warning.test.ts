import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/output-manager', () => ({
  default: {
    print: vi.fn(),
  },
}));

import output from '../../../../src/output-manager';
import { reportSkippedPrebuiltReferences } from '../../../../src/util/deploy/prebuilt-reference-warning';

describe('reportSkippedPrebuiltReferences()', () => {
  const message = [
    'Source exclusions match 2 paths that this prebuilt deployment references. The CLI skipped them.',
    '',
    '  redirects/.env.local (default exclusion)',
    '  redirects/old.csv (`.vercelignore` rule)',
    '',
    'To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
  ].join('\n');

  beforeEach(() => {
    vi.mocked(output.print).mockClear();
  });

  it('prints one block: `!` on the first line, the list at 2 columns, empty blank lines', () => {
    reportSkippedPrebuiltReferences(message);

    const printed = vi
      .mocked(output.print)
      .mock.calls.map(call => stripAnsi(String(call[0])));

    expect(printed).toEqual([
      [
        '! Source exclusions match 2 paths that this prebuilt deployment references. The CLI skipped them.',
        '',
        '  redirects/.env.local (default exclusion)',
        '  redirects/old.csv (`.vercelignore` rule)',
        '',
        '  To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
        '',
      ].join('\n'),
    ]);
  });

  it('returns the entry for the `warnings` list of a JSON result', () => {
    expect(reportSkippedPrebuiltReferences(message)).toEqual({
      reason: 'prebuilt_reference_skipped',
      message,
    });
  });
});
