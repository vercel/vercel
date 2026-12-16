import type { Page } from '../pagination';

export function pageByName<T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  limit: number,
  next: string | undefined
): Page<T> {
  const sorted = [...items].sort((a, b) => compareNames(nameOf(a), nameOf(b)));
  const remaining =
    next === undefined
      ? sorted
      : sorted.filter(item => compareNames(nameOf(item), next) > 0);
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page,
    next: remaining.length > limit && last ? nameOf(last) : null,
  };
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
