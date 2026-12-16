import type { Project } from '@vercel-internals/types';
import type Client from '../../util/client';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
  type AgentErrorPayload,
} from '../../util/agent-output';
import { AGENT_STATUS } from '../../util/agent-output-constants';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { getCommandNamePlain } from '../../util/pkg-name';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import output from '../../output-manager';
import {
  advancedSettingDefinitions,
  displayAdvanced,
  formatProductionBranch,
  formatSettingValue,
  getCurrentSetting,
  getProductionBranch,
  hasSetting,
  PRODUCTION_BRANCH_KEY,
  PRODUCTION_BRANCH_LABEL,
  readAdvanced,
  settingLabels,
  settingOrder,
  type AdvancedPreviewRow,
  type ProjectSettingsUpdate,
} from './update-setting-definitions';

export interface ProductionBranchResult {
  /** The Production Branch before the update. */
  previous: string | null;
  changed: boolean;
}

function getAdvancedResultValue(
  project: Project,
  row: AdvancedPreviewRow
): string {
  const definition = advancedSettingDefinitions.find(
    candidate => candidate.key === row.key
  );
  return definition
    ? displayAdvanced(definition, readAdvanced(definition, project))
    : row.next;
}

export function writeUpdateResult({
  changedSettings,
  project,
  previousSettings,
  requestedSettings,
  advancedRows,
  productionBranch,
  asJson,
  warnings = [],
  client,
}: {
  changedSettings: string[];
  project: Project;
  previousSettings: ProjectSettingsUpdate;
  requestedSettings: ProjectSettingsUpdate;
  advancedRows: AdvancedPreviewRow[];
  /** Set only when the command got a Production Branch. */
  productionBranch?: ProductionBranchResult;
  asJson: boolean;
  /** Deprecation warnings for the JSON result's `warnings` list. */
  warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>;
  client: Client;
}): void {
  const changed = changedSettings.length > 0;
  if (asJson) {
    const settings: Record<string, unknown> = {};
    for (const key of settingOrder) {
      if (hasSetting(requestedSettings, key)) {
        settings[key] = getCurrentSetting(project, key);
      }
    }
    for (const row of advancedRows) {
      const definition = advancedSettingDefinitions.find(
        candidate => candidate.key === row.key
      );
      if (definition) {
        settings[row.key] = readAdvanced(definition, project) ?? null;
      }
    }
    if (productionBranch) {
      settings[PRODUCTION_BRANCH_KEY] = getProductionBranch(project);
    }
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            changed,
            changedSettings,
            projectId: project.id,
            projectName: project.name,
            settings,
          },
          warnings
        ),
        null,
        2
      )}\n`
    );
    return;
  }

  printAlignedLabel(changed ? 'Updated' : 'Unchanged', 'Project Settings', {
    gutter: '✓',
  });
  printAlignedLabel('Project', remoteText(project.name));
  for (const key of settingOrder) {
    if (!hasSetting(requestedSettings, key)) {
      continue;
    }
    const previous = previousSettings[key] ?? null;
    const next = getCurrentSetting(project, key);
    const value = changedSettings.includes(key)
      ? `${formatSettingValue(key, previous)} → ${formatSettingValue(key, next)}`
      : formatSettingValue(key, next);
    printAlignedLabel(settingLabels[key], remoteText(value));
  }
  for (const row of advancedRows) {
    const result = getAdvancedResultValue(project, row);
    const value = row.changed ? `${row.previous} → ${result}` : result;
    printAlignedLabel(row.label, value);
  }
  if (productionBranch) {
    const next = formatProductionBranch(getProductionBranch(project));
    printAlignedLabel(
      PRODUCTION_BRANCH_LABEL,
      productionBranch.changed
        ? `${formatProductionBranch(productionBranch.previous)} → ${next}`
        : next
    );
  }
}

export interface UpdateFailure {
  reason: string;
  /** The headline. It is CLI copy: no API message and no remote name. */
  message: string;
  /** Label and value rows. Pass remote values through `remoteText()`. */
  rows?: ReadonlyArray<readonly [label: string, value: string]>;
  /** Sentences that say what changed and what to do. */
  recovery?: string;
  /** A command that recovers, such as `git connect`. */
  next?: { command: string; when: string };
  data?: Record<string, unknown>;
  /** More fields for the JSON error, such as `retryable`. */
  payload?: Partial<AgentErrorPayload>;
}

/**
 * Reports a failure that has CLI copy. A non-interactive run gets a JSON error
 * and exits. A terminal gets the headline, the rows, and the recovery.
 */
export function writeUpdateFailure(
  client: Client,
  failure: UpdateFailure
): number {
  outputAgentError(
    client,
    {
      ...failure.payload,
      status: AGENT_STATUS.ERROR,
      reason: failure.reason,
      message: failure.message,
      ...(failure.recovery && { hint: failure.recovery }),
      ...(failure.next && {
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              failure.next.command
            ),
            when: failure.next.when,
          },
        ],
      }),
      ...(failure.data && { data: failure.data }),
    },
    1
  );
  output.fatal(failure.message);
  for (const [label, value] of failure.rows ?? []) {
    printAlignedLabel(label, value);
  }
  if (failure.recovery) {
    output.print(`\n  ${failure.recovery}\n`);
  }
  if (failure.next) {
    output.print(
      `\n  ${failure.next.when}:\n    ${getCommandNamePlain(failure.next.command)}\n`
    );
  }
  return 1;
}
