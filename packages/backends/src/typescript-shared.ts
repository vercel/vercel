import { existsSync } from 'node:fs';
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { TypescriptOptions } from './cervel/types.js';

// Diagnostic codes that `@vercel/node` ignores:
// 6059: "'rootDir' is expected to contain all source files."
// 18002: "The 'files' list in config file is empty."
// 18003: "No inputs were found in config file."
export const IGNORED_DIAGNOSTIC_CODES = new Set([6059, 18002, 18003]);

// Diagnostic codes on the synthetic check file that report an incompatible
// default export:
// 2344: "Type '{0}' does not satisfy the constraint '{1}'."
// 2345: "Argument of type '{0}' is not assignable to parameter of type '{1}'."
// 2684: "The 'this' context of type '{0}' is not assignable to method's 'this' of type '{1}'."
// 2769: "No overload matches this call."
const CONSTRAINT_NOT_SATISFIED = 2344;
const CALL_MISMATCH_CODES = new Set([2345, 2684, 2769]);

export function findDefaultExportMismatch<T extends { code: number }>(
  diagnostics: readonly T[]
): T | undefined {
  return (
    diagnostics.find(d => d.code === CONSTRAINT_NOT_SATISFIED) ??
    diagnostics.find(d => CALL_MISMATCH_CODES.has(d.code))
  );
}

export interface TypecheckResult {
  /**
   * The entrypoint whose default export isn't assignable to
   * `TypescriptOptions.defaultExport`, and TypeScript's reason why.
   */
  defaultExportError?: { entrypoint: string; message: string };
}

// `moduleSuffixes` can resolve the check's import of the entrypoint to
// another file, such as `job.native.ts`, which isn't the file that is built.
export function hasModuleSuffixes(
  moduleSuffixes: readonly string[] | undefined
): boolean {
  return moduleSuffixes?.some(suffix => suffix !== '') ?? false;
}

export function defaultScriptTargetName(
  nodeVersionMajor = 16
): 'es2021' | 'es2020' | 'es2019' {
  if (nodeVersionMajor >= 16) return 'es2021';
  if (nodeVersionMajor >= 14) return 'es2020';
  return 'es2019';
}

const JS_EXTENSIONS: Record<string, string> = {
  '.ts': '.js',
  '.mts': '.mjs',
  '.cts': '.cjs',
};

/**
 * A file in `dir`, beside the entrypoint by default, that only typechecks
 * when the entrypoint's default export is assignable to `type`. For function
 * types, it also calls the default export (unless 0-argument) with `type`'s
 * parameter types so parameter compatibility is checked contravariantly even
 * under `strict: false`. Uses a type-only import and ambient declarations so
 * it passes under `isolatedModules`, `verbatimModuleSyntax`,
 * `erasableSyntaxOnly` and `noUnusedLocals`.
 */
export function defaultExportCheck(
  entryAbsolute: string,
  { declarations, type }: NonNullable<TypescriptOptions['defaultExport']>,
  dir = dirname(entryAbsolute)
): { fileName: string; source: string } {
  const extension = extname(entryAbsolute);
  const name = basename(entryAbsolute, extension);
  const path = relative(
    dir,
    join(dirname(entryAbsolute), `${name}${JS_EXTENSIONS[extension]}`)
  )
    .split(sep)
    .join('/');
  const specifier = JSON.stringify(path.startsWith('.') ? path : `./${path}`);
  return {
    fileName: join(dir, `${name}.__vc_default_export_check${extension}`),
    source: `${declarations}
type __VcDefaultExport = typeof import(${specifier}).default;
type __VcCheck<T extends ${type}> = T;
export type DefaultExport = __VcCheck<__VcDefaultExport>;
type __VcCallable<F> = F extends (...args: infer A) => unknown
  ? A extends readonly []
    ? ${type}
    : F
  : F;
type __VcArgs = ${type} extends (...args: infer A) => unknown ? A : never;
declare const __vcHandler: [__VcArgs] extends [never]
  ? () => void
  : __VcCallable<__VcDefaultExport>;
declare const __vcArgs: [__VcArgs] extends [never] ? [] : __VcArgs;
void __vcHandler(...__vcArgs);
`,
  };
}

export const findNearestTsconfig = (startDir: string): string | undefined => {
  let dir = resolve(startDir);
  for (;;) {
    const tsconfigPath = join(dir, 'tsconfig.json');
    if (existsSync(tsconfigPath)) {
      return tsconfigPath;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
};
