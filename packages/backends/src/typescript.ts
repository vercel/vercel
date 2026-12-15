import { createRequire } from 'node:module';
import { dirname, extname, resolve } from 'node:path';
import { Colors as c } from './cervel/utils.js';
import type {
  CompilerOptions,
  Diagnostic,
  FormatDiagnosticsHost,
} from 'typescript';
import type { TypescriptOptions } from './cervel/types.js';
import {
  defaultExportCheck,
  defaultScriptTargetName,
  findDefaultExportMismatch,
  findNearestTsconfig,
  hasModuleSuffixes,
  IGNORED_DIAGNOSTIC_CODES,
  type TypecheckResult,
} from './typescript-shared.js';

export { findNearestTsconfig, type TypecheckResult };

const require_ = createRequire(import.meta.url);

type TypeScriptModule = typeof import('typescript');

/**
 * Typecheck `args.entrypoints` (or `args.entrypoint`), and throw on their type
 * errors. Resolves to a result only when a default export fails
 * `args.defaultExport`.
 */
export const typescript = (
  args: TypescriptOptions
): Promise<TypecheckResult | null | undefined> => {
  const { span } = args;
  const tsSpan = span.child('vc.builder.backends.tsCompile');

  return tsSpan.trace(async () => {
    const extension = extname(args.entrypoint);
    const isTypeScript = ['.ts', '.mts', '.cts'].includes(extension);

    if (!isTypeScript) {
      return;
    }

    const ts = resolveTypeScriptModule(
      dirname(resolve(args.workPath, args.entrypoint))
    );
    if (!ts) {
      console.log(
        c.gray(
          `${c.bold(c.cyan('✓'))} Typecheck skipped ${c.gray(
            '(TypeScript not found)'
          )}`
        )
      );
      return null;
    }

    // typescript@7 (native compiler) exposes no legacy compiler API from its
    // root export, so there is nothing to typecheck with.
    if (!hasLegacyCompilerApi(ts)) {
      console.log(
        c.gray(
          `${c.bold(c.cyan('✓'))} Typecheck skipped ${c.gray(
            `(TypeScript ${ts.version ?? 'unknown'} has no compiler API)`
          )}`
        )
      );
      return null;
    }

    return doTypeCheck(args, ts);
  });
};

function hasLegacyCompilerApi(compiler: unknown): compiler is TypeScriptModule {
  if (typeof compiler !== 'object' || compiler === null) return false;

  const ts = compiler as Partial<TypeScriptModule>;
  return (
    ts.sys !== undefined &&
    typeof ts.readConfigFile === 'function' &&
    typeof ts.parseJsonConfigFileContent === 'function' &&
    typeof ts.createCompilerHost === 'function' &&
    typeof ts.createProgram === 'function' &&
    typeof ts.getPreEmitDiagnostics === 'function'
  );
}

async function doTypeCheck(
  args: Omit<TypescriptOptions, 'span'>,
  ts: TypeScriptModule
): Promise<TypecheckResult | undefined> {
  const entrypoints = args.entrypoints ?? [args.entrypoint];
  const entryAbsolute = resolve(args.workPath, args.entrypoint);
  const tsconfig = findNearestTsconfig(dirname(entryAbsolute));

  const formatDiagnostics = process.stdout.isTTY
    ? ts.formatDiagnosticsWithColorAndContext
    : ts.formatDiagnostics;
  const diagnosticHost: FormatDiagnosticsHost = {
    getNewLine: () => ts.sys.newLine,
    getCanonicalFileName: (fileName: string) =>
      ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase(),
    getCurrentDirectory: () => args.workPath,
  };

  const filterIgnored = (diagnostics: readonly Diagnostic[]) =>
    diagnostics.filter(d => !IGNORED_DIAGNOSTIC_CODES.has(d.code));

  const fail = (diagnostics: readonly Diagnostic[]): never => {
    const message = formatDiagnostics(diagnostics, diagnosticHost);
    console.error('\nTypeScript type check failed:\n');
    console.error(message);
    throw new Error('TypeScript type check failed');
  };

  let options: CompilerOptions;
  const rootNames = entrypoints.map(entrypoint =>
    resolve(args.workPath, entrypoint)
  );

  if (tsconfig) {
    const configRead = ts.readConfigFile(tsconfig, ts.sys.readFile);
    if (configRead.error) {
      fail([configRead.error]);
    }
    const config = configRead.config ?? {};
    const parsed = ts.parseJsonConfigFileContent(
      config,
      ts.sys,
      dirname(tsconfig),
      undefined,
      tsconfig
    );
    const parseErrors = filterIgnored(parsed.errors).filter(
      d => d.category === ts.DiagnosticCategory.Error
    );
    if (parseErrors.length > 0) {
      if (parsed.options.noEmitOnError) {
        fail(parseErrors);
      } else {
        console.error(formatDiagnostics(parseErrors, diagnosticHost));
      }
    }
    options = {
      ...parsed.options,
      noEmit: true,
      skipLibCheck: true,
      allowJs: true,
    };
    // Emit-oriented options don't apply to a noEmit typecheck.
    delete options.out;
    delete options.outFile;
    delete options.composite;
    delete options.declarationDir;
    delete options.declarationMap;
    delete options.emitDeclarationOnly;
    delete options.tsBuildInfoFile;
    delete options.incremental;
    if (options.target === undefined) {
      options.target = defaultScriptTarget(ts, args.nodeVersionMajor);
    }
    if (options.esModuleInterop === undefined) {
      options.esModuleInterop = true;
    }
    // Mirror `@vercel/node` fixConfig leniency, but only when the resolved
    // config (post-`extends`) sets neither `module` nor `moduleResolution`,
    // so explicit user resolution strategies are never overridden.
    if (
      options.module === undefined &&
      options.moduleResolution === undefined
    ) {
      options.module = ts.ModuleKind.NodeNext;
      options.moduleResolution = ts.ModuleResolutionKind.NodeNext;
      options.strict = false;
    }
    // Ambient declaration files matched by the tsconfig contribute global
    // types even when never imported; include them as extra program roots.
    for (const fileName of parsed.fileNames) {
      if (
        /\.d\.(ts|mts|cts)$/.test(fileName) &&
        !rootNames.includes(fileName)
      ) {
        rootNames.push(fileName);
      }
    }
  } else {
    options = {
      noEmit: true,
      skipLibCheck: true,
      allowJs: true,
      esModuleInterop: true,
      target: defaultScriptTarget(ts, args.nodeVersionMajor),
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: false,
    };
  }

  const compilerHost = ts.createCompilerHost(options);
  compilerHost.getCurrentDirectory = () => args.workPath;

  const checks = new Map<
    string,
    { entrypoint: string; fileName: string; source: string }
  >();
  if (args.defaultExport && !hasModuleSuffixes(options.moduleSuffixes)) {
    for (const entrypoint of entrypoints) {
      const check = defaultExportCheck(
        resolve(args.workPath, entrypoint),
        args.defaultExport
      );
      checks.set(diagnosticHost.getCanonicalFileName(check.fileName), {
        entrypoint,
        ...check,
      });
      rootNames.push(check.fileName);
    }
  }
  const getCheck = (fileName: string | undefined) =>
    fileName !== undefined
      ? checks.get(diagnosticHost.getCanonicalFileName(resolve(fileName)))
      : undefined;
  if (checks.size > 0) {
    // The checks are served from memory, so nothing is written to the project.
    const { fileExists, getSourceFile } = compilerHost;
    compilerHost.fileExists = fileName =>
      getCheck(fileName) !== undefined || fileExists(fileName);
    compilerHost.getSourceFile = (fileName, languageVersion, ...rest) => {
      const check = getCheck(fileName);
      return check
        ? ts.createSourceFile(fileName, check.source, languageVersion)
        : getSourceFile(fileName, languageVersion, ...rest);
    };
  }

  const program = ts.createProgram(rootNames, options, compilerHost);
  const diagnostics = filterIgnored(ts.getPreEmitDiagnostics(program));
  const errors = diagnostics.filter(
    d => d.category === ts.DiagnosticCategory.Error
  );
  const ownErrors = errors.filter(d => !getCheck(d.file?.fileName));
  if (ownErrors.length > 0) {
    fail(ownErrors);
  }
  for (const [checkFileName, check] of checks) {
    const mismatch = findDefaultExportMismatch(
      errors.filter(
        d =>
          d.file?.fileName !== undefined &&
          diagnosticHost.getCanonicalFileName(resolve(d.file.fileName)) ===
            checkFileName
      )
    );
    if (mismatch) {
      return {
        defaultExportError: {
          entrypoint: check.entrypoint,
          message: ts.flattenDiagnosticMessageText(mismatch.messageText, '\n'),
        },
      };
    }
  }

  console.log(c.gray(`${c.bold(c.cyan('✓'))} Typecheck complete`));
  return undefined;
}

function defaultScriptTarget(
  ts: TypeScriptModule,
  nodeVersionMajor = 16
): import('typescript').ScriptTarget {
  switch (defaultScriptTargetName(nodeVersionMajor)) {
    case 'es2021':
      return ts.ScriptTarget.ES2021;
    case 'es2020':
      return ts.ScriptTarget.ES2020;
    case 'es2019':
      return ts.ScriptTarget.ES2019;
  }
}

function resolveTypeScriptModule(
  startDir: string
): Partial<TypeScriptModule> | null {
  try {
    const id = require_.resolve('typescript', { paths: [startDir] });
    const ts = require_(id) as Partial<TypeScriptModule>;
    console.log(`Using TypeScript ${ts.version} (local user-provided)`);
    return ts;
  } catch (_e) {
    return null;
  }
}
