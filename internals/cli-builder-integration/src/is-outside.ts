import { isAbsolute, relative, sep } from 'path';

/** Whether `path` is outside `directory`. Pass real paths to follow symlinks. */
export function isOutside(directory: string, path: string): boolean {
  const relativePath = relative(directory, path);
  return (
    isAbsolute(relativePath) ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`)
  );
}
