import { frameworkList, type Framework } from '@vercel/frameworks';
import type { Project } from '@vercel-internals/types';
import { remoteText } from '../../util/output/remote-text';
import { formatSandboxRegionList } from '../../util/projects/sandbox-config';

const OTHER_FRAMEWORK_SLUG = 'other';
const MAX_SETTING_LENGTH = 256;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const IGNORE_COMMAND_KEY = 'commandForIgnoringBuildStep';

export const frameworkSlugs = frameworkList.map(
  framework => framework.slug ?? OTHER_FRAMEWORK_SLUG
);

export const buildSettingDefinitions = [
  {
    key: 'buildCommand',
    flag: '--build-command',
    autoDetect: 'build-command',
    label: 'Build Command',
  },
  {
    key: 'devCommand',
    flag: '--dev-command',
    autoDetect: 'dev-command',
    label: 'Dev Command',
  },
  {
    key: 'installCommand',
    flag: '--install-command',
    autoDetect: 'install-command',
    label: 'Install Command',
  },
  {
    key: 'outputDirectory',
    flag: '--output-directory',
    autoDetect: 'output-directory',
    label: 'Output Directory',
  },
  {
    key: 'rootDirectory',
    flag: '--root-directory',
    autoDetect: 'root-directory',
    label: 'Root Directory',
  },
  {
    key: 'commandForIgnoringBuildStep',
    flag: '--ignore-command',
    autoDetect: 'ignore-command',
    label: 'Ignore Command',
  },
] as const;

export type BuildSettingDefinition = (typeof buildSettingDefinitions)[number];
export type BuildSettingKey = BuildSettingDefinition['key'];
export type AutoDetectSetting = BuildSettingDefinition['autoDetect'];
export type SandboxSettingKey = 'sandboxRegion' | 'sandboxFailoverRegions';
export type ProjectSettingKey =
  | 'framework'
  | BuildSettingKey
  | SandboxSettingKey;
export type ProjectSettingValue = string | string[] | null;

export interface ProjectSettingsUpdate {
  framework?: string | null;
  buildCommand?: string | null;
  devCommand?: string | null;
  installCommand?: string | null;
  outputDirectory?: string | null;
  rootDirectory?: string | null;
  commandForIgnoringBuildStep?: string | null;
  sandboxRegion?: string | null;
  sandboxFailoverRegions?: string[] | null;
}

export const settingOrder: readonly ProjectSettingKey[] = [
  'framework',
  ...buildSettingDefinitions.map(setting => setting.key),
  'sandboxRegion',
  'sandboxFailoverRegions',
];

export const autoDetectSettings = buildSettingDefinitions.map(
  setting => setting.autoDetect
);

export const settingLabels: Record<ProjectSettingKey, string> = {
  framework: 'Framework',
  ...(Object.fromEntries(
    buildSettingDefinitions.map(setting => [setting.key, setting.label])
  ) as Record<BuildSettingKey, string>),
  sandboxRegion: 'Sandbox Region',
  sandboxFailoverRegions: 'Failover',
};

export function isSandboxSettingKey(
  key: ProjectSettingKey
): key is SandboxSettingKey {
  return key === 'sandboxRegion' || key === 'sandboxFailoverRegions';
}

export function resolveFramework(input: string): Framework | undefined {
  const slug = input.trim().toLowerCase();
  return frameworkList.find(
    framework => (framework.slug ?? OTHER_FRAMEWORK_SLUG) === slug
  );
}

function formatFramework(slug: string | null): string {
  const framework = frameworkList.find(item => item.slug === slug);
  if (!framework) {
    return slug ?? OTHER_FRAMEWORK_SLUG;
  }
  return `${framework.name} (${framework.slug ?? OTHER_FRAMEWORK_SLUG})`;
}

export function formatSettingValue(
  key: ProjectSettingKey,
  value: ProjectSettingValue
): string {
  if (key === 'sandboxRegion') {
    return typeof value === 'string' ? value : 'Auto';
  }
  if (key === 'sandboxFailoverRegions') {
    return formatSandboxRegionList(Array.isArray(value) ? value : []);
  }
  if (key === 'framework') {
    return formatFramework(typeof value === 'string' ? value : null);
  }
  if (value === null) {
    return 'Auto';
  }
  return value === '' ? '""' : String(value);
}

export function getCurrentSetting(
  project: Project,
  key: ProjectSettingKey
): ProjectSettingValue {
  if (key === 'sandboxRegion') {
    return project.sandbox?.region ?? null;
  }
  if (key === 'sandboxFailoverRegions') {
    return project.sandbox?.failoverRegions ?? null;
  }
  const value = project[key] ?? null;
  // The dashboard and the build read an empty Ignore Command as unset.
  return key === IGNORE_COMMAND_KEY && value === '' ? null : value;
}

export function isSameSettingValue(
  a: ProjectSettingValue,
  b: ProjectSettingValue
): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const left = Array.isArray(a) ? a : [];
    const right = Array.isArray(b) ? b : [];
    return (
      left.length === right.length &&
      left.every((value, index) => value === right[index])
    );
  }
  return a === b;
}

export function hasSetting(
  settings: ProjectSettingsUpdate,
  key: ProjectSettingKey
): boolean {
  return Object.prototype.hasOwnProperty.call(settings, key);
}

export function validateSettingValue(
  definition: BuildSettingDefinition,
  value: string
): string | undefined {
  if (definition.key === IGNORE_COMMAND_KEY && value.trim() === '') {
    return `${definition.label} can't be empty. Use --auto-detect ${definition.autoDetect} to reset it.`;
  }
  if (value.length > MAX_SETTING_LENGTH) {
    return `${definition.label} must be ${MAX_SETTING_LENGTH} characters or fewer.`;
  }
  if (CONTROL_CHARACTERS.test(value)) {
    return `${definition.label} can't contain control characters.`;
  }
}

export function parseAutoDetectSettings(inputs: string[]): string[] {
  return inputs.flatMap(input => input.split(',')).map(input => input.trim());
}

export const PRODUCTION_BRANCH_KEY = 'productionBranch';
export const PRODUCTION_BRANCH_LABEL = 'Production Branch';
/** The limit of the `branch` field of `PATCH /v9/projects/:id/branch`. */
const MAX_PRODUCTION_BRANCH_LENGTH = 250;

export type ProductionBranchParseResult =
  | { ok: true; value: string }
  | { ok: false; message: string };

/**
 * Characters that a Git branch name can't hold, or that change how text
 * shows: whitespace, the control and format characters that `remoteText()`
 * removes, and `~ ^ : ? * [ \`.
 */
const INVALID_BRANCH_CHARACTERS =
  /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff~^:?*[\\]/;

/**
 * A subset of the rules of `git check-ref-format`. The checks are one
 * character class and string searches, so the time is linear.
 */
export function isValidGitBranchName(name: string): boolean {
  return !(
    INVALID_BRANCH_CHARACTERS.test(name) ||
    name.includes('..') ||
    name.includes('@{') ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock')
  );
}

/** The API trims the branch name too, so the trimmed name is the value. */
export function parseProductionBranch(
  input: string
): ProductionBranchParseResult {
  const value = input.trim();
  if (value === '') {
    return { ok: false, message: `${PRODUCTION_BRANCH_LABEL} can't be empty.` };
  }
  if (value.length > MAX_PRODUCTION_BRANCH_LENGTH) {
    return {
      ok: false,
      message: `${PRODUCTION_BRANCH_LABEL} must be ${MAX_PRODUCTION_BRANCH_LENGTH} characters or fewer.`,
    };
  }
  if (!isValidGitBranchName(value)) {
    return {
      ok: false,
      message: `${PRODUCTION_BRANCH_LABEL} must be a valid Git branch name, with no spaces or invisible characters.`,
    };
  }
  return { ok: true, value };
}

/** `null` when the project has no Git repository or no Production Branch. */
export function getProductionBranch(project: Project): string | null {
  return project.link?.productionBranch ?? null;
}

/** The branch name comes from the API, so it is remote text. */
export function formatProductionBranch(branch: string | null): string {
  return branch === null ? 'None' : remoteText(branch);
}

/** Shape only. The API owns which majors exist, so new majors need no CLI change. */
export const NODE_VERSION_PATTERN = /^\d+\.x$/;
const FUNCTION_CPU_TIERS = [
  'standard_legacy',
  'standard',
  'performance',
  'performance_xl',
] as const;
const BUILD_MACHINE_TYPES = [
  'basic',
  'standard',
  'enhanced',
  'turbo',
  'elastic',
] as const;
export type AdvancedValue = string | boolean;
/** `null` asks the API to inherit the team setting. */
export type AdvancedSettingValue = AdvancedValue | null;
export type PatchBody = Record<string, unknown>;
export type AdvancedParseResult =
  | { ok: true; value: AdvancedValue }
  | { ok: false; message: string };

export interface AdvancedProjectFields {
  resourceConfig?: {
    [key: string]: unknown;
    fluid?: boolean;
    functionDefaultMemoryType?: string;
    elasticConcurrencyEnabled?: boolean;
    buildMachineType?: string;
    buildMachineSelection?: string;
  } | null;
  sandbox?: { region?: string; failoverRegions?: string[] } | null;
  gitComments?: { onPullRequest?: boolean; onCommit?: boolean } | null;
  gitProviderOptions?: {
    createDeployments?: 'enabled' | 'disabled';
    disableRepositoryDispatchEvents?: boolean;
    requireVerifiedCommits?: boolean | null;
    gitCommitStatus?: boolean;
  } | null;
}

export function getAdvancedFields(project: Project): AdvancedProjectFields {
  return project as Project & AdvancedProjectFields;
}

type AdvancedResourceConfigKey =
  | 'fluid'
  | 'functionDefaultMemoryType'
  | 'elasticConcurrencyEnabled'
  | 'buildMachineType';

type GitProviderOptionKey =
  | 'createDeployments'
  | 'disableRepositoryDispatchEvents'
  | 'requireVerifiedCommits'
  | 'gitCommitStatus';

export type AdvancedSettingDefinition = {
  key: string;
  flag: string;
  label: string;
  requiresPaidPlan?: (value: AdvancedSettingValue) => boolean;
} & (
  | {
      kind: 'toggle';
      /** Option that sends `null` so the project inherits the team setting. */
      inheritFlag?: `--${string}`;
      /** Maps the stored API value to on (`true`), off, or the team setting (`null`). */
      fromApi?: (raw: unknown) => boolean | null | undefined;
      /** Maps on, off, or `null` to the value the API stores. */
      toApi?: (value: boolean | null) => unknown;
    }
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'pattern'; pattern: RegExp; format: string }
) &
  (
    | { target: 'resourceConfig'; field: AdvancedResourceConfigKey }
    | {
        target: 'project';
        field: 'nodeVersion' | 'sourceFilesOutsideRootDirectory';
      }
    | { target: 'gitProviderOptions'; field: GitProviderOptionKey }
    | { target: 'gitComments'; field: 'onPullRequest' }
  );

export interface ProvidedAdvancedSetting {
  definition: AdvancedSettingDefinition;
  value: AdvancedSettingValue;
}

export interface AdvancedPreviewRow {
  key: string;
  label: string;
  previous: string;
  next: string;
  changed: boolean;
}

function parseEnumValue(
  label: string,
  raw: string,
  allowed: readonly string[]
): AdvancedParseResult {
  if (allowed.includes(raw)) {
    return { ok: true, value: raw };
  }
  return {
    ok: false,
    message: `${label} must be one of: ${allowed.join(', ')}.`,
  };
}

function displayOnOff(value: AdvancedValue | null | undefined): string {
  return value === true ? 'on' : value === false ? 'off' : 'Auto';
}

function displayValue(value: AdvancedValue | null | undefined): string {
  return value === null || value === undefined ? 'Auto' : String(value);
}

/** Toggles are `--x` / `--no-x` presence flags, so only choices parse here. */
export function parseAdvanced(
  definition: Exclude<AdvancedSettingDefinition, { kind: 'toggle' }>,
  raw: string
): AdvancedParseResult {
  if (definition.kind === 'pattern') {
    if (definition.pattern.test(raw)) {
      return { ok: true, value: raw };
    }
    return {
      ok: false,
      message: `${definition.label} must look like ${definition.format}.`,
    };
  }
  return parseEnumValue(definition.label, raw, definition.values);
}

export function readAdvanced(
  definition: AdvancedSettingDefinition,
  project: Project
): AdvancedSettingValue | undefined {
  const raw = readAdvancedRaw(definition, project);
  if (definition.kind === 'toggle' && definition.fromApi) {
    return definition.fromApi(raw);
  }
  return raw as AdvancedSettingValue | undefined;
}

function readAdvancedRaw(
  definition: AdvancedSettingDefinition,
  project: Project
): unknown {
  const fields = getAdvancedFields(project);
  switch (definition.target) {
    case 'resourceConfig':
      if (
        definition.field === 'buildMachineType' &&
        fields.resourceConfig?.buildMachineSelection === 'elastic'
      ) {
        return 'elastic';
      }
      return fields.resourceConfig?.[definition.field];
    case 'project':
      return project[definition.field];
    case 'gitProviderOptions':
      return fields.gitProviderOptions?.[definition.field];
    case 'gitComments':
      return fields.gitComments?.[definition.field];
  }
}

export function displayAdvanced(
  definition: AdvancedSettingDefinition,
  value: AdvancedSettingValue | undefined
): string {
  if (definition.kind !== 'toggle') {
    return displayValue(value);
  }
  if (value === null && definition.inheritFlag) {
    return 'Team default';
  }
  return displayOnOff(value);
}

export const advancedSettingDefinitions: readonly AdvancedSettingDefinition[] =
  [
    {
      key: 'sourceFilesOutsideRootDirectory',
      flag: '--source-files-outside-root-directory',
      label: 'Source Files Outside Root Directory',
      kind: 'toggle',
      target: 'project',
      field: 'sourceFilesOutsideRootDirectory',
      // An unset value means on.
      fromApi: raw => raw !== false,
    },
    {
      key: 'fluid',
      flag: '--fluid-compute',
      label: 'Fluid Compute',
      kind: 'toggle',
      target: 'resourceConfig',
      field: 'fluid',
    },
    {
      key: 'functionDefaultMemoryType',
      flag: '--function-cpu',
      label: 'Function CPU',
      kind: 'enum',
      values: FUNCTION_CPU_TIERS,
      target: 'resourceConfig',
      field: 'functionDefaultMemoryType',
      requiresPaidPlan: () => true,
    },
    {
      key: 'buildMachineType',
      flag: '--build-machine',
      label: 'Build Machine',
      kind: 'enum',
      values: BUILD_MACHINE_TYPES,
      target: 'resourceConfig',
      field: 'buildMachineType',
      requiresPaidPlan: () => true,
    },
    {
      key: 'elasticConcurrencyEnabled',
      flag: '--elastic-concurrency',
      label: 'Elastic Concurrency',
      kind: 'toggle',
      target: 'resourceConfig',
      field: 'elasticConcurrencyEnabled',
      requiresPaidPlan: value => value === true,
    },
    {
      key: 'nodeVersion',
      flag: '--node-version',
      label: 'Node.js Version',
      kind: 'pattern',
      pattern: NODE_VERSION_PATTERN,
      format: '"<major>.x", for example "24.x"',
      target: 'project',
      field: 'nodeVersion',
    },
    {
      key: 'gitCommitStatus',
      flag: '--git-commit-status',
      label: 'Git Commit Status',
      kind: 'toggle',
      target: 'gitProviderOptions',
      field: 'gitCommitStatus',
      fromApi: raw => raw !== false,
    },
    {
      key: 'gitPullRequestComments',
      flag: '--git-pr-comments',
      label: 'Pull Request Comments',
      kind: 'toggle',
      target: 'gitComments',
      field: 'onPullRequest',
      fromApi: raw => raw !== false,
    },
    {
      key: 'githubDeploymentEvents',
      flag: '--github-deployment-events',
      label: 'GitHub Deployment Events',
      kind: 'toggle',
      target: 'gitProviderOptions',
      field: 'createDeployments',
      fromApi: raw => raw !== 'disabled',
      toApi: value => (value ? 'enabled' : 'disabled'),
    },
    {
      key: 'requireVerifiedCommits',
      flag: '--require-verified-commits',
      label: 'Require Verified Commits',
      kind: 'toggle',
      inheritFlag: '--inherit-verified-commits',
      target: 'gitProviderOptions',
      field: 'requireVerifiedCommits',
      fromApi: raw => (typeof raw === 'boolean' ? raw : null),
    },
    {
      key: 'repositoryDispatchEvents',
      flag: '--repository-dispatch-events',
      label: 'Repository Dispatch Events',
      kind: 'toggle',
      target: 'gitProviderOptions',
      field: 'disableRepositoryDispatchEvents',
      fromApi: raw => (typeof raw === 'boolean' ? !raw : undefined),
      toApi: value => !value,
    },
  ];
