import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eraseLines from '../../../../src/util/output/erase-lines';
import wait, {
  SPINNER,
  Spinner,
  countRows,
} from '../../../../src/util/output/wait';

const BEGIN_SYNC = '\u001B[?2026h';
const END_SYNC = '\u001B[?2026l';
const HIDE_CURSOR = '\u001B[?25l';
const SHOW_CURSOR = '\u001B[?25h';
// The frames and interval differ on Windows, so derive them from the spinner.
const TICK = SPINNER.interval;
const SECOND_GLYPH = SPINNER.frames[1];

function createStream({ isTTY = true, columns = 80 } = {}) {
  const writes: string[] = [];
  const stream = {
    isTTY,
    columns,
    write(chunk: string) {
      writes.push(chunk);
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { stream, writes };
}

function isSynchronized(chunk: string) {
  return chunk.startsWith(BEGIN_SYNC) && chunk.endsWith(END_SYNC);
}

describe('countRows()', () => {
  it('counts wrapped and multi-line text', () => {
    expect(countRows('', 10)).toBe(1);
    expect(countRows('a'.repeat(10), 10)).toBe(1);
    expect(countRows('a'.repeat(11), 10)).toBe(2);
    expect(countRows(`${'a'.repeat(11)}\nb`, 10)).toBe(3);
    expect(countRows(chalk.gray('a'.repeat(10)), 10)).toBe(1);
  });
});

describe('Spinner', () => {
  let spinner: Spinner | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    chalk.level = 1;
  });

  afterEach(() => {
    spinner?.stop();
    spinner = undefined;
    vi.useRealTimers();
  });

  it('draws the message once, then repaints only the glyph', () => {
    const { stream, writes } = createStream();
    spinner = new Spinner('Installing…', stream);
    spinner.start();

    expect(writes[0]).toBe(HIDE_CURSOR);
    expect(isSynchronized(writes[1])).toBe(true);
    expect(writes[1]).toContain(chalk.gray('Installing…'));

    writes.length = 0;
    vi.advanceTimersByTime(TICK * 5);

    expect(writes).toHaveLength(5);
    for (const chunk of writes) {
      expect(isSynchronized(chunk)).toBe(true);
      expect(chunk).not.toContain('Installing…');
      expect(chunk).not.toContain('\u001B[2K');
    }
  });

  it('erases every row of a wrapped message before drawing a shorter one', () => {
    const { stream, writes } = createStream({ columns: 20 });
    spinner = new Spinner('x'.repeat(30), stream);
    spinner.start();

    writes.length = 0;
    spinner.setText('short');
    vi.advanceTimersByTime(TICK);

    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(
      `${BEGIN_SYNC}${eraseLines(2)}${chalk.gray(SECOND_GLYPH)} ${chalk.gray('short')}${END_SYNC}`
    );
  });

  it('moves up to the first row to repaint the glyph of a wrapped message', () => {
    const { stream, writes } = createStream({ columns: 20 });
    spinner = new Spinner('x'.repeat(30), stream);
    spinner.start();

    writes.length = 0;
    vi.advanceTimersByTime(TICK);

    expect(writes[0]).toBe(
      `${BEGIN_SYNC}\u001B7\u001B[1A\r${chalk.gray(SECOND_GLYPH)}\u001B8${END_SYNC}`
    );
  });

  it('redraws the message when the terminal width changes', () => {
    const { stream, writes } = createStream({ columns: 20 });
    spinner = new Spinner('Installing…', stream);
    spinner.start();

    writes.length = 0;
    (stream as { columns: number }).columns = 40;
    vi.advanceTimersByTime(TICK);

    expect(writes[0]).toContain(eraseLines(1));
    expect(writes[0]).toContain('Installing…');
  });

  it('erases the message and shows the cursor when stopped', () => {
    const { stream, writes } = createStream();
    const s = new Spinner('Installing…', stream);
    s.start();

    writes.length = 0;
    s.stop();
    vi.advanceTimersByTime(1000);

    expect(writes).toEqual([
      `${BEGIN_SYNC}${eraseLines(1)}${END_SYNC}${SHOW_CURSOR}`,
    ]);
  });
});

describe('wait()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('CI', '');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('does not draw anything when stopped before the delay', () => {
    const { stream, writes } = createStream();
    const stop = wait({ text: 'Loading…', stream }, 300);
    vi.advanceTimersByTime(299);
    stop();
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual([]);
  });

  it('renders updated text after the delay', () => {
    const { stream, writes } = createStream();
    const stop = wait({ text: 'Loading…', stream }, 300);
    stop.text = 'Still loading…';
    vi.advanceTimersByTime(300);
    expect(writes.join('')).toContain('Still loading…');
    expect(writes.join('')).not.toContain('Loading…\u001B');
    stop();
    expect(writes[writes.length - 1]).toContain(SHOW_CURSOR);
  });

  it('prints the message once in CI', () => {
    vi.stubEnv('CI', '1');
    const { stream, writes } = createStream();
    const stop = wait({ text: 'Loading…', stream }, 0);
    vi.advanceTimersByTime(1000);
    stop();
    expect(writes).toEqual(['- Loading…\n']);
  });
});
