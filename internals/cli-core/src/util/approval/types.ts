import type { DeprecatedOptionWarning } from '../renamed-option';

/**
 * How much a command can lose or cost: its consent tier, declared as
 * `consequence` in `command.ts`. Ordinary commands declare nothing and never
 * ask.
 *
 * - `destructive`: data loss, access changes, many resources. A terminal asks
 *   y/N.
 * - `severe`: irreversible loss of a project, team, store, or all of a
 *   resource's data. A terminal asks for the name, the preview says it can't be
 *   undone, and approving without a terminal also needs an explicit team.
 * - `purchase`: starts, changes, renews, or cancels a charge. It's approved
 *   with the price, and without a terminal also needs an explicit team.
 */
export type Consequence = 'destructive' | 'severe' | 'purchase';

/**
 * The team a preview names. A function is called only for a person's preview,
 * so an agent's run never resolves the team just to describe it.
 */
export type ApprovalTeam = string | (() => Promise<string>);

interface TargetDetails {
  /** What it acts on, as people call it: `project`, `Blob store`, `team`. */
  noun: string;
  /**
   * The noun in a preview label, when that isn't the noun with its first
   * letter capitalized: `Environment Variable` for `environment variable`.
   */
  label?: string;
  /**
   * What `--confirm-name` must match: exactly what the command acts on. A
   * command that acts on several things passes each name, and the approval
   * repeats `--confirm-name` once for each. `noun` is then the counted phrase
   * (`2 deployments and 1 project`), and `team` is shown on its own row.
   */
  target: string | string[];
  /**
   * What the target is called when it isn't a name: `ID` for a Blob store,
   * `slug` for a feature flag, `hash` for an SDK Key. `--confirm-name` then
   * matches that.
   */
  identifier?: string;
  /** The owner shown before the target, like `acme` in `acme/acme-web`. */
  team?: ApprovalTeam;
  /** What happens, one sentence each. */
  effects: string[];
  /**
   * Short CLI-authored summary used in `next[].when` instead of joining
   * `effects`. Use this when `effects` contains sanitized remote strings so
   * `next[].when` carries no author-controlled text.
   */
  summary?: string;
  /**
   * A digest of what the command would act on (`effectsDigest`). Agents must
   * pass it back with `--effects-digest`, so an approval can't cover changes
   * made after the preview. Everyone else may.
   */
  digest?: string;
}

export interface DeleteDetails extends TargetDetails {
  kind: 'delete';
}

/**
 * Takes an entry out of the resource that holds it, like an environment
 * variable out of a project. The guide's `remove`, where `delete` destroys a
 * resource.
 */
export interface RemoveDetails extends TargetDetails {
  kind: 'remove';
}

/**
 * Deletes every item in a container and keeps the container, like the blobs
 * in a Blob store. The guide's `empty`.
 */
export interface EmptyDetails extends TargetDetails {
  kind: 'empty';
}

/**
 * Invalidates a credential, like an SDK Key. The guide's `revoke`.
 */
export interface RevokeDetails extends TargetDetails {
  kind: 'revoke';
}

/**
 * Takes a resource out of use in a way that can be undone, like a feature
 * flag that `unarchive` restores.
 */
export interface ArchiveDetails extends TargetDetails {
  kind: 'archive';
}

export interface ChangeDetails extends TargetDetails {
  kind: 'change';
  /** The change, as a verb phrase: `publish firewall changes`. */
  action: string;
  /** The word before the target in the question (default `for`). */
  preposition?: string;
}

export interface PurchaseDetails {
  /** What is bought: `$100 of v0 credits`. */
  item: string;
  /** The total charged now, in USD. `--amount` must match it. */
  amountUsd: number;
  /** The team charged. */
  team: string;
  /** How often it renews (`every month`). Leave out for a one-time charge. */
  renews?: string;
}

/** The details of an approval that names its target with `--confirm-name`. */
export type TargetApprovalDetails =
  | DeleteDetails
  | RemoveDetails
  | EmptyDetails
  | RevokeDetails
  | ArchiveDetails
  | ChangeDetails;

export type ApprovalDetails<C extends Consequence> = C extends 'purchase'
  ? PurchaseDetails
  : TargetApprovalDetails;

/**
 * What a command did for people and scripts before it took an approval: its
 * exit codes and its non-interactive JSON. Kept until the next major, so only
 * agents see new behavior. Agents always get the new flow.
 */
export interface LegacyBehavior {
  /** Exit code when it stopped without a confirmation. */
  stopExitCode: 1 | 2;
  /**
   * `status` of the JSON it wrote when it stopped in non-interactive mode, or
   * `false` when it wrote none and only printed the error.
   */
  stopStatus: 'error' | 'action_required' | false;
  /** Exit code when a person in a terminal answered no. */
  declineExitCode: 0 | 1 | 130;
  /** `--yes` also needed an explicit team without a terminal. */
  yesNeedsTeam?: true;
  /**
   * Scripts piped `y` into its prompt. Keep reading that answer, with a
   * warning. A "no" exits with `pipedDeclineExitCode`, and input that ends
   * without an answer with `stopExitCode`.
   */
  pipedAnswer?: true;
  /** Exit code when the piped answer is no (default 0). */
  pipedDeclineExitCode?: 0 | 1;
  /**
   * The y/N question people saw before, word for word. People are asked it
   * instead of the helper's question, and for severe work instead of the
   * typed name. Agents on a terminal still get the helper's prompt.
   */
  question?: string;
  /**
   * People were asked with yes as the default. Keep it: Enter, or an empty
   * piped line, approves.
   */
  defaultYes?: true;
}

export interface ApprovalOptions {
  legacy?: LegacyBehavior;
  /**
   * `false` when the command already knows that nobody can answer a prompt, by
   * a stricter rule than a terminal on stdin: `--json` outside JSON mode,
   * redirected stderr, or CI. The approval then stops as it does without a
   * terminal. `true` never turns a prompt on.
   */
  canPrompt?: boolean;
  /**
   * The command line the next step repeats, when it shouldn't be the one
   * typed: a command that resolved a free-form name to an ID passes the ID, so
   * the suggestion carries no text anyone on the team can set.
   */
  argv?: string[];
  /**
   * Placeholders in `argv` the reader replaces, like `<TOKEN>`. They stay
   * unquoted in the next step, as `<TEAM>` does, so the value pasted in
   * isn't wrapped in quotes a shell passes through.
   */
  placeholders?: string[];
  /** A note on filling those placeholders, added to the next step's `when`. */
  note?: string;
}

/** The parsed options `requireApproval` reads. */
export interface ApprovalFlags {
  '--yes'?: boolean;
  '--confirm-name'?: string | string[];
  '--amount'?: string;
  '--effects-digest'?: string;
}

export type ApprovalResult =
  | {
      approved: true;
      /** For a JSON result's `warnings` (see `withWarnings`). */
      warnings: DeprecatedOptionWarning[];
      /**
       * A person answered a prompt, so time passed since the command read its
       * data. A command that writes back what it read reads it again first.
       */
      prompted: boolean;
    }
  | { approved: false; exitCode: number };
