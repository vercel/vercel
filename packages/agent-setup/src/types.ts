import type { KeychainItem } from './keychain';
import type { Model, TopModel } from './models';

export interface SetupContext {
  apiKey: string;
  tokenPass?: boolean;
  home: string;
  useKeychain?: boolean;
  overrides?: Record<string, string>;
  shellRcOverride?: string;
  baseUrlOverride?: string;
  topModels?: TopModel[];
  gatewayModels?: Model[];
  /** The Keychain item shell exports read in Keychain mode; the CLI's by default. */
  keychain?: KeychainItem;
  /**
   * In Keychain mode, agents that can run a command for their key (Claude Code's `apiKeyHelper`, Codex's provider
   * `auth`) read it from the Keychain themselves, so it works however they're started, not only from a shell that
   * loaded the rc.
   */
  keychainCommands?: boolean;
  /** In Keychain mode, the shell rc reads each item once into a variable the exports copy, instead of once per export. */
  cachedKeychainReads?: boolean;
  /**
   * Marker names of export blocks other tools put in the shell rc (`# >>> name >>>` to `# <<< name <<<`). One that
   * exports a variable this setup writes or retires is taken out, so its copy can't outrank this setup's.
   */
  legacyEnvBlocks?: string[];
}

export type FileFormat = 'json' | 'toml' | 'yaml' | 'shell' | 'text';

/** What a change is for: an agent's gateway settings, an MCP server entry, or the shell environment block. */
export type ChangeKind = 'gateway' | 'mcp' | 'environment';

export interface FileChange {
  path: string;
  label: string;
  format: FileFormat;
  mode?: number;
  /** Defaults to 'gateway' for agent plans. */
  kind?: ChangeKind;
  /** The file's next contents; null only for a file that doesn't exist and shouldn't be created. */
  transform(current: string | null): string | null;
  /** What the person should know about this change that depends on the file's current contents. */
  notes?(current: string | null): string[];
}

export interface EnvExport {
  name: string;
  value: string;
  plain?: boolean; // non-secret: exported literally even in Keychain mode
}

export interface AgentPlan {
  fileChanges: FileChange[];
  envExports: EnvExport[];
  /** Variables an earlier setup exported from the managed block that this agent no longer reads from there: taken out
   * rather than carried forward, since one left behind can outrank the new setup. */
  retiredEnv?: string[];
  notes: string[];
  actionRequired?: boolean;
}

export interface SessionMigrationContext {
  home: string;
}

export interface SessionMigrationResult {
  copied: number;
  skipped: number;
  errors?: string[];
}

export interface SessionMigrationPlan {
  label: string;
  itemCount: number;
  totalBytes: number;
  sourceRoots: string[];
  destinationRoots: string[];
  prompt: string[];
  apply(): Promise<SessionMigrationResult>;
}

/**
 * Context available before a key exists or any setup question has been asked —
 * warnings run first so the user can bail before the key interview.
 */
export interface WarningContext {
  home: string;
  overrides?: Record<string, string>;
}

export interface AgentWarning {
  code: string;
  impact: string;
  why: string[];
  undo: string;
  confirm: string;
}

export interface CodingAgent {
  id: string;
  displayName: string;
  experimental?: boolean;
  /** Its page in the AI Gateway docs, for hosts to link when the plan can't finish the job. */
  docsUrl: string;
  /** The plan alone doesn't finish the setup: its notes walk the person through steps inside the agent. */
  manualSetup?: boolean;
  needsTopModels?: boolean;
  needsModelCatalogue?: boolean;
  honorsBaseUrl?: boolean;
  detect(home: string): Promise<boolean>;
  configPath(ctx: SetupContext): string;
  buildPlan(ctx: SetupContext): AgentPlan;
  warnings?(ctx: WarningContext): Promise<AgentWarning[]>;
  sessionMigration?: {
    /** What moves, as its plan labels it (e.g. "Codex Desktop sessions"), so hosts can name it without a plan. */
    label: string;
    plan(ctx: SessionMigrationContext): Promise<SessionMigrationPlan | null>;
  };
  /** How the agent goes on AI Gateway Local (proxy mode). See `planProxy`. */
  proxy?: ProxySupport;
}

/** What a proxy plan gets: the proxy's root, the agent's local token, and the home its files are in. */
export interface ProxyPlanInput {
  home: string;
  /** The proxy's root, `http://127.0.0.1:<port>`, with no route. */
  baseUrl: string;
  /** The agent's local token, `vgl_<agent>_…`. */
  token: string;
  topModels?: TopModel[];
  gatewayModels?: Model[];
  /**
   * AI Gateway Local's installed program, `<state dir>/bin/ai-gateway-local`, for an agent whose settings run it
   * (Claude Desktop gets its token from `ai-gateway-local token claude-desktop`). Its plan refuses without it.
   */
  binary?: string;
}

/** What every agent's support for AI Gateway Local says, whichever its kind. */
interface ProxySupportBase {
  /** Path under the proxy root for this agent's base URL ('' for the root). */
  route: string;
  /** Every file a proxy plan may create or change. From `home` alone, never process.env. Complete; none for 'steps'. */
  files(home: string): string[];
  /** Variables that send the agent's settings elsewhere, and the place they are without them. */
  relocatedBy?: Array<{ env: string; dir(home: string): string }>;
}

/** A move is settings files only: the files it writes and how, and where they point after. */
export interface ProxyFilesSupport extends ProxySupportBase {
  kind: 'files';
  /** Why the required local capabilities are unavailable on this installation. */
  unavailableReason?(): string | undefined;
  /** The file changes. Transforms throw ProxyRefusalError for a setup a move would not take effect in. */
  plan(input: ProxyPlanInput): FileChange[];
  /** The model base URL the files point at, from their parsed contents in `files(home)` order. */
  endpoint(docs: unknown[]): string | undefined;
  /**
   * For an agent that writes its own settings in ordinary use: the file at `path` as it is now (`now`), with only
   * the move's change put back as `before` has it (`before` is null when the move created the file). Null when
   * nothing else is left in a file the move created, so the caller deletes it. Undefined when the move's change is
   * not there as the move left it, or the file is not one this applies to: that is an edit, and the caller treats it
   * as one. `afterSha256`, the SHA-256 (hex) of the file as the move wrote it, limits it to that move's change:
   * without it, any change a move would make counts, a later move's included. `revertReceipt` uses it for a file a
   * move wrote that changed since, with the receipt entry's `afterSha256`.
   */
  unmove?(
    path: string,
    before: string | null,
    now: string,
    afterSha256?: string
  ): string | null | undefined;
}

/** Files can't do it: what the person does instead. */
export interface ProxyStepsSupport extends ProxySupportBase {
  kind: 'steps';
  /** What to do, naming variables and settings, never holding the token. */
  steps(input: { baseUrl: string }): string[];
  /** Variables the setup needs. `shared`: other agents read the same name. */
  env?: Array<{ name: string; secret: boolean; shared: boolean }>;
}

/** One agent's support for AI Gateway Local: the files a move writes and how, or the steps a person takes. */
export type ProxySupport = ProxyFilesSupport | ProxyStepsSupport;
