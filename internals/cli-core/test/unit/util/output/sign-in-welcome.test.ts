import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import type { WriteStream } from 'node:tty';
import {
  createSignInWelcome,
  encodeWelcomeFrame,
} from '../../../../src/util/output/sign-in-welcome';
import { Output } from '../../../../src/util/output';
import { formatSignInReceipt } from '../../../../src/util/login/receipt';
function terminal(columns = 80, rows = 24) {
  const packets: string[] = [];
  const stream = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        packets.push(String(chunk));
        callback();
      },
    }),
    { columns, rows, isTTY: true }
  ) as unknown as WriteStream;
  return { stream, packets };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe('first sign-in progress ownership', () => {
  it.each([
    'success',
    'write error',
    'history error',
  ])('preserves a queued receipt with a late %s', async outcome => {
    const packets: string[] = [];
    let release: ((error?: Error | null) => void) | undefined;
    const stream = Object.assign(
      new Writable({
        write(chunk, _encoding, callback) {
          const text = String(chunk);
          packets.push(text);
          if (text.includes('Logged in as dev')) release = callback;
          else callback();
        },
      }),
      { columns: 80, rows: 55, isTTY: true }
    ) as unknown as WriteStream;
    const shown = vi.fn(() => {
      if (outcome === 'history error')
        throw new Error('Could not save history');
    });
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(350);
    const finishing = welcome.finish(
      formatSignInReceipt({ username: 'dev' }),
      shown
    );
    const count = packets.length;
    await vi.advanceTimersByTimeAsync(3300);
    expect(await finishing).toBe(true);
    expect(packets).toHaveLength(count);
    expect(packets.join('').match(/Logged in as dev/g)).toHaveLength(1);
    expect(shown).not.toHaveBeenCalled();
    release?.(
      outcome === 'write error'
        ? new Error('Late receipt write failure')
        : undefined
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(packets).toHaveLength(count);
    expect(shown).toHaveBeenCalledTimes(outcome === 'write error' ? 0 : 1);
    expect(stream.listenerCount('error')).toBe(0);
  });
  it('keeps the complete URL clickable during a theme-aware foreground fade', async () => {
    const { stream, packets } = terminal();
    const link =
      '\x1b]8;;https://example.test/device?code=DEMO\x07https://example.test/device?code=DEMO\x1b]8;;\x07';
    const welcome = createSignInWelcome(
      stream,
      undefined,
      () => ({ foreground: [255, 255, 255], background: [0, 0, 0] }),
      undefined,
      {
        columns: 80,
        rows: 24,
        footerRows: 3,
        instructions: '\n  Visit ' + link + '\n\n',
      }
    );
    await vi.advanceTimersByTimeAsync(3200);
    expect(packets.at(-1)).toContain(link);
    welcome.stop();
  });
  it('enters from blank rows before revealing Visit and the waiting spinner', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(
      stream,
      undefined,
      undefined,
      undefined,
      {
        columns: 80,
        rows: 24,
        footerRows: 3,
        instructions: '\n  Visit https://example.test/device\n\n',
      }
    );
    await vi.advanceTimersByTimeAsync(250);
    expect(packets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2400);
    expect(packets.join('')).not.toContain('Visit');
    expect(packets.join('')).not.toContain('Waiting for authentication');
    await vi.advanceTimersByTimeAsync(1200);
    expect(packets.join('')).toContain('Visit https://example.test/device');
    expect(packets.at(-1)).toMatch(
      /(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/-]|\x5c).*Waiting for authentication/
    );
    welcome.stop();
  });
  it.each([
    24, 55,
  ])('shows the receipt once and respects a %i-row viewport', async rows => {
    const { stream, packets } = terminal(80, rows);
    const welcome = createSignInWelcome(
      stream,
      undefined,
      undefined,
      undefined,
      {
        columns: 80,
        rows,
        footerRows: 3,
        instructions: '\n  Visit https://example.test/device\n\n',
      }
    );
    await vi.advanceTimersByTimeAsync(4000);
    const receipt = formatSignInReceipt({
      username: 'demo-user',
      introduction: true,
      color: false,
    });
    let done = false;
    const finishing = welcome.finish(receipt).then(shown => {
      done = true;
      return shown;
    });
    await vi.advanceTimersByTimeAsync(60);
    expect(packets.join('').match(/Logged in as demo-user/g)).toHaveLength(1);
    expect(packets.join('')).not.toContain('Signed in.');
    expect(done).toBe(rows === 24);
    const count = packets.length;
    await vi.advanceTimersByTimeAsync(3200);
    expect(await finishing).toBe(true);
    if (rows === 24) expect(packets).toHaveLength(count);
    expect(packets.join('').match(/Logged in as demo-user/g)).toHaveLength(1);
    const final = packets.length;
    welcome.stop();
    expect(packets).toHaveLength(final);
  });
  it('makes the still-needed URL readable when resize interrupts a hidden reveal', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(
      stream,
      undefined,
      undefined,
      undefined,
      {
        columns: 80,
        rows: 24,
        footerRows: 3,
        instructions: '\n  Visit https://example.test/device\n\n',
      }
    );
    await vi.advanceTimersByTimeAsync(400);
    const count = packets.length;
    stream.columns = 40;
    stream.emit('resize');
    expect(packets.slice(count).join('')).toContain(
      'Visit https://example.test/device'
    );
    expect(packets.slice(count).join('')).not.toMatch(/\x1b\[\d+A/);
    expect(packets.slice(count).join('')).toContain(
      'Waiting for authentication...'
    );
    welcome.stop();
  });
  it.each([
    [3250, true],
    [3600, false],
  ])('keeps one readable URL and a plain waiting state after resize at %ims', async (elapsed, needsUrl) => {
    const { stream, packets } = terminal();
    const url = 'Visit https://example.test/device';
    const welcome = createSignInWelcome(
      stream,
      undefined,
      () => ({ foreground: [255, 255, 255], background: [0, 0, 0] }),
      undefined,
      {
        columns: 80,
        rows: 24,
        footerRows: 3,
        instructions: '\n  ' + url + '\n\n',
      }
    );
    await vi.advanceTimersByTimeAsync(elapsed);
    expect(packets.join('')).toContain(url);
    const count = packets.length;
    stream.columns = 40;
    stream.emit('resize');
    const fallback = packets.slice(count).join('');
    expect(fallback.includes(url)).toBe(needsUrl);
    expect(fallback).toContain('Waiting for authentication...');
    expect(fallback).not.toMatch(/\x1b\[\d+A/);
    const final = packets.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(packets).toHaveLength(final);
    welcome.stop();
  });
  it('does not treat a queued full-ink URL as displayed when resize interrupts its write', async () => {
    const packets: string[] = [];
    const instructions = '\n  Visit https://example.test/device\n\n';
    let held = false;
    let release: (() => void) | undefined;
    const stream = Object.assign(
      new Writable({
        write(chunk, _encoding, callback) {
          const packet = String(chunk);
          packets.push(packet);
          if (!held && packet.includes(instructions)) {
            held = true;
            release = callback;
          } else callback();
        },
      }),
      { columns: 80, rows: 24, isTTY: true }
    ) as unknown as WriteStream;
    const welcome = createSignInWelcome(
      stream,
      undefined,
      () => ({ foreground: [255, 255, 255], background: [0, 0, 0] }),
      undefined,
      { columns: 80, rows: 24, footerRows: 3, instructions }
    );
    await vi.advanceTimersByTimeAsync(3600);
    expect(held).toBe(true);
    const count = packets.length;
    stream.columns = 40;
    stream.emit('resize');
    release?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(packets.slice(count).join('')).toContain(instructions);
    expect(packets.slice(count).join('')).not.toMatch(/\x1b\[\d+A/);
    welcome.stop();
  });
  it('preserves an already-printed receipt when other output preempts completion', async () => {
    const { stream, packets } = terminal(80, 55);
    const output = new Output(stream);
    const welcome = createSignInWelcome(stream);
    output.registerSpinner(welcome.stop);
    await vi.advanceTimersByTimeAsync(400);
    const finishing = welcome.finish(formatSignInReceipt({ username: 'dev' }));
    await vi.advanceTimersByTimeAsync(50);
    const count = packets.length;
    output.print('Another result\n');
    expect(await finishing).toBe(true);
    expect(packets.slice(count)).toEqual(['Another result\n']);
  });
  it('keeps the reserved banner above untouched instructions and the ordinary animated spinner', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(
      stream,
      undefined,
      undefined,
      undefined,
      { footerRows: 4, columns: 80, rows: 24 }
    );
    await vi.advanceTimersByTimeAsync(350);
    expect(packets[0].startsWith('\n\x1b[13A')).toBe(true);
    expect(packets[0]).toContain('\x1b[4B\r');
    expect(packets[0]).toMatch(
      /(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/-]|\x5c).*Waiting for authentication/
    );
    const status = packets.at(-1)!.split('\x1b[4B\r')[1];
    await vi.advanceTimersByTimeAsync(200);
    expect(packets.at(-1)!.split('\x1b[4B\r')[1]).not.toBe(status);
    welcome.stop();
    expect(packets.at(-1)).toContain('\x1b[4B\r');
    expect(packets.at(-1)).not.toContain('Visit');
  });
  it('keeps full binary coverage and multiple material shades when theme colors are known', () => {
    const dark = encodeWelcomeFrame(4, 60, {
      foreground: [255, 255, 255],
      background: [0, 0, 0],
    });
    const light = encodeWelcomeFrame(4, 60, {
      foreground: [0, 0, 0],
      background: [255, 255, 255],
    });
    const plain = (text: string) => text.replace(/\x1b\[[\d;]*[A-Za-z]/g, '');
    expect(plain(dark)).toBe(plain(light));
    expect(plain(dark).match(/[01]/g)!.length).toBeGreaterThan(200);
    expect(
      new Set([...dark.matchAll(/38;2;(\d+);/g)].map(match => match[1])).size
    ).toBeGreaterThan(8);
    expect(dark).not.toContain('\x1b[2;39m');
    expect(light).not.toContain('\x1b[2;39m');
  });
  it('avoids a fast-login flash and stops its delayed timer', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(stream);
    welcome.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(welcome.wasShown()).toBe(false);
    expect(packets).toEqual([]);
  });
  it('reserves only nine rows below auth instructions and restores their origin', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(350);
    welcome.stop();
    welcome.stop();
    expect(welcome.wasShown()).toBe(true);
    expect(packets[0].startsWith('\n'.repeat(9) + '\x1b[9A')).toBe(true);
    const rows = ['Visit https://example.test/device', 'Code: DEMO-ONLY'];
    let y = 2,
      x = 0;
    for (const token of packets
      .join('')
      .matchAll(/\x1b\[([0-9;]*)([A-Za-z])|([^\x1b])/gu)) {
      if (token[2] === 'A') y -= Number(token[1]);
      else if (token[2] === 'K') rows[y] = '';
      else if (token[3] === '\n') {
        y++;
        x = 0;
      } else if (token[3] === '\r') x = 0;
      else if (token[3]) {
        const row = rows[y] || '';
        rows[y] = row.padEnd(x, ' ').slice(0, x) + token[3] + row.slice(x + 1);
        x++;
      }
      expect(y).toBeGreaterThanOrEqual(2);
    }
    expect(rows.slice(0, 2)).toEqual([
      'Visit https://example.test/device',
      'Code: DEMO-ONLY',
    ]);
    expect(y).toBe(2);
    const count = packets.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(packets).toHaveLength(count);
    expect(stream.listenerCount('resize')).toBe(0);
  });
  it('stops before subsequent output through shared spinner ownership', async () => {
    const { stream, packets } = terminal();
    const output = new Output(stream);
    const welcome = createSignInWelcome(stream);
    output.registerSpinner(welcome.stop);
    await vi.advanceTimersByTimeAsync(350);
    output.print('Logged in.\n');
    const count = packets.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(packets).toHaveLength(count);
    expect(packets.at(-1)).toBe('Logged in.\n');
  });
  it('never sends cursor-up cleanup after resize', async () => {
    const { stream, packets } = terminal();
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(350);
    const count = packets.length;
    stream.columns = 40;
    stream.emit('resize');
    welcome.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(packets.slice(count)).toEqual(['\nWaiting for authentication...\n']);
  });
  it('waits for the output callback before scheduling more frames', async () => {
    let complete: (() => void) | undefined;
    const packets: string[] = [];
    const stream = Object.assign(
      new Writable({
        write(chunk, _encoding, callback) {
          packets.push(String(chunk));
          complete = callback;
        },
      }),
      { columns: 80, rows: 24, isTTY: true }
    ) as unknown as WriteStream;
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(10000);
    expect(packets).toHaveLength(1);
    welcome.stop();
    complete?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(welcome.wasShown()).toBe(true);
    expect(packets.length).toBeLessThanOrEqual(2);
  });
  it('owns a delayed write error after stop without crashing auth', async () => {
    let callback: ((error?: Error | null) => void) | undefined;
    const stream = Object.assign(
      new Writable({
        write(_chunk, _encoding, cb) {
          callback = cb;
        },
      }),
      { columns: 80, rows: 24, isTTY: true }
    ) as unknown as WriteStream;
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(350);
    welcome.stop();
    expect(stream.listenerCount('error')).toBe(1);
    callback?.(new Error('Delayed terminal write failure'));
    await vi.advanceTimersByTimeAsync(100);
    expect(stream.listenerCount('error')).toBe(0);
    expect(stream.listenerCount('resize')).toBe(0);
  });
  it('owns an asynchronous cleanup-write failure', async () => {
    let writes = 0;
    const stream = Object.assign(
      new Writable({
        write(_chunk, _encoding, cb) {
          writes++;
          cb(writes > 1 ? new Error('Cleanup write failure') : undefined);
        },
      }),
      { columns: 80, rows: 24, isTTY: true }
    ) as unknown as WriteStream;
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(310);
    welcome.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(stream.listenerCount('error')).toBe(0);
  });
  it('reports signed-in immediately, settles for three seconds and retains the final mark', async () => {
    const { stream, packets } = terminal();
    const output = new Output(stream);
    const welcome = createSignInWelcome(stream);
    output.registerSpinner(welcome.stop);
    await vi.advanceTimersByTimeAsync(350);
    let done = false;
    const completion = welcome.finish().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(packets.join('')).toContain('Signed in.');
    await vi.advanceTimersByTimeAsync(2300);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(800);
    await completion;
    expect(done).toBe(true);
    const before = packets.length;
    output.stopSpinner();
    expect(packets).toHaveLength(before);
    expect(packets.at(-1)).toContain('Signed in.');
    expect(packets.at(-1)).toContain('Vercel');
    await vi.advanceTimersByTimeAsync(1000);
    expect(packets).toHaveLength(before);
  });
  it('allows other output to preempt the completion without a late repaint', async () => {
    const { stream, packets } = terminal();
    const output = new Output(stream);
    const welcome = createSignInWelcome(stream);
    output.registerSpinner(welcome.stop);
    await vi.advanceTimersByTimeAsync(350);
    const completion = welcome.finish();
    await vi.advanceTimersByTimeAsync(150);
    output.print('Next command result\n');
    await completion;
    const count = packets.length;
    await vi.advanceTimersByTimeAsync(4000);
    expect(packets).toHaveLength(count);
    expect(packets.at(-1)).toBe('Next command result\n');
  });
  it('bounds the cosmetic completion when an output callback stalls', async () => {
    const stream = Object.assign(
      new Writable({ write(_chunk, _enc, _callback) {} }),
      { columns: 80, rows: 24, isTTY: true }
    ) as unknown as WriteStream;
    const welcome = createSignInWelcome(stream);
    await vi.advanceTimersByTimeAsync(350);
    let done = false;
    const completion = welcome.finish().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(3300);
    await completion;
    expect(done).toBe(true);
    expect(stream.listenerCount('resize')).toBe(0);
  });
});
