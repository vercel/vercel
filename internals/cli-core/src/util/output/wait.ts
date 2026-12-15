import chalk from 'chalk';
import onExit from 'signal-exit';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';
import eraseLines from './erase-lines';

export interface StopSpinner {
  (): void;
  text: string;
}

export interface WaitOptions {
  text: string;
  stream?: NodeJS.WriteStream;
}

// Same frames and timing as the `dots` and `line` spinners from `cli-spinners`.
export const SPINNER =
  process.platform === 'win32'
    ? { frames: ['-', '\\', '|', '/'], interval: 130 }
    : {
        frames: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
        interval: 80,
      };

// Synchronized output (DEC private mode 2026) makes the terminal apply a whole
// redraw at once instead of showing intermediate states such as the erased
// line. Terminals that do not support it ignore these sequences.
// https://ghostty.org/docs/help/synchronized-output
const BEGIN_SYNC = '\u001B[?2026h';
const END_SYNC = '\u001B[?2026l';
const HIDE_CURSOR = '\u001B[?25l';
const SHOW_CURSOR = '\u001B[?25h';
const SAVE_CURSOR = '\u001B7';
const RESTORE_CURSOR = '\u001B8';

function sync(data: string): string {
  return BEGIN_SYNC + data + END_SYNC;
}

/**
 * Number of terminal rows `line` occupies once printed, including wrapping.
 */
export function countRows(line: string, columns: number): number {
  return stripAnsi(line)
    .split('\n')
    .reduce(
      (rows, part) =>
        rows + Math.max(1, Math.ceil(stringWidth(part) / columns)),
      0
    );
}

/**
 * Renders a gray spinner and message.
 *
 * Every redraw is a single synchronized write. When only the glyph changes,
 * only the glyph is repainted. The message is erased and rewritten only when
 * it or the terminal width changes, using the row count of what is currently
 * on screen so wrapped and shrinking messages are cleared fully.
 */
export class Spinner {
  private stream: NodeJS.WriteStream;
  private text: string;
  private frameIndex = 0;
  private interval: ReturnType<typeof setInterval> | null = null;
  private removeExitHandler: (() => void) | null = null;
  // What is currently on screen.
  private renderedText: string | null = null;
  private renderedColumns = 0;
  private renderedRows = 0;

  constructor(text: string, stream: NodeJS.WriteStream) {
    this.text = text;
    this.stream = stream;
  }

  setText(text: string) {
    this.text = text;
  }

  start() {
    // Restore the cursor if the process exits while the spinner is visible.
    this.removeExitHandler = onExit(() => {
      this.stream.write(SHOW_CURSOR);
    });
    this.stream.write(HIDE_CURSOR);
    this.render();
    this.interval = setInterval(() => this.render(), SPINNER.interval);
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.removeExitHandler?.();
    this.removeExitHandler = null;
    this.stream.write(sync(this.erase()) + SHOW_CURSOR);
  }

  render() {
    const glyph = chalk.gray(SPINNER.frames[this.frameIndex]);
    this.frameIndex = (this.frameIndex + 1) % SPINNER.frames.length;

    const columns = this.stream.columns || 80;
    if (this.text === this.renderedText && columns === this.renderedColumns) {
      // Only the glyph changed: repaint it at the start of the first row and
      // put the cursor back at the end of the message.
      const up = this.renderedRows - 1;
      this.stream.write(
        sync(
          SAVE_CURSOR +
            (up > 0 ? `\u001B[${up}A` : '') +
            '\r' +
            glyph +
            RESTORE_CURSOR
        )
      );
      return;
    }

    const line = `${glyph} ${chalk.gray(this.text)}`;
    this.stream.write(sync(this.erase() + line));
    this.renderedText = this.text;
    this.renderedColumns = columns;
    this.renderedRows = countRows(line, columns);
  }

  private erase(): string {
    const rows = this.renderedRows;
    this.renderedText = null;
    this.renderedRows = 0;
    return rows > 0 ? eraseLines(rows) : '';
  }
}

export default function wait(
  opts: WaitOptions,
  delay: number = 300
): StopSpinner {
  let text = opts.text;
  const stream = opts.stream ?? process.stderr;
  let spinner: Spinner | null = null;

  if (typeof text !== 'string') {
    throw new Error(`"text" is required for spinner`);
  }

  const timeout = setTimeout(() => {
    if (!stream.isTTY || process.env.CI) {
      stream.write(`- ${text}\n`);
      return;
    }
    spinner = new Spinner(text, stream);
    spinner.start();
  }, delay);

  const stop = () => {
    clearTimeout(timeout);
    if (spinner) {
      spinner.stop();
      spinner = null;
    }
  };

  stop.text = text;

  // Allow `text` property to update the text while the spinner is in action
  Object.defineProperty(stop, 'text', {
    get() {
      return text;
    },

    set(v: string) {
      text = v;
      spinner?.setText(v);
    },
  });

  return stop;
}
