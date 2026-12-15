import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassThrough, Writable } from 'node:stream';
import readline from 'node:readline';
import type { ReadStream, WriteStream } from 'node:tty';
import { createWelcomeThemeInput } from '../../../../src/util/login/welcome-theme';

function terminal() {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  });
  const packets: string[] = [];
  const output = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        packets.push(String(chunk));
        callback();
      },
    }),
    { isTTY: true, columns: 80 }
  );
  const theme = createWelcomeThemeInput(
    input as unknown as ReadStream,
    output as unknown as WriteStream
  );
  return { input, output, packets, theme };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('TERM_PROGRAM', 'ghostty');
  vi.stubEnv('FORCE_COLOR', '');
  vi.stubEnv('TMUX', '');
  vi.stubEnv('STY', '');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('auth-owned welcome theme replies', () => {
  it('filters fragmented replies before readline, preserves UTF-8 and Ctrl+C, and restores input', async () => {
    const { input, output, theme, packets } = terminal();
    expect(theme).not.toBeNull();
    const rl = readline.createInterface({ input: theme!.input, output });
    rl.once('close', theme!.dispose);
    const interrupted = vi.fn();
    rl.on('SIGINT', interrupted);
    expect(input.isRaw).toBe(true);
    theme!.query();
    input.write('\x1b]11;rgb:00/00/00\x07\x1b]1');
    input.write('0;rgb:ffff/ffff/ffff\x1b');
    input.write('\\');
    await vi.advanceTimersByTimeAsync(1);
    expect(theme!.colors()).toEqual({
      foreground: [255, 255, 255],
      background: [0, 0, 0],
    });
    const utf8 = Buffer.from('hé');
    input.write(utf8.subarray(0, 2));
    input.write(utf8.subarray(2));
    input.write('\x03');
    await vi.advanceTimersByTimeAsync(1);
    expect(interrupted).toHaveBeenCalledOnce();
    const transcript = packets.join('');
    expect(transcript).not.toContain('rgb:');
    expect(transcript).toContain('hé');
    expect(transcript).not.toContain('\ufffd');
    rl.close();
    theme!.dispose();
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount('data')).toBe(0);
  });

  it('keeps filtering late and malformed replies after timeout without changing fallback ink', async () => {
    const { input, theme } = terminal();
    const typed: string[] = [];
    theme!.input.on('data', chunk => typed.push(chunk.toString()));
    theme!.input.setRawMode(true);
    theme!.query();
    await vi.advanceTimersByTimeAsync(260);
    input.write('\x1b]10;rgb:0000/0000/0000\x07');
    input.write('\x1b]11;invalid\x1b\\');
    input.write('ok\x1b[A');
    await vi.advanceTimersByTimeAsync(1);
    expect(theme!.colors()).toBeUndefined();
    expect(typed.join('')).toBe('ok\x1b[A');
    theme!.dispose();
  });

  it('does not trap cancellation inside an incomplete terminal reply', async () => {
    const { input, output, theme } = terminal();
    const rl = readline.createInterface({ input: theme!.input, output });
    rl.once('close', theme!.dispose);
    const interrupted = vi.fn();
    rl.on('SIGINT', interrupted);
    theme!.query();
    input.write('\x1b]10;rgb:ffff/\x03');
    await vi.advanceTimersByTimeAsync(1);
    expect(interrupted).toHaveBeenCalledOnce();
    rl.close();
  });

  it('blends tinted light-terminal endpoints without assuming black', async () => {
    const { input, theme } = terminal();
    theme!.input.setRawMode(true);
    theme!.query();
    input.write('\x1b]10;rgb:1010/2020/3030\x07\x1b]11;rgb:ffff/fafa/eeee\x07');
    await vi.advanceTimersByTimeAsync(1);
    expect(theme!.colors()).toEqual({
      foreground: [16, 32, 48],
      background: [255, 250, 238],
    });
    theme!.dispose();
  });

  it('never sends queries when redirected stdout leaves readline in canonical mode', () => {
    const { input, theme, packets } = terminal();
    const rl = readline.createInterface({
      input: theme!.input,
      output: new PassThrough(),
    });
    rl.once('close', theme!.dispose);
    expect(input.isRaw).toBe(false);
    theme!.query();
    expect(packets).toEqual([]);
    rl.close();
  });

  it('drains outstanding replies before readline closes after fast completion', async () => {
    const { input, output, theme, packets } = terminal();
    const rl = readline.createInterface({ input: theme!.input, output });
    rl.once('close', theme!.dispose);
    theme!.query();
    let closed = false;
    const close = theme!.drain().then(() => {
      rl.close();
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(closed).toBe(false);
    expect(input.isRaw).toBe(true);
    input.write('\x1b]10;rgb:ffff/ffff/ffff\x07\x1b]11;rgb:0000/0000/0000\x07');
    await vi.advanceTimersByTimeAsync(1);
    await close;
    expect(closed).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(packets.join('')).not.toContain('rgb:');
    expect(theme!.colors()).toBeUndefined();
  });

  it('bounds draining when a terminal never replies', async () => {
    const { input, theme } = terminal();
    theme!.input.setRawMode(true);
    theme!.query();
    let done = false;
    const drain = theme!.drain().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(510);
    await drain;
    expect(done).toBe(true);
    theme!.dispose();
    expect(input.isRaw).toBe(false);
  });

  it.each(['TMUX', 'STY'])('never queries through %s', key => {
    vi.stubEnv(key, 'active');
    expect(terminal().theme).toBeNull();
  });
  it('leaves unrecognized terminals and already-owned input alone', () => {
    vi.stubEnv('TERM_PROGRAM', 'unknown');
    vi.stubEnv('TERM', 'xterm-256color');
    const { input, output } = terminal();
    vi.stubEnv('TERM_PROGRAM', 'ghostty');
    input.isRaw = true;
    expect(
      createWelcomeThemeInput(
        input as unknown as ReadStream,
        output as unknown as WriteStream
      )
    ).toBeNull();
    input.isRaw = false;
    input.on('data', () => {});
    expect(
      createWelcomeThemeInput(
        input as unknown as ReadStream,
        output as unknown as WriteStream
      )
    ).toBeNull();
  });
});
