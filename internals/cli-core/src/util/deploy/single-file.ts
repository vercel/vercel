import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from 'path';
import fs from 'fs-extra';
import slugify from '@sindresorhus/slugify';
import { getPlatformEnv } from '@vercel/build-utils';
import { getVercelIgnore, type VercelConfig } from '@vercel/client';
import type {
  Org,
  Project,
  ProjectLinked,
  ProjectSettings,
} from '@vercel-internals/types';
import type Client from '../client';
import { canPrompt } from '../can-prompt';
import { writeAgentError, writeTrackedActionRequired } from '../agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../agent-output-constants';
import { printError } from '../error';
import { isAPIError } from '../errors-ts';
import { quoteArg } from '../flags/quote-arg';
import getScope, { detectExplicitScope, resolveOrg } from '../get-scope';
import { printAlignedLabel } from '../output/print-aligned-label';
import { packageName } from '../pkg-name';
import createProject, {
  type ProjectExpirationTimeframe,
} from '../projects/create-project';
import getOrgById from '../projects/get-org-by-id';
import {
  getLinkedProject,
  isOwnerLookupUnavailableLink,
  type ProjectLinkResultWithOrgId,
} from '../projects/link';
import { printProjectNotFoundError } from '../projects/project-not-found-error';
import { normalizeFlagName, stripSensitiveAuthArgs } from '../redact-args';
import output from '../../output-manager';
import { writeIndexCopy } from './static-folder';

export const singleFileConfig = {
  framework: null,
  buildCommand: '',
  installCommand: '',
  // `null` overrides a linked project's output directory like '.' does. Only
  // older CLI versions set '.' (see `isStaticProject`).
  outputDirectory: null,
} satisfies VercelConfig;

// Apply these per deployment so a linked project's framework, root directory,
// or build commands cannot turn an explicitly selected file into an app build.
export const singleFileProjectSettings = {
  ...singleFileConfig,
  rootDirectory: null,
} satisfies ProjectSettings;

/**
 * Copies the file into `dir`, the static directory of a Build Output
 * directory, under its own name. Every file deploy uploads this copy and never
 * the file as source, so a name such as `middleware.ts`, `package.json`, or
 * `vercel.json` is an asset path and never selects a builder or a config. The
 * caller rejects the names that `getSingleFileNameError` refuses first. An
 * HTML page is also copied as `index.html`, so the deployment URL opens it
 * instead of a 404. Both copies have the same content, so the file is uploaded
 * once.
 */
export async function stageSingleFile(file: string, dir: string) {
  const name = basename(file);
  await fs.copy(file, join(dir, name));
  if (servesAtRoot(name)) {
    await writeIndexCopy(dir, name);
  }
}

/**
 * Why a file with this name can't be deployed on its own, or `undefined` when
 * it can. The staged name must be an asset path and nothing else:
 *
 * - The upload client changes `\` to `/` on macOS and Windows, so a name such
 *   as `x\..\..\..\source.tgz` would become a path outside the static
 *   directory, where the build reads the file as source.
 * - The upload client reads each `.vc-config.json` in prebuilt output as a
 *   function config, also in the static directory.
 */
export function getSingleFileNameError(name: string): string | undefined {
  if (name.includes('\\')) {
    return "Can't deploy a file with a backslash in its name. Rename the file, or deploy its directory.";
  }
  if (name === '.vc-config.json') {
    return "Can't deploy a file named .vc-config.json on its own, because Vercel reads that name as a function config. Rename the file, or deploy its directory.";
  }
  return undefined;
}

/**
 * Whether a file deploy also serves the file at `/`: an HTML page not named
 * exactly `index.html` or `index.htm` (paths are case-sensitive, so
 * `INDEX.HTML` doesn't serve `/`).
 */
function servesAtRoot(name: string): boolean {
  const ext = extname(name).toLowerCase();
  return (
    (ext === '.html' || ext === '.htm') &&
    name !== 'index.html' &&
    name !== 'index.htm'
  );
}

/**
 * Whether a directory deployment would leave the file out, either from the
 * file's own directory or from `cwd` when the file is inside it. Ignored files
 * (`.env.local`, `.git`, `.vercelignore` entries) are often secrets, and a
 * single-file deployment would serve them publicly.
 */
export async function isIgnoredFile(
  file: string,
  cwd: string
): Promise<boolean> {
  const roots = new Set([dirname(file)]);
  const fromCwd = relative(cwd, file);
  if (fromCwd && !fromCwd.startsWith(`..${sep}`) && !isAbsolute(fromCwd)) {
    roots.add(cwd);
  }
  for (const root of roots) {
    const { ig } = await getVercelIgnore(root);
    if (ig.ignores(relative(root, file).split(sep).join('/'))) return true;
  }
  return false;
}

/**
 * The project a file deploys to without `--project`: `Report Copy.md` is
 * `report-copy`. Undefined when the name has nothing a project name can use.
 */
export function getSingleFileProjectName(file: string): string | undefined {
  const name = slugify(basename(file, extname(file)))
    .slice(0, 100)
    .replace(/-+$/, '');
  return name || undefined;
}

export const PROJECT_NAME_RULES =
  "Project names can be up to 100 characters long and must be lowercase. They can include letters, digits, and the following characters: '.', '_', '-'. However, they cannot contain the sequence '---'.";

export function isValidProjectName(name: string): boolean {
  return /^[a-z0-9._-]{1,100}$/.test(name) && !name.includes('---');
}

/**
 * Marks a file deploy's deployments, so a project a file deploy created can be
 * told from a folder site, which stores no build settings either.
 */
export const singleFileMeta = { singleFile: '1' };

// A project a file deployment created, so replacing its content with another
// file loses no app. "No framework" alone would also match an app with a build
// command or a root directory, and empty settings also match a folder site or
// `api/` functions, so the deployment it serves must be a file deploy (or there
// is none yet). Older CLI versions stored output directory '.' instead, which
// only a file deploy ever set.
function isStaticProject(project: Project): boolean {
  if (
    project.framework ||
    project.link ||
    project.rootDirectory ||
    project.buildCommand ||
    project.installCommand
  ) {
    return false;
  }
  if (project.outputDirectory === '.') return true;
  if (project.outputDirectory) return false;
  const served = project.targets?.production ?? project.latestDeployments?.[0];
  return !served || served.meta?.singleFile === singleFileMeta.singleFile;
}

const PROJECT_FLAGS = ['--project', '--name', '-n'];
const SCOPE_FLAGS = ['--scope', '--team', '-S', '-T'];

/**
 * The invoking command's arguments without `flags`, so a suggested retry
 * deploys the same way (`--prod` stays a production deploy). Suggestions are
 * printed and written to JSON, so `stripSensitiveAuthArgs` drops tokens and
 * Environment Variable values.
 */
function rawArgsWithout(client: Client, flags: readonly string[]): string[] {
  const args = stripSensitiveAuthArgs(client.argv.slice(2));
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (flags.includes(normalizeFlagName(arg))) {
      if (!arg.includes('=')) i++;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}

/** The arguments from `rawArgsWithout`, quoted for a shell. */
function argsWithout(client: Client, flags: readonly string[]): string {
  return rawArgsWithout(client, flags).map(quoteArg).join(' ');
}

function retryWithProject(client: Client, project: string): string {
  return `${packageName} ${argsWithout(client, PROJECT_FLAGS)} --project ${project}`;
}

/**
 * The flags that make a follow-up command (a retry, a promotion) deploy to the
 * project this deploy resolved: its ID, and its team unless `--scope` already
 * names it. Without them the follow-up resolves again, by the file's name when
 * `--name` chose the project, and can reach a different project. An ID never
 * creates a project, so a follow-up run elsewhere fails instead.
 */
export function singleFileTargetArgs(
  client: Client,
  link: ProjectLinked
): string {
  const { org, project } = link;
  const scope =
    !detectExplicitScope(client) &&
    org.type === 'team' &&
    org.slug &&
    !isOwnerLookupUnavailableLink(link)
      ? ` --scope ${quoteArg(org.slug)}`
      : '';
  return ` --project ${quoteArg(project.id)}${scope}`;
}

/**
 * Sets the team a name is looked up and created in, the way `--scope` does at
 * startup: `--scope`, else `VERCEL_ORG_ID` (even without `VERCEL_PROJECT_ID`),
 * else the saved team, else the account's default team. A token clears the
 * saved team, so without the default an existing project would be missed.
 *
 * Agent runs that can't prompt never use the saved or default team: the
 * client chooses theirs (an app token's team, `VERCEL_ORG_ID`, the link's team,
 * or the only team) and stops with `missing_scope` when it can't tell.
 */
async function applyNameScope(client: Client): Promise<void> {
  if (detectExplicitScope(client)) return;
  if (client.ignoresSavedTeam) {
    await client.resolveCurrentTeam();
    return;
  }
  const envOrgId = getPlatformEnv('ORG_ID');
  if (envOrgId) {
    client.config.currentTeam = envOrgId.startsWith('team_')
      ? envOrgId
      : undefined;
    return;
  }
  if (client.config.currentTeam) return;
  try {
    // Applies a default team (or an app token's team) when none is saved.
    await getScope(client);
  } catch (err: unknown) {
    // A project token can't read its owner and keeps the token's own scope.
    output.debug(`Using the token's scope for single-file deploys: ${err}`);
  }
}

interface RecoveryStep {
  command: string;
  /** For agents, in JSON. */
  when: string;
  /** For people, before the command: `To deploy to another project`. */
  instruction: string;
}

interface SingleFileFailure {
  status: 'error' | 'action_required';
  reason: string;
  /** The failed action and its cause. */
  headline: string;
  /** What the headline can't hold. */
  detail?: string;
  /** Set when only a person may choose the next step, such as a takeover. */
  userActionRequired?: boolean;
  /** At most two, likeliest first. */
  next?: RecoveryStep[];
}

function fail(
  client: Client,
  asJson: boolean,
  { headline, detail, next = [], ...failure }: SingleFileFailure,
  exitCode: number
): number {
  if (asJson) {
    // The shared writers record the reason in telemetry and add the CLI
    // version and invocation ID. The caller still returns its own exit code.
    const { status, ...rest } = failure;
    const payload = {
      ...rest,
      message: detail ? `${headline} ${detail}` : headline,
      ...(next.length > 0 && {
        next: next.map(({ command, when }) => ({ command, when })),
      }),
    };
    if (status === AGENT_STATUS.ERROR) {
      writeAgentError(client, { ...payload, status });
    } else {
      writeTrackedActionRequired(client, { ...payload, status });
    }
  } else {
    output.fatal(detail ? `${headline}\n${detail}` : headline);
    for (const { instruction, command } of next) {
      output.print(`\n  ${instruction}:\n    ${command}\n`);
    }
  }
  return exitCode;
}

interface ResolveSingleFileProjectOptions {
  /** `--project`: deploys to that project, creating it when missing. */
  project?: string;
  /** Deprecated `--name`: replaces the file name, never the env vars. */
  name?: string;
  dryRun: boolean;
  /** Production deploys replace what a project serves, not just add a preview. */
  production?: boolean;
  asJson: boolean;
  v0?: boolean;
  expiration?: ProjectExpirationTimeframe;
  /**
   * Runs right before a project is created, like `setupAndLink`'s hook of the
   * same name. A returned exit code stops the deploy with nothing created.
   */
  beforeCreateProject?: () => number | undefined;
}

/**
 * Resolves the project for a single-file deployment, which a `.vercel` link
 * never chooses and which writes none, highest first:
 *
 * 1. `--project`, looked up like any explicit project and created as a static
 *    project when missing.
 * 2. `VERCEL_PROJECT_ID`, with its `VERCEL_ORG_ID`.
 * 3. A name from the file, which reuses an existing project only when it is
 *    static, so a file can't replace an app that happens to share its name.
 *
 * Names resolve in the team from `applyNameScope`.
 */
export async function resolveSingleFileProject(
  client: Client,
  file: string,
  opts: ResolveSingleFileProjectOptions
): Promise<ProjectLinked | number> {
  const { asJson } = opts;
  const lookup = (projectName?: string) =>
    getLinkedProject(client, {
      cwd: dirname(file),
      ignoreLocalLink: true,
      projectName,
      projectNameIsExplicit: Boolean(projectName),
      scopeIsExplicit: detectExplicitScope(client),
      allowOwnerLookupFallback: true,
    });

  // `--project "$PROJECT"` with the variable unset must not fall back to the
  // file name and deploy somewhere else.
  for (const [flag, value] of [
    ['--project', opts.project],
    ['--name', opts.name],
  ] as const) {
    if (value !== undefined && !value.trim()) {
      return fail(
        client,
        asJson,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.MISSING_VALUE,
          headline: `Can't deploy ${basename(file)}. ${flag} is empty; pass a project name or leave it out.`,
          next: [chooseProject(client)],
        },
        2
      );
    }
  }

  if (opts.project !== undefined) {
    const name = opts.project;
    await applyNameScope(client);
    const link = await lookup(name);
    if (link.status !== 'not_linked') return toResult(link);
    // A project ID cannot name a new project, so a missing one is a mistake.
    if (name.startsWith('prj_')) {
      await printProjectNotFoundError(
        client,
        name,
        rawArgsWithout(client, [...PROJECT_FLAGS, ...SCOPE_FLAGS]),
        link.orgId
      );
      return 1;
    }
    return await createSingleFileProject(client, name, link.orgId, {
      ...opts,
      relookup: async () => {
        const found = await lookup(name);
        return found.status === 'not_linked' ? null : toResult(found);
      },
    });
  }

  // `VERCEL_PROJECT_ID` chooses the project (and fails without its
  // `VERCEL_ORG_ID`). `VERCEL_ORG_ID` alone only chooses the team, so the file
  // name still names the project, in that team (see `applyNameScope`).
  if (getPlatformEnv('PROJECT_ID')) {
    return toResult(await lookup());
  }

  const name = opts.name ?? getSingleFileProjectName(file);
  if (!name) {
    return fail(
      client,
      asJson,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.MISSING_PROJECT,
        headline: `Can't deploy ${basename(file)} without --project.`,
        detail: 'Its name has no letters or digits to name a project with.',
        next: [chooseProject(client)],
      },
      2
    );
  }

  const reuseStatic = async (
    link: ProjectLinkResultWithOrgId
  ): Promise<ProjectLinked | number> => {
    if (link.status !== 'linked') return toResult(link);
    if (isStaticProject(link.project)) return link;
    return await confirmAppProject(client, file, link, opts);
  };
  await applyNameScope(client);
  const link = await lookup(name);
  if (link.status !== 'not_linked') return await reuseStatic(link);
  return await createSingleFileProject(client, name, link.orgId, {
    ...opts,
    relookup: async () => {
      const found = await lookup(name);
      return found.status === 'not_linked' ? null : await reuseStatic(found);
    },
  });
}

function toResult(link: ProjectLinkResultWithOrgId): ProjectLinked | number {
  if (link.status === 'linked') return link;
  return link.status === 'error' ? link.exitCode : 1;
}

function chooseProject(client: Client): RecoveryStep {
  return {
    command: retryWithProject(client, '<name>'),
    when: 'Deploy to another project (replace <name>)',
    instruction: 'To deploy to another project',
  };
}

/**
 * Picking which existing app a file replaces is a choice, not a
 * confirmation, so `--yes` does not answer it: only a person at a terminal can.
 * `--dry` never asks, and fails the way the deploy it previews would. Without
 * a terminal, the safe choice is suggested first and the takeover is marked as
 * needing a person, so an agent never runs it on its own.
 */
async function confirmAppProject(
  client: Client,
  file: string,
  link: ProjectLinked,
  { asJson, dryRun, production }: ResolveSingleFileProjectOptions
): Promise<ProjectLinked | number> {
  const { project } = link;
  const fileName = basename(file);
  const existing = `Project ${project.name} already exists and isn't a static project.`;
  const takeover = production
    ? `replaces the production deployment of ${project.name} with ${fileName}`
    : `deploys ${fileName} to ${project.name}, an existing app`;
  if (canPrompt(client) && !dryRun) {
    // The question already says a preview deploys the file to the app.
    const consequence = production ? ` This ${takeover}.` : '';
    if (
      await client.input.confirm(
        `${existing} Deploy ${fileName} to it?${consequence}`,
        false
      )
    ) {
      return link;
    }
    output.print(
      `Canceled. Pass --project <name> to deploy ${fileName} to another project.\n`
    );
    return 130;
  }
  const where = dryRun
    ? ''
    : client.nonInteractive
      ? ' in non-interactive mode'
      : " when there's no terminal to ask in";
  return fail(
    client,
    asJson,
    {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.MISSING_PROJECT,
      headline: `Can't deploy ${fileName} without --project${where}.`,
      detail: existing,
      userActionRequired: true,
      next: [
        chooseProject(client),
        {
          command: retryWithProject(client, quoteArg(project.name)),
          when: `Only after a human approves: ${takeover}`,
          instruction: production
            ? `To replace the production deployment of ${project.name} with ${fileName}`
            : `To deploy ${fileName} to ${project.name} anyway`,
        },
      ],
    },
    2
  );
}

async function createSingleFileProject(
  client: Client,
  name: string,
  orgId: string | undefined,
  opts: ResolveSingleFileProjectOptions & {
    /**
     * Looks the project up again after a concurrent deployment created it;
     * `null` when it still isn't found.
     */
    relookup: () => Promise<ProjectLinked | number | null>;
  }
): Promise<ProjectLinked | number> {
  if (!isValidProjectName(name)) {
    return fail(
      client,
      opts.asJson,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        headline: `Can't create project ${name}.`,
        detail: PROJECT_NAME_RULES,
        next: [chooseProject(client)],
      },
      2
    );
  }

  let org: Org | null;
  if (orgId) {
    org = await getOrgById(client, orgId);
  } else {
    const { team, user } = await getScope(client);
    org = resolveOrg(team, user).org;
  }
  if (!org) {
    return fail(
      client,
      opts.asJson,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.NOT_FOUND,
        headline: `Can't create project ${name}. Its team was not found.`,
      },
      1
    );
  }

  // A preview creates nothing; it shows the settings the new project would get.
  if (opts.dryRun) {
    const project: Project = {
      ...singleFileProjectSettings,
      id: '',
      name,
      accountId: org.id,
      createdAt: 0,
      updatedAt: 0,
    };
    return { status: 'linked', org, project };
  }

  const refusedExitCode = opts.beforeCreateProject?.();
  if (refusedExitCode !== undefined) return refusedExitCode;

  client.config.currentTeam = org.type === 'team' ? org.id : undefined;
  let project: Project;
  try {
    project = await createProject(client, {
      ...singleFileProjectSettings,
      name,
      v0: opts.v0,
      expiration: opts.expiration,
    });
  } catch (err: unknown) {
    if (isAPIError(err) && err.status === 409) {
      const found = await opts.relookup();
      if (found !== null) return found;
      return fail(
        client,
        opts.asJson,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.CONFLICT,
          headline: `Can't create project ${name}. It already exists in ${org.slug}, but this account can't access it.`,
          next: [chooseProject(client)],
        },
        1
      );
    }
    if (isAPIError(err) && err.code === 'too_many_projects') {
      output.prettyError(err);
    } else {
      printError(err);
    }
    return 1;
  }

  output.print('\n');
  printAlignedLabel('Created', `${org.slug}/${project.name}`, { gutter: '✓' });
  output.print('\n');
  return { status: 'linked', org, project };
}
