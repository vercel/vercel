import { randomUUID } from 'node:crypto';

/** A name that is unique across containers: `<prefix>-<8 hex>`. */
export function uniqueName(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}
