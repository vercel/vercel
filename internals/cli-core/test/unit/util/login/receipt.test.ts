import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { formatSignInReceipt } from '../../../../src/util/login/receipt';

describe('first-sign-in receipt', () => {
  it.each([
    31, 40, 80, 120,
  ])('keeps commands intact at %i columns and nests only next steps', columns => {
    const text = stripAnsi(
      formatSignInReceipt({
        username: 'demo-user',
        introduction: true,
        columns,
      })
    );
    expect(text.match(/✓/g)).toHaveLength(1);
    expect(text).toContain('✓ Logged in as demo-user\n\n  Next steps:\n');
    for (const command of [
      'vercel deploy',
      'vercel ai-gateway setup',
      'vercel ai-gateway api-keys create',
      'vercel domains search <QUERY>',
    ]) {
      expect(text.split('\n')).toContain('    ' + command);
    }
    expect(text).toContain('\n  Browse all commands:\n  vercel help\n');
    expect(text).not.toMatch(
      /Token Pass|token-pass|Congratulations|Team|setup plugin|Signed in\./
    );
  });
  it('keeps unsubstituted domain templates in foreground and has identical plain copy', () => {
    const styled = formatSignInReceipt({ introduction: true });
    const plain = formatSignInReceipt({ introduction: true, color: false });
    expect(stripAnsi(styled)).toBe(plain);
    expect(styled).toContain('\n    vercel domains search <QUERY>\n');
    expect(plain).not.toContain('\x1b');
  });
  it('never puts untrusted username control text in the outcome', () => {
    const text = formatSignInReceipt({ username: 'user\x1b[2J\nsecret' });
    expect(stripAnsi(text)).toBe('\n✓ Logged in\n');
    expect(text).not.toContain('secret');
  });
  it('does not add discovery to a returning receipt', () => {
    expect(stripAnsi(formatSignInReceipt({ username: 'dev' }))).toBe(
      '\n✓ Logged in as dev\n'
    );
  });
});
