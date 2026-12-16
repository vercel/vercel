import { StringDecoder } from 'node:string_decoder';
import { Transform } from 'node:stream';
import { FORMAT_CHARACTERS } from '../output/remote-text';

const UNSAFE = new RegExp(
  `[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F]|${FORMAT_CHARACTERS.source}`,
  'g'
);

function escapeText(text: string) {
  return text.replace(
    UNSAFE,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * File bytes made safe to show on a terminal: control and format characters,
 * which could move the cursor or run escape sequences, are shown as `\uXXXX`.
 * Newlines and tabs stay. Bytes that aren't UTF-8 show as U+FFFD.
 */
export function escapeForTerminal() {
  const decoder = new StringDecoder('utf8');
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      callback(null, escapeText(decoder.write(chunk)));
    },
    flush(callback) {
      callback(null, escapeText(decoder.end()));
    },
  });
}
