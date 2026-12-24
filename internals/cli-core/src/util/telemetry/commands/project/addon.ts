import type { Project } from '@vercel-internals/types';
import { TelemetryClient } from '../..';
import { isAPIError } from '../../../errors-ts';

/**
 * How a run of a paid per-project add-on command ended: `project buy` and
 * `project cancel` (`speed-insights-plus`, `password-protection`, `priority`),
 * `project observability`, `project web-analytics`, and the deprecated
 * `project speed-insights`, `project priority`, and
 * `project protection --password`. Recorded once the run gets past its arguments.
 * Usage errors and a project that can't be found have no result here: error
 * telemetry records them.
 */
export type ProjectAddonResult =
  // `buy <add-on>`
  | 'bought'
  | 'already_active'
  // `cancel <add-on>`, and the deprecated `speed-insights disable`
  | 'canceled'
  | 'not_active'
  // `observability`, `web-analytics`
  | 'enabled'
  | 'disabled'
  // The person answered no at the confirmation prompt. The exit code is 0.
  | 'declined'
  // Refused without a terminal, or without `--yes` or `--scope`
  | 'confirmation_required'
  // `--scope` or `VERCEL_ORG_ID` names an account other than the project's
  | 'conflict'
  // The account's plan doesn't allow it
  | 'plan_limit'
  // The API answered 403
  | 'forbidden'
  // Any other API failure, or the API left the add-on in the wrong state
  | 'failed'
  // A deprecated path that changes nothing
  | 'deprecated';

export type ProjectAddonAction = 'enable' | 'disable';

/**
 * Telemetry for the commands that buy, cancel, or turn on or off a paid
 * per-project add-on. Values come from fixed lists, and the project name is
 * redacted. The project ID is the opaque server ID of the project the run
 * acted on, which can differ from the linked project in `project_id`.
 */
export class ProjectAddonTelemetryClient extends TelemetryClient {
  trackCliArgumentProject(value: string | undefined) {
    if (value) {
      this.trackCliArgument({ arg: 'project', value: this.redactedValue });
    }
  }

  /** Records the add-on only when it is one of `addons`. */
  trackCliArgumentAddon(value: string | undefined, addons: readonly string[]) {
    if (value) {
      this.trackCliArgument({
        arg: 'addon',
        value: addons.includes(value) ? value : this.redactedValue,
      });
    }
  }

  trackCliArgumentAction(action: ProjectAddonAction) {
    this.trackCliArgument({ arg: 'action', value: action });
  }

  /**
   * Records `output:addon-result`, plus `output:addon-project-id` once the
   * project is known. Call it before a helper that can exit the process.
   */
  trackAddonResult(result: ProjectAddonResult, project?: Pick<Project, 'id'>) {
    this.trackCommandOutput({ key: 'addon-result', value: result });
    if (project?.id) {
      this.trackCommandOutput({ key: 'addon-project-id', value: project.id });
    }
  }
}

/** The result for a failed add-on API request: `forbidden` for a 403. */
export function addonFailureResult(err: unknown): 'forbidden' | 'failed' {
  return isAPIError(err) && err.status === 403 ? 'forbidden' : 'failed';
}
