import { defineDiagnostics, type Diagnostic } from 'nostics';
import { toDiagnostic as wrapDiagnostic } from '../diagnostics';
import { isArgumentError } from '../get-args';
import { remoteText } from '../output/remote-text';
import { isPlainPath } from './repo-root';
import pkg from '../pkg';

interface RootDirectoryNotFound {
  /** The setting as the Project Settings have it. */
  rootDirectory: string;
  /** The directory that the setting names. */
  path: string;
  isFile: boolean;
  /** The directory that the setting is relative to. */
  relativeTo: string;
  /** True for a `.vercel/repo.json` link, false for a link in the directory. */
  repoLevelLink: boolean;
  /**
   * The command that pulls the Project Settings, for a person. Without it
   * the text is for JSON: no command, and no setting that is not a plain path.
   */
  pullCommand?: string;
}

/**
 * How a message shows the setting. A plain path is quoted. Any other value
 * is remote text that can read as an instruction: a person gets it as an
 * escaped literal, and JSON gets it in `data` only.
 */
function showSetting(p: RootDirectoryNotFound, text = p.rootDirectory) {
  if (isPlainPath(p.rootDirectory)) {
    return `"${text}"`;
  }
  return p.pullCommand ? remoteText(JSON.stringify(text)) : null;
}

/**
 * The text of `BUILD_ROOT_DIRECTORY_NOT_FOUND`, also used for the JSON error
 * (`message` and `hint`).
 */
export const rootDirectoryNotFound = {
  why: (p: RootDirectoryNotFound) => {
    const problem = p.isFile ? 'is a file, not a directory' : "doesn't exist";
    const setting = showSetting(p);
    return setting
      ? `Can't build the project. Root Directory ${setting} ${problem}: ${
          isPlainPath(p.rootDirectory) ? p.path : showSetting(p, p.path)
        }`
      : `Can't build the project. Its Root Directory ${problem} in ${p.relativeTo}`;
  },
  fix: (p: RootDirectoryNotFound) => {
    const change = p.pullCommand
      ? `change the Root Directory in the Project Settings and run ${p.pullCommand}`
      : 'change the Root Directory in the Project Settings and pull them again';
    if (p.repoLevelLink) {
      return `The Root Directory is relative to the repository root ${p.relativeTo}. To correct this, ${change}.`;
    }
    return `The Root Directory is relative to the linked directory ${p.relativeTo}. Link the project from the directory that contains ${
      showSetting(p) ?? 'the Root Directory'
    }, or ${change}.`;
  },
};

export const build = defineDiagnostics({
  codes: {
    BUILD_RECURSIVE_INVOCATION: {
      why: '`vercel build` must not recursively invoke itself',
      fix: 'Check the Build Command in your Project Settings and the `build` script in `package.json` — neither should call `vercel build`.',
      docs: 'https://vercel.link/recursive-invocation-of-commands',
    },
    BUILD_PROJECT_SETTINGS_REQUIRED: {
      why: 'No Project Settings found locally.',
      fix: (p: { command: string }) =>
        `Run ${p.command} to retrieve them. In non-interactive mode, set VERCEL_TOKEN for authentication.`,
    },
    BUILD_ROOT_DIRECTORY_NOT_FOUND: rootDirectoryNotFound,
    BUILD_FAILED: {
      why: (p: { message: string }) => p.message,
      fix: 'Review the build output above and fix the reported error before running `vercel build` again.',
    },
  },
});

const FIX_BY_CODE = {
  NODE_TYPESCRIPT_ERROR:
    'Fix the TypeScript errors logged above, then rebuild.',
  INVALID_VERCEL_CONFIG:
    'Fix the invalid settings in your Vercel configuration, then rebuild.',
  CRON_SERVICE_NO_CRONS:
    'Check that the cron service has a schedule and uses a builder that supports cron jobs. Update or replace a builder that does not emit cron entries.',
} satisfies Record<string, string>;

export function toDiagnostic(err: unknown): Diagnostic {
  const result = wrapDiagnostic(err, {
    fixes: FIX_BY_CODE,
    fallback: (message, cause) => build.BUILD_FAILED({ message, cause }),
  });
  if (isArgumentError(err) && err.allowedOptions) {
    result.fix = `Vercel CLI ${pkg.version} accepts: ${err.allowedOptions.join(', ')}.${err.suggestedOption ? ` Did you mean ${err.suggestedOption}?` : ''}`;
  }
  return result;
}
