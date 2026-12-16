const BLOCK = 512;

export const concat = (buffers: Buffer[]) =>
  Buffer.concat(buffers as unknown as readonly Uint8Array[]);

const pad = (data: Buffer) =>
  concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);

export function header(name: string, size: number, type = '0') {
  const block = Buffer.alloc(BLOCK);
  block.write(name.slice(0, 100), 0, 'utf8');
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

export function file(name: string, data: Buffer | string) {
  const content = typeof data === 'string' ? Buffer.from(data) : data;
  return concat([header(name, content.length), pad(content)]);
}

function paxRecords(records: Record<string, string>) {
  return concat(
    Object.entries(records).map(([key, value]) => {
      const body = ` ${key}=${value}\n`;
      let length = body.length + 1;
      while (`${length}${body}`.length !== length) length++;
      return Buffer.from(`${length}${body}`);
    })
  );
}

/** A file whose name is in a pax extended header. */
export function paxFile(name: string, data: Buffer | string) {
  const records = paxRecords({ path: name });
  return concat([
    header('PaxHeader/long', records.length, 'x'),
    pad(records),
    file(name.slice(-100), data),
  ]);
}

/** A file whose name is in a GNU long-name record. */
export function gnuLongFile(name: string, data: Buffer | string) {
  const longName = Buffer.from(`${name}\0`);
  return concat([
    header('././@LongLink', longName.length, 'L'),
    pad(longName),
    file(name.slice(0, 100), data),
  ]);
}

export function globalHeader(records: Record<string, string>) {
  const data = paxRecords(records);
  return concat([header('GlobalHead', data.length, 'g'), pad(data)]);
}

export const END = Buffer.alloc(2 * BLOCK);

export function archive(...members: Buffer[]) {
  return concat([...members, END]);
}

/** The names and types of the entries in an archive, in order. */
export function entries(tar: Buffer) {
  const found: string[] = [];
  for (let offset = 0; offset + BLOCK <= tar.length; ) {
    const block = tar.subarray(offset, offset + BLOCK);
    if (block.every(byte => byte === 0)) break;
    const end = block.indexOf(0);
    const name = block.subarray(0, Math.min(end, 100)).toString();
    const type = String.fromCharCode(block[156]);
    const size = parseInt(block.subarray(124, 135).toString(), 8);
    found.push(`${type}:${name}`);
    const data = '123456'.includes(type) ? 0 : size;
    offset += BLOCK + Math.ceil(data / BLOCK) * BLOCK;
  }
  return found;
}
