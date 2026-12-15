import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { escapeForTerminal } from '../../../../src/util/drives/escape-terminal';

describe('escapeForTerminal', () => {
  it('keeps text, newlines, and tabs, and shows control characters', async () => {
    const bytes = Buffer.from('a\tb\n\u001b[2J‮c\r\u0000', 'utf8');
    expect(await text(Readable.from([bytes]).pipe(escapeForTerminal()))).toBe(
      'a\tb\n\\u001b[2J\\u202ec\\u000d\\u0000'
    );
  });

  it('decodes a character split across chunks', async () => {
    const bytes = Buffer.from('é', 'utf8');
    expect(
      await text(
        Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]).pipe(
          escapeForTerminal()
        )
      )
    ).toBe('é');
  });
});
