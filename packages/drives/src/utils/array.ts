export function array<T>(item?: null | T | T[]): T[] {
  return item !== undefined && item !== null
    ? Array.isArray(item)
      ? item
      : [item]
    : [];
}
