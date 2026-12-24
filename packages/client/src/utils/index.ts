import { FilesMap } from './hashes';
import { formatNetworkError } from './network-error';
import { join, sep, relative, basename, isAbsolute } from 'path';
import { existsSync, realpathSync, type Stats } from 'fs';
import { Readable } from 'stream';
import { URL } from 'url';
import ignore from 'ignore';
import { pkgVersion } from '../pkg';
import { NowBuildError } from '@vercel/build-utils';
import {
  FetchDispatcher,
  GetAuthHeaders,
  VercelClientOptions,
  VercelConfig,
} from '../types';
import { Sema } from 'async-sema';
import { pathExists, readFile, stat } from 'fs-extra';
import readdir from './readdir-recursive';
import { shouldResendDpopRequest } from './dpop';

type Ignore = ReturnType<typeof ignore>;

const semaphore = new Sema(10);

export const API_FILES = '/v2/files';

const EVENTS_ARRAY = [
  // File events
  'hashes-calculated',
  'file-count',
  'file-uploaded',
  'all-files-uploaded',
  // Deployment events
  'created',
  'building',
  'ready',
  'alias-assigned',
  'warning',
  'error',
  'notice',
  'tip',
  'canceled',
  'blocked',
  // v1 Checks events
  'checks-registered',
  'checks-completed',
  'checks-running',
  'checks-conclusion-succeeded',
  'checks-conclusion-failed',
  'checks-conclusion-skipped',
  'checks-conclusion-canceled',
  // v2 Checks events
  'checks-v2-failed',
] as const;

export type DeploymentEventType = (typeof EVENTS_ARRAY)[number];
export const EVENTS = new Set(EVENTS_ARRAY);

export function getApiDeploymentsUrl() {
  return '/v13/deployments';
}

export async function parseVercelConfig(
  filePath?: string
): Promise<VercelConfig> {
  if (!filePath) {
    return {};
  }

  try {
    const jsonString = await readFile(filePath, 'utf8');

    return JSON.parse(jsonString);
  } catch (e) {
    console.error(e);

    return {};
  }
}

const maybeRead = async function <T>(path: string, default_: T) {
  try {
    return await readFile(path, 'utf8');
  } catch (_err) {
    return default_;
  }
};

type UserIgnore = {
  ig: Ignore;
  ignoreFile: string;
  ignoreFileName: '.vercelignore' | '.nowignore';
};

/**
 * Reads the project's `.vercelignore` / `.nowignore` file (if any) and
 * returns an `Ignore` instance containing only the user-provided rules.
 * Returns `null` when no ignore file is present.
 */
async function getUserIgnore(cwd: string): Promise<UserIgnore | null> {
  const [vercelignore, nowignore] = await Promise.all([
    maybeRead(join(cwd, '.vercelignore'), ''),
    maybeRead(join(cwd, '.nowignore'), ''),
  ]);
  if (vercelignore && nowignore) {
    throw new NowBuildError({
      code: 'CONFLICTING_IGNORE_FILES',
      message:
        'Cannot use both a `.vercelignore` and `.nowignore` file. Please delete the `.nowignore` file.',
      link: 'https://vercel.link/combining-old-and-new-config',
    });
  }
  const ignoreFile = vercelignore || nowignore;
  if (!ignoreFile) {
    return null;
  }
  return {
    ig: ignore().add(clearRelative(ignoreFile)),
    ignoreFile,
    ignoreFileName: vercelignore ? '.vercelignore' : '.nowignore',
  };
}

// VCS source-upload defaults cannot be overridden by user negations
// or dependency/output exceptions when collecting prebuilt references.
const VCS_DEFAULTS = ['.hg', '.git', '.gitmodules', '.svn', 'CVS'];
const filePathMapVcsDefaults = ignore().add(VCS_DEFAULTS);

/**
 * Whether a root-relative POSIX path is a file directly inside a `.vercel/`
 * directory at any depth. The CLI keeps its local state there: anonymous
 * deployment credentials (`anonymous.json`), link files (`project.json`,
 * `repo.json`), and env files from `vercel pull` (`.env.<target>.local`).
 * Builder work directories nested under `.vercel/` (such as the Python venv in
 * `.vercel/python/.venv`) are not matched; builders reference them in
 * `filePathMap`.
 */
export function isVercelStateFile(posixRel: string): boolean {
  const parts = posixRel.split('/');
  return (
    parts.length >= 2 && parts[parts.length - 2].toLowerCase() === '.vercel'
  );
}

function isInsideDir(dir: string | undefined, path: string): boolean {
  if (!dir) return false;
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Source-upload defaults that `--prebuilt` `filePathMap` may re-add even when
 * the user also listed them in `.vercelignore`. These are dependency / framework
 * output trees the CLI already skips on a normal deploy; NFT traces files inside
 * them that hydrate still needs. Secrets (`.env*`), VCS, and `.vercel` are
 * intentionally not in this list. VCS references are rejected and Vercel CLI
 * state files (`isVercelStateFile`) are excluded independently of user ignore
 * rules; other paths still respect them. `.env*` files stay allowed on purpose: frameworks
 * such as Next.js bundle them, and anonymous and implicit builds depend on a
 * locally built `.env.local` (VULN-13931, #1438).
 */
const FILEPATHMAP_VERCELIGNORE_EXCEPTIONS = [
  'node_modules',
  '.next',
  '**/.yarn/cache',
  '.pnp*',
  '.venv',
  'venv',
  '__pycache__',
  // A root `target/` is exempt with or without a `Cargo.toml`. A nested one
  // is exempt next to a `Cargo.toml` (`isFilePathMapIgnoreException`).
  '/target',
];

const filePathMapVercelignoreExceptions = ignore().add(
  FILEPATHMAP_VERCELIGNORE_EXCEPTIONS.join('\n')
);

function isFilePathMapIgnoreException(
  posixRel: string,
  isCrateDir: (relDir: string) => boolean
): boolean {
  return (
    filePathMapVercelignoreExceptions.ignores(posixRel) ||
    getCargoTargetDirs(posixRel, isCrateDir).length > 0
  );
}

const FILEPATHMAP_IGNORE_WARNING_LIST_LIMIT = 100;

type FilePathMapIgnoreViolation = {
  path: string;
  rule?: string;
  line?: number;
};

/**
 * Replay the ignore file in order and return the rule that transitions the
 * path into its final ignored state. Checking the state after every rule keeps
 * negations and re-ignores consistent with the full `ignore` matcher.
 */
function findMatchingIgnoreRule(
  ignoreFile: string,
  posixRel: string
): Omit<FilePathMapIgnoreViolation, 'path'> {
  const matcher = ignore();
  let wasIgnored = false;
  let match: Omit<FilePathMapIgnoreViolation, 'path'> = {};

  for (const [index, rule] of ignoreFile.split(/\r?\n/).entries()) {
    matcher.add(clearRelative(rule));
    const isIgnored = matcher.ignores(posixRel);
    if (!wasIgnored && isIgnored) {
      match = { rule, line: index + 1 };
    } else if (wasIgnored && !isIgnored) {
      match = {};
    }
    wasIgnored = isIgnored;
  }

  return match;
}

function formatFilePathMapIgnoreWarning(
  entries: FilePathMapIgnoreViolation[],
  ignoreFileName: string,
  truncated = false
): string {
  const shown = entries.slice(0, FILEPATHMAP_IGNORE_WARNING_LIST_LIMIT);
  const lines = shown.map(({ path, rule, line }) =>
    rule && line
      ? `  ${path} (matched \`${ignoreFileName}:${line}\`: \`${rule}\`)`
      : `  ${path}`
  );
  if (truncated) {
    lines.push('  …and more');
  }
  const count = truncated ? `at least ${shown.length}` : String(entries.length);
  const fileWord = !truncated && entries.length === 1 ? 'file' : 'files';
  const ignoreFileLabel =
    ignoreFileName === '.nowignore'
      ? `\`${ignoreFileName}\` (deprecated)`
      : `\`${ignoreFileName}\``;
  return [
    `${ignoreFileLabel} excludes ${count} ${fileWord} the prebuilt functions need. Uploading without them may fail with ENOENT.`,
    '',
    ...lines,
    '',
    `Remove the colliding rules from \`${ignoreFileName}\`, or exclude those paths from tracing with \`outputFileTracingExcludes\`.`,
  ].join('\n');
}

// Source-upload defaults that hold secrets or CLI state: `.now`, `.vercel`,
// `.env.local` and `.env.*.local`. Each one is also a default of
// `getVercelIgnore`. The VCS defaults are in `VCS_DEFAULTS`.
//
// This is a RegExp on path segments, not an `ignore` instance. `ignore` keeps
// each compiled pattern for the process, and a pattern compiled here changes
// how a negation with the same text in the user's ignore file matches.
const SENSITIVE_DEFAULT_SEGMENT =
  /^(?:\.now|\.vercel|\.env\.local|\.env\.[^/]*\.local)$/i;

function matchesSensitiveDefault(posixRel: string): boolean {
  return posixRel
    .split('/')
    .some(segment => SENSITIVE_DEFAULT_SEGMENT.test(segment));
}

type PrebuiltReferenceKind = 'filePathMap' | 'microfrontends' | 'bulkRedirects';

type PrebuiltReferenceExclusion =
  | 'outside-root'
  | 'unresolved'
  | 'vcs-default'
  | 'sensitive-default'
  | 'user-ignore';

function isInDirectory(dir: string | undefined, absPath: string): boolean {
  if (!dir) return false;
  const rel = relative(dir, absPath);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

// The on-disk path: no symbolic link and no alias spelling in a component.
// `undefined` when the file system cannot give it, for example for a link
// chain that is too long.
function realPathOf(absPath: string): string | undefined {
  try {
    return realpathSync.native(absPath);
  } catch (_err) {
    return undefined;
  }
}

/**
 * The source-exclusion policy for a file that a prebuilt deployment references
 * outside the prebuilt output. The directory walk uploads only the output, so
 * each reference added after the walk must pass this check:
 *
 * 1. The file is in the deployment root.
 * 2. No VCS default matches the file.
 * 3. No sensitive default matches the file.
 * 4. No rule in `.vercelignore` / `.nowignore` matches the file.
 *
 * A negation in the ignore file cannot include a file that rule 2 or rule 3
 * excludes. The bulk redirects path and the microfrontends config get the
 * check on two names: the name in the reference and the on-disk path. Thus a
 * symbolic link or an alias spelling cannot hide a file from the rules. A
 * reference with an unknown on-disk path does not pass. A link that leaves
 * the root is not a source exclusion; this check does not change it.
 *
 * Exceptions:
 * - `filePathMap`: rule 4 keeps the dependency and framework output trees in
 *   `FILEPATHMAP_VERCELIGNORE_EXCEPTIONS`, and the `target/` directory of a
 *   Cargo crate at any depth. Rule 3 does not apply: builders put
 *   env files in functions (Next.js adds each root `.env*` file) and keep work
 *   directories in `.vercel`, and the remote build fails when a mapped file is
 *   absent.
 * - Other references: a file in the prebuilt output directory passes. The
 *   walk uploads that file.
 * - `.vercel/routes.json` does not use this check. Source uploads include it
 *   too.
 */
function createPrebuiltReferencePolicy(
  root: string,
  vercelOutputDir: string | undefined,
  userIg: UserIgnore | null
) {
  const isCrateDir = createCrateDirCheck([root]);
  return (
    absPath: string,
    kind: PrebuiltReferenceKind
  ): PrebuiltReferenceExclusion | undefined => {
    const rel = relative(root, absPath);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return 'outside-root';
    }
    const posixRel = rel.split(sep).join('/');
    if (kind === 'filePathMap') {
      if (filePathMapVcsDefaults.ignores(posixRel)) {
        return 'vcs-default';
      }
      return userIg?.ig.ignores(posixRel) &&
        !isFilePathMapIgnoreException(posixRel, isCrateDir)
        ? 'user-ignore'
        : undefined;
    }
    // A bulk redirects path of `.` is the root. Its entries get the check.
    if (!posixRel || isInDirectory(vercelOutputDir, absPath)) {
      return undefined;
    }
    if (filePathMapVcsDefaults.ignores(posixRel)) {
      return 'vcs-default';
    }
    if (matchesSensitiveDefault(posixRel)) {
      return 'sensitive-default';
    }
    return userIg?.ig.ignores(posixRel) ? 'user-ignore' : undefined;
  };
}

const EXCLUDED_REFERENCE_WARNING_LIST_LIMIT = 20;

// A file name or an ignore rule can hold terminal control characters.
function printable(text: string): string {
  return text.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    '?'
  );
}

function formatSkippedReferencesWarning(
  entries: [string, PrebuiltReferenceExclusion][],
  total: number,
  userRuleTotal: number,
  ignoreFileName: string
): string {
  const lines = entries.map(
    ([path, exclusion]) =>
      `  ${printable(path)} (${
        exclusion === 'user-ignore'
          ? `\`${ignoreFileName}\` rule`
          : exclusion === 'unresolved'
            ? 'unknown on-disk path'
            : 'default exclusion'
      })`
  );
  if (total > entries.length) {
    lines.push(`  …and ${total - entries.length} more`);
  }
  return [
    total === 1
      ? 'A source exclusion matches 1 path that this prebuilt deployment references. The CLI skipped it.'
      : `Source exclusions match ${total} paths that this prebuilt deployment references. The CLI skipped them.`,
    '',
    ...lines,
    '',
    userRuleTotal > 0
      ? `To upload a skipped path, remove its rule from \`${ignoreFileName}\`, or move or rename the file.`
      : 'To upload a skipped path, move or rename the file.',
  ].join('\n');
}

const EXCLUSION_ERROR_TEXT_LIMIT = 200;

/**
 * The remote build fails when no bulk redirects file arrives. Stop before the
 * upload, with the reason.
 */
function bulkRedirectsExcludedError(
  bulkRedirectsPath: string,
  exclusion: PrebuiltReferenceExclusion | 'each-file',
  userIg: UserIgnore | null,
  posixRels: string[]
): NowBuildError {
  const shown = (text: string) =>
    printable(text).slice(0, EXCLUSION_ERROR_TEXT_LIMIT);
  const ignoreFileName = userIg?.ignoreFileName || '.vercelignore';
  let reason: string;
  let fix: string;
  if (exclusion === 'each-file') {
    reason = `Source exclusions match each file in the bulk redirects path "${shown(bulkRedirectsPath)}".`;
    fix = `Remove the rules from \`${ignoreFileName}\`, or move the redirects to a different path.`;
  } else if (exclusion === 'user-ignore' && userIg) {
    const match = posixRels
      .map(posixRel => findMatchingIgnoreRule(userIg.ignoreFile, posixRel))
      .find(({ rule, line }) => rule && line);
    reason = match
      ? `The bulk redirects path "${shown(bulkRedirectsPath)}" matches the rule \`${shown(match.rule!)}\` (\`${ignoreFileName}:${match.line}\`).`
      : `The bulk redirects path "${shown(bulkRedirectsPath)}" matches a rule in \`${ignoreFileName}\`.`;
    fix = 'Remove the rule, or move the redirects to a different path.';
  } else if (exclusion === 'unresolved') {
    return new NowBuildError({
      code: 'PREBUILT_BULK_REDIRECTS_EXCLUDED',
      message: `The CLI cannot find the on-disk path of the bulk redirects path "${shown(bulkRedirectsPath)}". The CLI does not upload a path that it cannot check against the source exclusions. Move the redirects to a different path.`,
    });
  } else {
    reason = `The bulk redirects path "${shown(bulkRedirectsPath)}" matches a default source exclusion.`;
    fix = 'Move the redirects to a different path.';
  }
  return new NowBuildError({
    code: 'PREBUILT_BULK_REDIRECTS_EXCLUDED',
    message: `${reason} The CLI does not upload a path that a source exclusion matches. ${fix}`,
  });
}

export async function buildFileTree(
  path: string | string[],
  {
    isDirectory,
    prebuilt,
    vercelOutputDir,
    rootDirectory,
    projectName,
    bulkRedirectsPath,
  }: Pick<
    VercelClientOptions,
    | 'isDirectory'
    | 'prebuilt'
    | 'vercelOutputDir'
    | 'rootDirectory'
    | 'projectName'
    | 'bulkRedirectsPath'
  >,
  debug: Debug
): Promise<{
  fileList: string[];
  ignoreList: string[];
  warning?: string;
  referenceWarning?: string;
}> {
  const ignoreList: string[] = [];
  let fileList: string[];
  let warning: string | undefined;
  let referenceWarning: string | undefined;
  const { isIgnored, ignores } = await getVercelIgnore(
    path,
    prebuilt,
    vercelOutputDir
  );

  debug(`Found ${ignores.length} rules in .vercelignore`);
  debug('Building file tree...');

  if (isDirectory && !Array.isArray(path)) {
    // Directory path
    const ignores = (absPath: string) => {
      const rel = relative(path, absPath);
      const ignored = isIgnored(rel);
      if (ignored) {
        ignoreList.push(rel);
      }
      return ignored;
    };
    fileList = await readdir(path, [ignores]);

    // Check for special files that should be included even if ignored
    const refs = new Set<string>();

    const userIg = prebuilt ? await getUserIgnore(path) : null;
    const getReferenceExclusion = createPrebuiltReferencePolicy(
      path,
      vercelOutputDir,
      userIg
    );
    let realRoot: string | undefined | null = null;
    // The path in the root that has the same on-disk path, if there is one.
    const toRootPath = (realPath: string): string | undefined => {
      if (realRoot === null) {
        realRoot = realPathOf(path);
      }
      return realRoot === undefined
        ? undefined
        : join(path, relative(realRoot, realPath));
    };
    // The exclusion of the reference name, then of the on-disk path.
    const getOnDiskExclusion = (
      absPath: string,
      realPath: string | undefined,
      kind: Exclude<PrebuiltReferenceKind, 'filePathMap'>
    ): PrebuiltReferenceExclusion | undefined => {
      const exclusion = getReferenceExclusion(absPath, kind);
      if (exclusion || realPath === absPath) {
        return exclusion;
      }
      const rootPath =
        realPath === undefined ? undefined : toRootPath(realPath);
      if (rootPath === undefined) {
        return 'unresolved';
      }
      const onDiskExclusion = getReferenceExclusion(rootPath, kind);
      return onDiskExclusion === 'outside-root' ? undefined : onDiskExclusion;
    };
    const skippedReferences = new Map<string, PrebuiltReferenceExclusion>();
    let skippedReferenceCount = 0;
    let skippedByUserRuleCount = 0;
    const skipReference = (
      absPath: string,
      exclusion: PrebuiltReferenceExclusion
    ) => {
      const posixRel = relative(path, absPath).split(sep).join('/');
      debug(`Skipping the reference "${printable(posixRel)}": ${exclusion}`);
      if (exclusion === 'outside-root' || skippedReferences.has(posixRel)) {
        return;
      }
      skippedReferenceCount++;
      if (exclusion === 'user-ignore') {
        skippedByUserRuleCount++;
      }
      if (skippedReferences.size < EXCLUDED_REFERENCE_WARNING_LIST_LIMIT) {
        skippedReferences.set(posixRel, exclusion);
      }
    };

    if (prebuilt) {
      // Traverse over the `.vc-config.json` files and include
      // the files referenced by the "filePathMap" properties
      const vcConfigFilePaths = fileList.filter(
        file => basename(file) === '.vc-config.json'
      );
      // `filePathMap` values come from the `.vercel/output` build artifact,
      // which in split build/deploy workflows may be produced by a
      // lower-trust job than the one running the deploy. Re-apply the
      // project's `.vercelignore` / `.nowignore` rules and reject values
      // that escape the deployment root, so a tampered artifact cannot
      // re-add ignored files (e.g. `.env`) to the upload set.
      //
      // Exception: paths under source-upload defaults like `node_modules/`
      // and `.next/` — users often copy those into `.vercelignore`, but
      // they are already ignored on a normal deploy, and `--prebuilt`
      // must still upload the NFT-traced subset.
      //
      // Other ignored `filePathMap` entries are dropped, leaving dangling
      // references in `.vc-config.json` that can crash remotely with ENOENT.
      // Warn with a bounded list of colliding paths so the user can fix them.
      // See https://github.com/vercel/vercel/issues/17386.
      const ignoredFilePathMap = new Map<
        string,
        Omit<FilePathMapIgnoreViolation, 'path'>
      >();
      let ignoredFilePathMapTruncated = false;
      const vcConfigs = await Promise.all(
        vcConfigFilePaths.map(async p => {
          const configJson = await readFile(p, 'utf8');
          return JSON.parse(configJson);
        })
      );
      for (const config of vcConfigs) {
        if (!config.filePathMap) continue;
        for (const v of Object.values(config.filePathMap) as string[]) {
          const absPath = join(path, v);
          const rel = relative(path, absPath);
          const posixRel = rel.split(sep).join('/');
          const exclusion = getReferenceExclusion(absPath, 'filePathMap');
          if (exclusion === 'outside-root') {
            debug(
              `Ignoring "filePathMap" entry "${v}": resolves outside the deployment root`
            );
            continue;
          }
          if (exclusion === 'vcs-default') {
            // Reject before hashing or archiving, rather than leave dangling
            // references that fail during remote hydration. Do not echo
            // artifact-controlled paths or file contents in the error.
            throw new NowBuildError({
              code: 'PREBUILT_FILEPATHMAP_VCS',
              message:
                'Prebuilt functions reference version-control files that cannot be uploaded. Exclude version-control files from tracing and rebuild the prebuilt output.',
            });
          }
          if (
            isVercelStateFile(posixRel) &&
            !isInsideDir(vercelOutputDir, absPath)
          ) {
            // CLI state can hold credentials and pulled secrets. Exclude it
            // independently of user ignore rules, as normal deploys do.
            debug('Excluding a "filePathMap" entry: Vercel CLI state file');
            continue;
          }
          if (userIg && userIg.ig.ignores(posixRel)) {
            if (exclusion !== 'user-ignore') {
              debug(
                `Keeping "filePathMap" entry "${v}": matches a default-ignored dependency/output path`
              );
            } else if (ignoredFilePathMap.has(posixRel)) {
              continue;
            } else if (fileList.includes(absPath)) {
              debug(
                `Skipping "filePathMap" entry "${v}": already in the upload set`
              );
              continue;
            } else if (
              ignoredFilePathMap.size >= FILEPATHMAP_IGNORE_WARNING_LIST_LIMIT
            ) {
              // Cap the warning list; keep scanning so later non-ignored
              // entries are still added to the upload set.
              ignoredFilePathMapTruncated = true;
              continue;
            } else {
              ignoredFilePathMap.set(
                posixRel,
                findMatchingIgnoreRule(userIg.ignoreFile, posixRel)
              );
              continue;
            }
          }
          refs.add(absPath);
        }
      }
      if (ignoredFilePathMap.size > 0) {
        const violations = [...ignoredFilePathMap.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([ignoredPath, match]) => ({ path: ignoredPath, ...match }));
        warning = formatFilePathMapIgnoreWarning(
          violations,
          userIg?.ignoreFileName || '.vercelignore',
          ignoredFilePathMapTruncated
        );
      }

      try {
        const {
          findConfig: findMicrofrontendsConfig,
          inferMicrofrontendsLocation,
        } = await import('@vercel/microfrontends/microfrontends/utils');
        // 2.x: pass undefined so we still only look for microfrontends.json{,c}.
        const customConfigFilename = undefined;
        let microfrontendConfigPath = findMicrofrontendsConfig({
          dir: join(path, rootDirectory || ''),
          customConfigFilename,
        });
        if (!microfrontendConfigPath && !rootDirectory && projectName) {
          microfrontendConfigPath = findMicrofrontendsConfig({
            dir: inferMicrofrontendsLocation({
              repositoryRoot: path,
              applicationContext: { name: projectName },
              customConfigFilename,
            }),
            customConfigFilename,
          });
        }
        if (microfrontendConfigPath) {
          const exclusion = getOnDiskExclusion(
            microfrontendConfigPath,
            realPathOf(microfrontendConfigPath),
            'microfrontends'
          );
          if (exclusion) {
            skipReference(microfrontendConfigPath, exclusion);
          } else {
            refs.add(microfrontendConfigPath);
          }
        }
      } catch (e) {
        debug(`Error detecting microfrontend config: ${e}`);
      }
    }

    // Check for .vercel/routes.json and include it if it exists
    try {
      const routesJsonPath = join(path, '.vercel', 'routes.json');
      const routesJsonContent = await maybeRead(routesJsonPath, null);
      if (routesJsonContent !== null) {
        refs.add(routesJsonPath);
        debug('Including .vercel/routes.json in deployment');
      }
    } catch (e) {
      debug(`Error checking for .vercel/routes.json: ${e}`);
    }

    // Include bulkRedirectsPath file or directory if specified (for prebuilt deployments)
    if (prebuilt && bulkRedirectsPath) {
      try {
        const projectRoot = path;
        const bulkRedirectsFullPath = join(
          projectRoot,
          rootDirectory || '',
          bulkRedirectsPath
        );

        // Validate that the resolved path stays within the project root
        if (
          getReferenceExclusion(bulkRedirectsFullPath, 'bulkRedirects') ===
          'outside-root'
        ) {
          debug(
            `Skipping bulk redirects path "${bulkRedirectsPath}" - path traversal detected (resolves outside project root)`
          );
        } else {
          try {
            const stats = await stat(bulkRedirectsFullPath);
            const realBulkRedirectsPath = realPathOf(bulkRedirectsFullPath);
            const exclusion = getOnDiskExclusion(
              bulkRedirectsFullPath,
              realBulkRedirectsPath,
              'bulkRedirects'
            );
            if (exclusion || realBulkRedirectsPath === undefined) {
              const rootPath =
                realBulkRedirectsPath && toRootPath(realBulkRedirectsPath);
              throw bulkRedirectsExcludedError(
                bulkRedirectsPath,
                exclusion || 'unresolved',
                userIg,
                [bulkRedirectsFullPath, rootPath || bulkRedirectsFullPath].map(
                  file => relative(path, file).split(sep).join('/')
                )
              );
            } else if (stats.isDirectory()) {
              // If it's a directory, recursively include the files that the
              // source-exclusion policy does not exclude. The walk does not
              // follow a symbolic link, so the on-disk path of an entry is
              // its path below the on-disk directory.
              let skipped = 0;
              let kept = 0;
              const dirFiles = await readdir(bulkRedirectsFullPath, [
                (file: string, fileStats: Stats) => {
                  const fileExclusion = getOnDiskExclusion(
                    file,
                    join(
                      realBulkRedirectsPath,
                      relative(bulkRedirectsFullPath, file)
                    ),
                    'bulkRedirects'
                  );
                  if (!fileExclusion) {
                    // The walk also lists a directory with no entry left.
                    if (!fileStats.isDirectory()) {
                      kept++;
                    }
                    return false;
                  }
                  skipReference(file, fileExclusion);
                  skipped++;
                  return true;
                },
              ]);
              if (kept === 0 && skipped > 0) {
                throw bulkRedirectsExcludedError(
                  bulkRedirectsPath,
                  'each-file',
                  userIg,
                  []
                );
              }
              for (const file of dirFiles) {
                refs.add(file);
              }
              debug(
                `Including ${dirFiles.length} files from bulk redirects directory "${bulkRedirectsPath}" in deployment`
              );
            } else if (stats.isFile()) {
              // If it's a file, include it directly
              refs.add(bulkRedirectsFullPath);
              debug(
                `Including bulk redirects file "${bulkRedirectsPath}" in deployment`
              );
            }
          } catch (e) {
            if (e instanceof NowBuildError) {
              throw e;
            }
            debug(`Bulk redirects path "${bulkRedirectsPath}" not found`);
          }
        }
      } catch (e) {
        if (e instanceof NowBuildError) {
          throw e;
        }
        debug(`Error checking for bulk redirects path: ${e}`);
      }
    }

    if (skippedReferenceCount > 0) {
      referenceWarning = formatSkippedReferencesWarning(
        [...skippedReferences.entries()].sort(([a], [b]) => a.localeCompare(b)),
        skippedReferenceCount,
        skippedByUserRuleCount,
        userIg?.ignoreFileName || '.vercelignore'
      );
    }

    if (refs.size > 0) {
      fileList = fileList.concat(Array.from(refs));
    }

    debug(`Found ${fileList.length} files in the specified directory`);
  } else if (Array.isArray(path)) {
    // Array of file paths
    fileList = path;
    debug(`Assigned ${fileList.length} files provided explicitly`);
  } else {
    // Single file
    fileList = [path];
    debug(`Deploying the provided path as single file`);
  }

  return { fileList, ignoreList, warning, referenceWarning };
}

export async function getVercelIgnore(
  cwd: string | string[],
  prebuilt?: boolean,
  vercelOutputDir?: string
): Promise<{
  ig: Ignore;
  ignores: string[];
  /**
   * `ig.ignores()` plus the default for Rust `target/` directories next to a
   * nested `Cargo.toml`. Use this rather than `ig` to filter project files.
   */
  isIgnored: (relPath: string) => boolean;
}> {
  const ig = ignore();
  let ignores: string[];

  if (prebuilt) {
    if (typeof vercelOutputDir !== 'string') {
      throw new Error(
        `Missing required \`vercelOutputDir\` parameter when "prebuilt" is true`
      );
    }
    if (typeof cwd !== 'string') {
      throw new Error(`\`cwd\` must be a "string"`);
    }
    const relOutputDir = relative(cwd, vercelOutputDir);
    // Root-anchor negations: ignore@4 caches regexes by pattern string without
    // the negation flag, so an unanchored `!.vercel` collides with a positive
    // `.vercel` compiled earlier and re-includes files meant to stay local.
    ignores = ['*'];
    const parts = relOutputDir.split(sep);
    parts.forEach((_, i) => {
      const level = parts.slice(0, i + 1).join('/');
      ignores.push(`!/${level}`);
    });
    ignores.push(`!/${parts.join('/')}/**`);
    ig.add(ignores.join('\n'));
  } else {
    // Not `.dockerignore` or `.containerignore`: container builds read them
    // from the upload. Static output leaves them out (`CONTAINER_IGNORE_FILES`).
    ignores = [
      ...VCS_DEFAULTS,
      '.cache',
      '.next',
      '.now',
      '.vercel',
      '.npmignore',
      '.gitignore',
      '.*.swp',
      '.DS_Store',
      '.wafpicke-*',
      '.lock-wscript',
      '.env.local',
      '.env.*.local',
      '.venv',
      // Keep the root rule so existing `!.yarn/cache` negations retain their
      // descendant-matching behavior with ignore@4's pattern cache.
      '.yarn/cache',
      // `**/` also matches the cache of a Yarn project in a subdirectory.
      '**/.yarn/cache',
      '.pnp*',
      'npm-debug.log',
      'config.gypi',
      'node_modules',
      '__pycache__',
      'venv',
    ];

    const cwds = Array.isArray(cwd) ? cwd : [cwd];

    const files = await Promise.all(
      cwds.map(async cwd => {
        const [vercelignore, nowignore] = await Promise.all([
          maybeRead(join(cwd, '.vercelignore'), ''),
          maybeRead(join(cwd, '.nowignore'), ''),
        ]);
        if (vercelignore && nowignore) {
          throw new NowBuildError({
            code: 'CONFLICTING_IGNORE_FILES',
            message:
              'Cannot use both a `.vercelignore` and `.nowignore` file. Please delete the `.nowignore` file.',
            link: 'https://vercel.link/combining-old-and-new-config',
          });
        }
        return vercelignore || nowignore;
      })
    );

    const isRustProject = (
      await Promise.all(cwds.map(cwd => pathExists(join(cwd, 'Cargo.toml'))))
    ).some(Boolean);

    if (isRustProject) {
      ignores.push('/target');
    }

    const ignoreFile = files.join('\n');

    ig.add(`${ignores.join('\n')}\n${clearRelative(ignoreFile)}`);

    return {
      ig,
      ignores,
      isIgnored: createCargoTargetAwareMatcher(cwds, ig, ignoreFile),
    };
  }

  return { ig, ignores, isIgnored: (relPath: string) => ig.ignores(relPath) };
}

/**
 * Returns a matcher that applies `ig`, and also ignores a `target` directory
 * next to a `Cargo.toml` at any depth. The `/target` default in `ig` only
 * covers a crate at the root; a Rust service in a subdirectory (for example
 * `services/api/Cargo.toml`) writes its build output to `services/api/target`,
 * which is hundreds of MB that the remote build doesn't use.
 *
 * A gitignore pattern can't express "next to a `Cargo.toml`", so the check
 * runs on the path. The `target` rule comes before the user's ignore file, so
 * a negation such as `!/services/api/target` re-includes the directory.
 */
function createCargoTargetAwareMatcher(
  cwds: string[],
  ig: Ignore,
  ignoreFile: string
): (relPath: string) => boolean {
  const cargoTargetIg = ignore().add(`target\n${clearRelative(ignoreFile)}`);
  const isCrateDir = createCrateDirCheck(cwds);

  return (relPath: string): boolean => {
    if (ig.ignores(relPath)) {
      return true;
    }
    // Match the `target` directory, not the path inside it: ignore@4 has no
    // parent-directory semantics, so the unanchored `target` rule would match
    // `services/api/target/debug/api` even after `!/services/api/target`.
    return getCargoTargetDirs(relPath, isCrateDir).some(dir =>
      cargoTargetIg.ignores(dir)
    );
  };
}

/**
 * Returns whether a root-relative directory holds a `Cargo.toml` in any of
 * `roots`. Caches each answer.
 */
function createCrateDirCheck(roots: string[]): (relDir: string) => boolean {
  const hasCargoToml = new Map<string, boolean>();
  return (relDir: string): boolean => {
    let result = hasCargoToml.get(relDir);
    if (result === undefined) {
      result = roots.some(root => existsSync(join(root, relDir, 'Cargo.toml')));
      hasCargoToml.set(relDir, result);
    }
    return result;
  };
}

/**
 * The `target` directories on `relPath` that are next to a `Cargo.toml`, as
 * POSIX paths: `services/api/target` for `services/api/target/debug/api`.
 */
function getCargoTargetDirs(
  relPath: string,
  isCrateDir: (relDir: string) => boolean
): string[] {
  const segments = relPath.split(/[\\/]/);
  const dirs: string[] = [];
  segments.forEach((segment, i) => {
    if (segment === 'target' && isCrateDir(segments.slice(0, i).join('/'))) {
      dirs.push(segments.slice(0, i + 1).join('/'));
    }
  });
  return dirs;
}

/**
 * Remove leading `./` from the beginning of ignores
 * because ignore doesn't like them :|
 */
function clearRelative(str: string) {
  return str.replace(/(\n|^)\.\//g, '$1');
}

type NativeRequestInit = NonNullable<Parameters<typeof globalThis.fetch>[1]>;

interface FetchOpts
  extends Omit<NativeRequestInit, 'body' | 'headers' | 'dispatcher'> {
  apiUrl?: string;
  method?: string;
  teamId?: string;
  headers?: { [key: string]: any };
  userAgent?: string;
  body?: NonNullable<NativeRequestInit['body']> | Buffer | Readable;
  dispatcher?: FetchDispatcher;
  /** Builds the auth headers instead of `authorization: Bearer <token>`. */
  getAuthHeaders?: GetAuthHeaders;
}

// Responses that rejected a request's DPoP proof for its nonce or a wrong
// clock, which `fetchApi` couldn't send again because its body was a stream.
const needsNewDpopProofResponses = new WeakSet<object>();

/**
 * Whether `fetchApi` got this response for a request whose DPoP proof was
 * rejected for something a new proof fixes (its nonce, or a wrong clock), but
 * didn't send it again because its body was a stream. The caller can send it
 * again with a new body, and `fetchApi` signs a new proof for it.
 */
export function needsNewDpopProof(res: object): boolean {
  return needsNewDpopProofResponses.has(res);
}

export const fetchApi = async (
  url: string,
  token: string,
  opts: FetchOpts = {},
  debugEnabled?: boolean
): Promise<any> => {
  const debug = createDebug(debugEnabled);
  let time: number;
  const {
    apiUrl,
    teamId,
    userAgent = `client-v${pkgVersion}`,
    getAuthHeaders,
    headers,
    ...init
  } = opts;

  url = `${apiUrl || 'https://api.vercel.com'}${url}`;

  const { VERCEL_TEAM_ID } = process.env;

  if (VERCEL_TEAM_ID) {
    url += `${url.includes('?') ? '&' : '?'}teamId=${VERCEL_TEAM_ID}`;
  }

  if (teamId) {
    const parsedUrl = new URL(url);
    parsedUrl.searchParams.set('teamId', teamId);
    url = parsedUrl.toString();
  }

  // Built for every request, retries included: a DPoP proof is signed for
  // one method and URL and expires after a few minutes.
  const buildRequest = async () => {
    const authHeaders = getAuthHeaders
      ? await getAuthHeaders(init.method || 'GET', url)
      : { authorization: `Bearer ${token}` };
    return {
      authorization: authHeaders.authorization as string | undefined,
      proof: getAuthHeaders
        ? (authHeaders.dpop as string | undefined)
        : undefined,
      request: {
        ...init,
        headers: {
          ...headers,
          ...authHeaders,
          accept: 'application/json',
          'user-agent': userAgent,
        },
        // Node.js streams must be sent with half duplex, since the request
        // body length is not known upfront.
        ...(init.body instanceof Readable && { duplex: 'half' as const }),
      },
    };
  };
  const { request, proof, authorization } = await buildRequest();

  const parsedUrl = new URL(url);
  const label = `${init.method || 'GET'} ${parsedUrl.origin}${parsedUrl.pathname}`;
  debug(label);
  // Taken just before the `try`, so the `finally` always gives it back.
  semaphore.acquire();
  time = Date.now();
  try {
    let res = await fetch(url, request as unknown as NativeRequestInit);
    // Judged by the proof this request sent, before `onResponse` takes the
    // server's nonce and time for the next proof.
    let resend = await shouldResendDpopRequest(res, proof);
    getAuthHeaders?.onResponse?.(url, res.headers);
    let reloadedAuth = false;
    if (
      !resend &&
      (res.status === 401 || res.status === 403) &&
      getAuthHeaders?.onAuthError
    ) {
      reloadedAuth = Boolean(
        await getAuthHeaders.onAuthError(res, authorization)
      );
      resend = reloadedAuth;
    }
    // A DPoP server rejects a proof without its latest nonce, or with an
    // `iat` too far from its time, once. Send the request once more with a
    // new proof (or reloaded login), unless its body is a stream that was
    // already read: then the caller sends it again with a new body (see
    // `needsNewDpopProof`).
    if (resend && init.body instanceof Readable) {
      needsNewDpopProofResponses.add(res);
    } else if (resend) {
      await res.body?.cancel();
      const rebuilt = await buildRequest();
      res = await fetch(url, rebuilt.request as unknown as NativeRequestInit);
      const retryDpop = reloadedAuth
        ? await shouldResendDpopRequest(res, rebuilt.proof)
        : false;
      getAuthHeaders?.onResponse?.(url, res.headers);
      if (retryDpop) {
        await res.body?.cancel();
        res = await fetch(
          url,
          (await buildRequest()).request as unknown as NativeRequestInit
        );
        getAuthHeaders?.onResponse?.(url, res.headers);
      }
    }
    const requestId = res.headers.get('x-vercel-id');
    const id =
      requestId && /^[a-zA-Z0-9:_.-]{1,200}$/.test(requestId)
        ? ` requestId=${requestId}`
        : '';
    debug(`DONE in ${Date.now() - time}ms: ${label} status=${res.status}${id}`);
    return res;
  } catch (error) {
    debug(
      `FAILED in ${Date.now() - time}ms: ${label} ${formatNetworkError(error)}`
    );
    throw error;
  } finally {
    semaphore.release();
  }
};

export interface PreparedFile {
  file: string;
  sha?: string;
  size?: number;
  mode: number;
  data?: string;
  encoding?: 'base64';
}

const isWin = process.platform.includes('win');

const INLINE_STATIC_EXTENSIONS = ['.html', '.htm', '.md'];
const MAX_INLINE_FILES = 10;
const MAX_INLINE_TOTAL_BYTES = 5 * 1024 * 1024; // 5MB
const S_IFREG = 0o100000;
const S_IFMT = 0o170000;

/**
 * Small all-static file sets are sent inline in the deployment creation
 * request instead of as SHA references. This lets the API take its instant
 * static fast path (deployment is READY in the create response, no build) —
 * eligibility is decided entirely server-side, and ineligible deployments
 * fall back to the regular build flow with no behavior change.
 */
export function shouldInlineStaticFiles(files: FilesMap): boolean {
  let count = 0;
  let totalBytes = 0;
  for (const file of files.values()) {
    if ((file.mode & S_IFMT) !== S_IFREG) return false;
    // Large files are streamed from disk and have no in-memory data
    if (!file.data) return false;
    for (const name of file.names) {
      const lower = name.toLowerCase();
      if (!INLINE_STATIC_EXTENSIONS.some(ext => lower.endsWith(ext))) {
        return false;
      }
      count += 1;
      totalBytes += file.data.byteLength;
    }
  }
  return (
    count > 0 &&
    count <= MAX_INLINE_FILES &&
    totalBytes <= MAX_INLINE_TOTAL_BYTES
  );
}

const MAX_INLINE_PROJECT_BYTES = 1024 * 1024; // 1MB
const S_IFDIR = 0o040000;

/**
 * Whether a deployment is small enough to send inline in full (at most 1 MB
 * of regular files). The API stores the files it doesn't have yet, so there
 * is no `missing_files` round trip (create, upload, create again). Symlinks
 * and files too large to hold in memory keep the whole set on the SHA path;
 * directory entries carry no contents and stay as they are.
 */
export function shouldInlineSmallProject(files: FilesMap): boolean {
  let totalBytes = 0;
  let count = 0;
  for (const file of files.values()) {
    if ((file.mode & S_IFMT) === S_IFDIR) continue;
    if ((file.mode & S_IFMT) !== S_IFREG || !file.data) return false;
    count += file.names.length;
    totalBytes += file.data.byteLength * file.names.length;
    if (totalBytes > MAX_INLINE_PROJECT_BYTES) return false;
  }
  return count > 0;
}

export const prepareFiles = (
  files: FilesMap,
  clientOptions: VercelClientOptions,
  inlineFiles = shouldInlineStaticFiles(files)
): PreparedFile[] => {
  const preparedFiles: PreparedFile[] = [];
  for (const [sha, file] of files) {
    for (const name of file.names) {
      let fileName: string;

      if (clientOptions.isDirectory) {
        // Directory
        fileName =
          typeof clientOptions.path === 'string'
            ? relative(clientOptions.path, name)
            : name;
      } else {
        // Array of files or single file
        const segments = name.split(sep);
        fileName = segments[segments.length - 1];
      }

      const normalizedName = isWin ? fileName.replace(/\\/g, '/') : fileName;

      if (inlineFiles && file.data) {
        // The InlinedFile API schema rejects `sha` and `size`
        preparedFiles.push({
          file: normalizedName,
          data: file.data.toString('base64'),
          encoding: 'base64',
          mode: file.mode,
        });
        continue;
      }

      preparedFiles.push({
        file: normalizedName,
        size: file.data?.byteLength ?? file.size,
        mode: file.mode,
        sha: sha || undefined,
      });
    }
  }

  return preparedFiles;
};

export function createDebug(debug?: boolean) {
  if (debug) {
    return (...logs: string[]) => {
      process.stderr.write(
        [`[client-debug] ${new Date().toISOString()}`, ...logs].join(' ') + '\n'
      );
    };
  }

  return () => {};
}
export type Debug = ReturnType<typeof createDebug>;
