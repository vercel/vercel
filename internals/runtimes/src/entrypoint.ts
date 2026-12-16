import { posix as posixPath } from 'path';
import { CONTAINER_ENTRYPOINT_CANDIDATES } from './constants';

const PYTHON_MODULE_ATTR_RE =
  /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*):([A-Za-z_][\w]*)$/;
const PYTHON_MODULE_RE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
const SOURCE_FILE_RE = /\.(?:py|[cm]?[jt]s)$/;
// A `.cjs` file can't `export const config`.
const NODE_SOURCE_FILE_RE = /\.(?:m?js|[cm]?ts)$/;

/**
 * Parse a Python `module:attr` entrypoint (e.g. `backend.jobs.scheduled:cleanup`)
 * into a file path and attribute name.
 *
 * Returns null if the string is not a valid `module:attr` reference.
 */
export function parsePyModuleAttrEntrypoint(entrypoint: string): {
  attrName: string;
  filePath: string;
  moduleName: string;
} | null {
  const match = PYTHON_MODULE_ATTR_RE.exec(entrypoint);
  if (!match) return null;
  const [, modulePart, attrName] = match;
  if (!modulePart || !attrName) return null;
  return {
    attrName,
    filePath: modulePart.replace(/\./g, '/') + '.py',
    moduleName: modulePart,
  };
}

/**
 * Parse a Python schedule entrypoint: the module whose `@schedule` handlers
 * the schedule runs, like `jobs.tasks`. A source file name such as `jobs.py`
 * or `jobs.ts` is not a module path.
 */
export function parsePythonScheduleModule(entrypoint: string): {
  moduleName: string;
  /** Project-relative files the module can be. A package wins, as in Python. */
  sourceFiles: [string, string];
} | null {
  if (!PYTHON_MODULE_RE.test(entrypoint) || SOURCE_FILE_RE.test(entrypoint)) {
    return null;
  }
  const path = entrypoint.replace(/\./g, '/');
  return {
    moduleName: entrypoint,
    sourceFiles: [`${path}/__init__.py`, `${path}.py`],
  };
}

/**
 * Whether a schedule `entrypoint` with `runtime: "node"` is a file whose
 * default export runs each firing, like `cleanup.ts`, or a pattern of them,
 * like `*.ts`.
 */
export function isNodeScheduleEntrypoint(entrypoint: string): boolean {
  return NODE_SOURCE_FILE_RE.test(entrypoint);
}

const CONTAINER_ENTRYPOINT_BASENAMES = new Set(
  CONTAINER_ENTRYPOINT_CANDIDATES.map(name => name.toLowerCase())
);

/**
 * Returns true if the path names a blessed Dockerfile or Containerfile.
 * Suffixed names like `Dockerfile.prod` are intentionally not matched.
 */
export function isDockerfileEntrypoint(entrypoint: string): boolean {
  return CONTAINER_ENTRYPOINT_BASENAMES.has(
    posixPath.basename(entrypoint).toLowerCase()
  );
}

/**
 * Strip trailing slashes from a posixPath.normalize'd path.
 * An empty result or lone "/" collapses to ".".
 */
export function stripTrailingSlash(p: string): string {
  const stripped = p.replace(/\/+$/, '');
  return stripped === '' ? '.' : stripped;
}
