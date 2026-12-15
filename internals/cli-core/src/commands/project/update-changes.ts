import type {
  JSONObject,
  Project,
  ProjectSandboxConfig,
} from '@vercel-internals/types';
import type Client from '../../util/client';
import {
  displayAdvanced,
  getAdvancedFields,
  getCurrentSetting,
  hasSetting,
  isSameSettingValue,
  isSandboxSettingKey,
  readAdvanced,
  settingOrder,
  type AdvancedPreviewRow,
  type AdvancedSettingDefinition,
  type AdvancedSettingValue,
  type PatchBody,
  type ProjectSettingsUpdate,
  type ProvidedAdvancedSetting,
} from './update-setting-definitions';

export interface ProjectSettingsChanges {
  previousSettings: ProjectSettingsUpdate;
  changedSettings: string[];
  body: PatchBody;
  advancedRows: AdvancedPreviewRow[];
}

function ensureResourceConfig(body: PatchBody): Record<string, unknown> {
  body.resourceConfig ??= {};
  return body.resourceConfig as Record<string, unknown>;
}

function applyAdvanced(
  definition: AdvancedSettingDefinition,
  body: PatchBody,
  value: AdvancedSettingValue,
  project: Project
): void {
  const apiValue =
    definition.kind === 'toggle' && definition.toApi
      ? definition.toApi(value as boolean | null)
      : value;
  switch (definition.target) {
    case 'resourceConfig':
      ensureResourceConfig(body)[definition.field] = apiValue;
      break;
    case 'project':
      body[definition.field] = apiValue;
      break;
    case 'gitProviderOptions':
      body.gitProviderOptions ??= {};
      (body.gitProviderOptions as Record<string, unknown>)[definition.field] =
        apiValue;
      break;
    case 'gitComments':
      // The API requires both keys, so keep the current commit comment setting.
      body.gitComments = {
        onCommit: getAdvancedFields(project).gitComments?.onCommit ?? false,
        ...(body.gitComments as Record<string, unknown> | undefined),
        [definition.field]: apiValue,
      };
      break;
  }
}

export function computeSettingsChanges(
  project: Project,
  requestedSettings: ProjectSettingsUpdate,
  providedAdvanced: readonly ProvidedAdvancedSetting[]
): ProjectSettingsChanges {
  const previousSettings: ProjectSettingsUpdate = {};
  const changedSettings: string[] = [];
  const body: PatchBody = {};
  let mergedSandbox: ProjectSandboxConfig | undefined;
  if (
    hasSetting(requestedSettings, 'sandboxRegion') ||
    hasSetting(requestedSettings, 'sandboxFailoverRegions')
  ) {
    mergedSandbox = { ...project.sandbox };
    if (hasSetting(requestedSettings, 'sandboxRegion')) {
      const region = requestedSettings.sandboxRegion;
      if (region === null || region === undefined) {
        delete mergedSandbox.region;
      } else {
        mergedSandbox.region = region;
      }
    }
    if (hasSetting(requestedSettings, 'sandboxFailoverRegions')) {
      mergedSandbox.failoverRegions =
        requestedSettings.sandboxFailoverRegions ?? [];
    }
  }

  for (const key of settingOrder) {
    if (!hasSetting(requestedSettings, key)) {
      continue;
    }
    const previous = getCurrentSetting(project, key);
    const next = requestedSettings[key] ?? null;
    Object.assign(previousSettings, { [key]: previous });
    if (!isSameSettingValue(previous, next)) {
      changedSettings.push(key);
      if (!isSandboxSettingKey(key)) {
        body[key] = next;
      }
    }
  }

  if (
    mergedSandbox &&
    (changedSettings.includes('sandboxRegion') ||
      changedSettings.includes('sandboxFailoverRegions'))
  ) {
    body.sandbox = mergedSandbox;
  }

  const advancedRows: AdvancedPreviewRow[] = [];
  for (const { definition, value } of providedAdvanced) {
    const previous = readAdvanced(definition, project);
    const changed = previous !== value;
    advancedRows.push({
      key: definition.key,
      label: definition.label,
      previous: displayAdvanced(definition, previous),
      next: displayAdvanced(definition, value),
      changed,
    });
    if (changed) {
      changedSettings.push(definition.key);
      applyAdvanced(definition, body, value, project);
    }
  }

  return {
    previousSettings,
    changedSettings,
    body,
    advancedRows,
  };
}

export async function patchProjectSettings(
  client: Client,
  project: Project,
  body: PatchBody,
  { sendOnce = false }: { sendOnce?: boolean } = {}
): Promise<Project> {
  return client.fetch<Project>(
    `/v9/projects/${encodeURIComponent(project.id)}`,
    {
      method: 'PATCH',
      accountId: project.accountId,
      body: body as JSONObject,
      // With `sendOnce`, no retry. The caller then reports each setting as
      // updated, failed, or unknown, and the error of a second attempt does
      // not tell what the first attempt did.
      ...(sendOnce && { retry: { retries: 0 } }),
    }
  );
}

export async function fetchProject(
  client: Client,
  project: Project
): Promise<Project> {
  return client.fetch<Project>(
    `/v9/projects/${encodeURIComponent(project.id)}`,
    { accountId: project.accountId }
  );
}

/**
 * The Production Branch is not a field of the project PATCH. This endpoint
 * sets it and returns the updated project. The result is `null` or has no
 * `id` when the response has no project.
 */
export async function patchProductionBranch(
  client: Client,
  project: Project,
  branch: string
): Promise<Partial<Project> | null> {
  return client.fetch<Partial<Project> | null>(
    `/v9/projects/${encodeURIComponent(project.id)}/branch`,
    {
      method: 'PATCH',
      accountId: project.accountId,
      body: { branch },
      // No retry. A request can change the branch and then return an error,
      // such as a 504. The error of a second request does not tell if the
      // branch changed.
      retry: { retries: 0 },
    }
  );
}
