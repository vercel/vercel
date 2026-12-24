import { logArchivedFlagNotice } from '../../util/flags/archived-flag-notice';
import {
  runFlagsJsonMutation,
  isFlagsJsonOutput,
  writeFlagsJson,
} from '../../util/flags/output';
import chalk from 'chalk';
import deepEqual from 'fast-deep-equal';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { getCommandName } from '../../util/pkg-name';
import { fetchFlagForUpdate, updateFlag } from '../../util/flags/update-flag';
import {
  formatVariantForDisplay,
  formatVariantValue,
  resolveVariant,
} from '../../util/flags/resolve-variant';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import { resolveFlagUpdateMessage } from '../../util/flags/environment-variant';
import { findVariantReferencePaths } from '../../util/flags/variant-reference-paths';
import {
  parseVariantInput,
  validateVariantValue,
} from '../../util/flags/variant-input';
import output from '../../output-manager';
import { effectsDigest, requireApproval } from '../../util/approval';
import type { ApprovalFlags } from '../../util/approval/types';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import { FlagsUpdateTelemetryClient } from '../../util/telemetry/commands/flags/update';
import { updateSubcommand } from './command';
import type { Flag, FlagVariant } from '../../util/flags/types';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

type ParsedVariantUpdate = {
  selector: string;
  valueInput?: string;
  label?: string;
};

interface VariantUpdateInput {
  selector?: string;
  valueInput?: string;
  label?: string;
}

interface VariantMutationPlan {
  variants: FlagVariant[];
  addedVariants: FlagVariant[];
  removedVariants: FlagVariant[];
}

const DEFAULT_UPDATE_MESSAGE = 'Updated via CLI';

export default async function update(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runUpdate(client, argv));
}

async function runUpdate(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsUpdateTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(updateSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [flagArg] = args;
  const variantSelector = normalizeOptionalInput(
    flags['--variant'] as string | undefined
  );
  const valueInput = normalizeOptionalInput(
    flags['--value'] as string | undefined
  );
  const label = normalizeOptionalInput(flags['--label'] as string | undefined);
  const addVariantInputs =
    (flags['--add-variant'] as string[] | undefined) || [];
  const removeVariantSelectors =
    (flags['--remove-variant'] as string[] | undefined) || [];
  // An empty --description clears it, so only trim (don't normalize to undefined).
  const description = (flags['--description'] as string | undefined)?.trim();
  const message = normalizeOptionalInput(
    flags['--message'] as string | undefined
  );
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to update');
    output.log(
      `Example: ${getCommandName('flags update my-feature --variant control --value welcome-back --label "Welcome back"')}`
    );
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionVariant(variantSelector);
  telemetryClient.trackCliOptionValue(valueInput);
  telemetryClient.trackCliOptionLabel(label);
  telemetryClient.trackCliOptionAddVariant(addVariantInputs);
  telemetryClient.trackCliOptionRemoveVariant(removeVariantSelectors);
  telemetryClient.trackCliOptionDescription(description);
  telemetryClient.trackCliOptionMessage(message);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliOptionEffectsDigest(flags['--effects-digest']);
  telemetryClient.trackCliFlagYes(flags['--yes']);

  const hasVariantMutations =
    addVariantInputs.length > 0 || removeVariantSelectors.length > 0;
  const hasVariantEdit = hasLegacyVariantEditOptions(
    variantSelector,
    valueInput,
    label
  );
  if (hasVariantMutations && hasVariantEdit) {
    output.error(
      'Cannot mix --variant, --value, or --label with --add-variant or --remove-variant.'
    );
    return 1;
  }

  // Removing variants runs this lookup before anyone approves it, so it
  // finds the link by reading files instead of running a `git` from the
  // checkout.
  if (removeVariantSelectors.length > 0) {
    client.filesystemOnlyRepoDiscovery = true;
  }

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project } = link;

  try {
    if (hasVariantMutations) {
      return await updateFlagVariants(client, project.id, flagArg, {
        addVariantInputs,
        removeVariantSelectors,
        approvalFlags: flags,
        description,
        message,
      });
    }

    if (description !== undefined && !hasVariantEdit) {
      return await updateFlagDescription(client, project.id, flagArg, {
        description,
        message,
      });
    }

    return await updateExistingVariant(client, project.id, flagArg, {
      selector: variantSelector,
      valueInput,
      label,
      description,
      message,
    });
  } catch (err) {
    output.stopSpinner();

    if (isAPIError(err) && err.status === 412) {
      output.error('Flag changed while updating; re-run the command.');
      return 1;
    }

    printError(err, client);
    return 1;
  }
}

async function updateFlagDescription(
  client: Client,
  projectId: string,
  flagArg: string,
  input: { description: string; message?: string }
): Promise<number> {
  output.spinner('Fetching flag...');
  const { flag, etag } = await fetchFlagForUpdate(client, projectId, flagArg);
  output.stopSpinner();

  logArchivedFlagNotice(flag);

  if (!isDescriptionChanged(flag, input.description)) {
    output.warning(`Flag ${chalk.bold(flag.slug)} is already up to date`);
    writeFlagsJson(client, 'flag', flag, 'unchanged');
    return 0;
  }

  const updateMessage = await resolveFlagUpdateMessage(
    client,
    input.message,
    DEFAULT_UPDATE_MESSAGE
  );

  output.spinner('Updating flag...');
  const updatedFlag = await updateFlag(
    client,
    projectId,
    flagArg,
    {
      description: input.description,
      message: updateMessage,
    },
    {
      ifMatch: etag,
      context: { flag },
    }
  );
  output.stopSpinner();

  if (writeFlagsJson(client, 'flag', updatedFlag, 'updated')) return 0;
  output.success(`Feature flag ${chalk.bold(flag.slug)} has been updated`);
  logDescription(input.description);

  return 0;
}

function isDescriptionChanged(
  flag: Flag,
  description: string | undefined
): boolean {
  return description !== undefined && description !== (flag.description ?? '');
}

function logDescription(description: string) {
  output.log(
    `  ${chalk.dim('Description:')} ${description || chalk.dim('(none)')}`
  );
}

async function updateExistingVariant(
  client: Client,
  projectId: string,
  flagArg: string,
  input: VariantUpdateInput & { description?: string; message?: string }
): Promise<number> {
  output.spinner('Fetching flag...');
  const { flag, etag } = await fetchFlagForUpdate(client, projectId, flagArg);
  output.stopSpinner();

  logArchivedFlagNotice(flag);

  const variantUpdate = await collectVariantUpdate(client, flag, input);
  const { variants, changedVariants } = applyVariantUpdates(flag, [
    variantUpdate,
  ]);

  const nextDescription = isDescriptionChanged(flag, input.description)
    ? input.description
    : undefined;
  const descriptionChanged = nextDescription !== undefined;

  if (changedVariants.length === 0 && !descriptionChanged) {
    output.warning(`Flag ${chalk.bold(flag.slug)} is already up to date`);
    writeFlagsJson(client, 'flag', flag, 'unchanged');
    return 0;
  }

  const updateMessage = await resolveFlagUpdateMessage(
    client,
    input.message,
    DEFAULT_UPDATE_MESSAGE
  );

  output.spinner('Updating flag...');
  const updatedFlag = await updateFlag(
    client,
    projectId,
    flagArg,
    {
      ...(changedVariants.length > 0 ? { variants } : {}),
      ...(descriptionChanged ? { description: nextDescription } : {}),
      message: updateMessage,
    },
    {
      ifMatch: etag,
      context: { flag },
    }
  );
  output.stopSpinner();

  if (writeFlagsJson(client, 'flag', updatedFlag, 'updated')) return 0;
  output.success(`Feature flag ${chalk.bold(flag.slug)} has been updated`);
  for (const variant of changedVariants) {
    output.log(
      `  ${chalk.dim('Variant:')} ${formatVariantForDisplay(variant)}`
    );
  }
  if (nextDescription !== undefined) {
    logDescription(nextDescription);
  }

  return 0;
}

async function updateFlagVariants(
  client: Client,
  projectId: string,
  flagArg: string,
  input: {
    addVariantInputs: string[];
    removeVariantSelectors: string[];
    approvalFlags: ApprovalFlags;
    description?: string;
    message?: string;
  }
): Promise<number> {
  output.spinner('Fetching flag...');
  const { flag, etag } = await fetchFlagForUpdate(client, projectId, flagArg);
  output.stopSpinner();

  logArchivedFlagNotice(flag);

  if (flag.kind === 'boolean') {
    output.error(
      'Boolean flags do not support --add-variant or --remove-variant.'
    );
    return 1;
  }

  const plan = buildVariantMutationPlan(
    flag,
    input.addVariantInputs,
    input.removeVariantSelectors
  );

  let warnings: Parameters<typeof withWarnings>[1] = [];
  if (plan.removedVariants.length > 0) {
    const approval = await approveVariantRemoval(
      client,
      flag,
      plan.removedVariants,
      input.approvalFlags
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings = approval.warnings;
  }

  const descriptionChanged = isDescriptionChanged(flag, input.description);

  const updateMessage = await resolveFlagUpdateMessage(
    client,
    input.message,
    DEFAULT_UPDATE_MESSAGE
  );

  output.spinner('Updating flag...');
  const updatedFlag = await updateFlag(
    client,
    projectId,
    flagArg,
    {
      variants: plan.variants,
      ...(descriptionChanged ? { description: input.description } : {}),
      message: updateMessage,
    },
    {
      ifMatch: etag,
      context: { flag },
    }
  );
  output.stopSpinner();

  if (
    writeFlagsJson(
      client,
      'flag',
      updatedFlag,
      'updated',
      withWarnings({}, warnings)
    )
  )
    return 0;
  output.success(`Feature flag ${chalk.bold(flag.slug)} has been updated`);

  for (const variant of plan.addedVariants) {
    output.log(`  ${chalk.dim('Added:')} ${formatVariantForLog(variant)}`);
  }

  for (const variant of plan.removedVariants) {
    output.log(`  ${chalk.dim('Removed:')} ${formatVariantForLog(variant)}`);
  }

  if (descriptionChanged && input.description !== undefined) {
    logDescription(input.description);
  }

  return 0;
}

function hasLegacyVariantEditOptions(
  variantSelector: string | undefined,
  valueInput: string | undefined,
  label: string | undefined
): boolean {
  return (
    variantSelector !== undefined ||
    valueInput !== undefined ||
    label !== undefined
  );
}

function buildVariantMutationPlan(
  flag: Flag,
  addVariantInputs: string[],
  removeVariantSelectors: string[]
): VariantMutationPlan {
  const removedVariants = resolveRemovedVariants(
    flag.variants,
    removeVariantSelectors
  );
  assertVariantRemovalsAreAllowed(flag, removedVariants);

  // Base the default JSON auto-label index on the variant count after
  // removals so labels like "Variant N" reflect the resulting list, not the
  // list before removals were applied.
  const baseIndex = flag.variants.length - removedVariants.length;
  const addedVariants = parseAddedVariants(flag, addVariantInputs, baseIndex);

  const removedVariantIds = new Set(removedVariants.map(variant => variant.id));
  const variants = flag.variants
    .filter(variant => !removedVariantIds.has(variant.id))
    .map(variant => ({ ...variant }));

  variants.push(...addedVariants);
  assertUniqueVariantValues(variants);

  return {
    variants,
    addedVariants,
    removedVariants,
  };
}

function parseAddedVariants(
  flag: Flag,
  addVariantInputs: string[],
  baseIndex: number
): FlagVariant[] {
  const kind = flag.kind;
  if (kind === 'boolean') {
    throw new Error('Boolean flags do not support adding variants.');
  }

  return addVariantInputs.map((input, index) =>
    parseVariantInput(input, kind, baseIndex + index)
  );
}

function resolveRemovedVariants(
  variants: FlagVariant[],
  removeVariantSelectors: string[]
): FlagVariant[] {
  const removedVariantIds = new Set<string>();

  return removeVariantSelectors.map(selector => {
    const result = resolveVariant(selector, variants);
    if (result.error || !result.variant) {
      throw new Error(result.error || `Variant "${selector}" not found`);
    }

    if (removedVariantIds.has(result.variant.id)) {
      throw new Error(
        `Duplicate --remove-variant selector ${chalk.bold(selector)} resolves to ${formatVariantForLog(result.variant)}.`
      );
    }

    removedVariantIds.add(result.variant.id);
    return result.variant;
  });
}

/**
 * In every experiment state, the Flags API rejects the removal of the
 * experiment control and of the variants with a weight above 0. Report them
 * before the confirmation prompt, as the dashboard does.
 */
function addExperimentReferencePaths(
  flag: Flag,
  removedVariants: FlagVariant[],
  referencePaths: Map<string, string[]>
) {
  const { experiment } = flag;
  if (!experiment) return;

  const name = experiment.id ? `experiment ${experiment.id}` : 'the experiment';
  for (const { id } of removedVariants) {
    const weight = experiment.weights?.[id] ?? 0;
    const reference =
      id === experiment.controlVariantId
        ? `${name} (control)`
        : weight > 0
          ? `${name} (weight ${weight})`
          : undefined;
    if (reference) {
      referencePaths.set(id, [reference, ...(referencePaths.get(id) ?? [])]);
    }
  }
}

function assertVariantRemovalsAreAllowed(
  flag: Flag,
  removedVariants: FlagVariant[]
) {
  const referencePaths = findVariantReferencePaths(
    flag,
    removedVariants.map(variant => variant.id)
  );
  addExperimentReferencePaths(flag, removedVariants, referencePaths);

  if (referencePaths.size === 0) {
    return;
  }

  const referencedVariants = removedVariants.filter(variant =>
    referencePaths.has(variant.id)
  );
  const detailLines = referencedVariants.map(variant => {
    const paths = referencePaths.get(variant.id) ?? [];
    return `  - ${formatVariantForLog(variant)} referenced by ${paths.join(', ')}`;
  });

  throw new Error(
    `Cannot remove variant${referencedVariants.length === 1 ? '' : 's'} because ${referencedVariants.length === 1 ? 'it is' : 'they are'} still referenced:\n${detailLines.join('\n')}`
  );
}

function assertUniqueVariantValues(variants: FlagVariant[]) {
  for (let index = 0; index < variants.length; index++) {
    const variant = variants[index];
    const duplicateVariant = variants
      .slice(0, index)
      .find(candidate => deepEqual(candidate.value, variant.value));

    if (!duplicateVariant) {
      continue;
    }

    throw new Error(
      `Variant value ${formatVariantValue(variant.value)} would be duplicated by ${formatVariantForLog(duplicateVariant)} and ${formatVariantForLog(variant)}.`
    );
  }
}

/**
 * Removing variants is approved by naming the flag slug. The digest covers the
 * variants removed, so an approval can't remove others.
 */
function approveVariantRemoval(
  client: Client,
  flag: Flag,
  removedVariants: FlagVariant[],
  flags: ApprovalFlags
) {
  const count = removedVariants.length;
  return requireApproval(
    client,
    updateSubcommand.consequence,
    {
      kind: 'remove',
      noun: `${count} ${count === 1 ? 'variant' : 'variants'} from feature flag`,
      label: 'Feature flag',
      // The flag can be given by ID, so the approval names the slug it
      // resolved to.
      target: flag.slug,
      identifier: 'slug',
      digest: effectsDigest({
        flag: flag.id,
        variants: removedVariants.map(variant => variant.id).sort(),
      }),
      effects: removedVariants.map(
        variant =>
          `Removes variant ${formatVariantForEffect(variant)} [id: ${variant.id}] from feature flag ${flag.slug}.`
      ),
    },
    flags,
    {
      // What people and scripts got before without a terminal: exit 2 as
      // `action_required` with `--json`, or exit 1 with a plain error. A "no"
      // exits 0.
      legacy: {
        stopExitCode: isFlagsJsonOutput(client) ? 2 : 1,
        stopStatus: isFlagsJsonOutput(client) ? 'action_required' : false,
        declineExitCode: 0,
      },
    }
  );
}

/** A variant in plain text, for the approval preview and its JSON. */
function formatVariantForEffect(variant: FlagVariant): string {
  const value = remoteText(formatVariantValue(variant.value));
  return variant.label ? `${remoteText(variant.label)} (${value})` : value;
}

function formatVariantForLog(variant: FlagVariant): string {
  return `${formatVariantForDisplay(variant)} ${chalk.dim(`[id: ${variant.id}]`)}`;
}

async function collectVariantUpdate(
  client: Client,
  flag: Flag,
  input: VariantUpdateInput
): Promise<ParsedVariantUpdate> {
  const selectedVariant = await resolveSelectedVariant(
    client,
    flag,
    input.selector,
    input.valueInput === undefined && input.label === undefined
  );
  let nextValueInput = input.valueInput;
  let nextLabel = input.label;

  if (
    flag.kind !== 'boolean' &&
    nextValueInput === undefined &&
    client.stdin.isTTY &&
    !isFlagsJsonOutput(client)
  ) {
    nextValueInput = await promptForVariantValueUpdate(
      client,
      flag,
      selectedVariant
    );
  }

  if (
    nextLabel === undefined &&
    client.stdin.isTTY &&
    !isFlagsJsonOutput(client)
  ) {
    nextLabel = await promptForVariantLabelUpdate(client, selectedVariant);
  }

  if (!client.stdin.isTTY || isFlagsJsonOutput(client)) {
    ensureVariantUpdateInput(nextValueInput, nextLabel);
  }

  return {
    selector: selectedVariant.id,
    valueInput: nextValueInput,
    label: nextLabel,
  };
}

function ensureVariantUpdateInput(
  valueInput: string | undefined,
  label: string | undefined
) {
  if (!valueInput && !label) {
    throw new Error(
      'At least one of --value or --label must be provided. Use --value <VALUE>, --label <LABEL>, or run interactively in a terminal.'
    );
  }
}

async function resolveSelectedVariant(
  client: Client,
  flag: Flag,
  selector: string | undefined,
  isBareUpdate: boolean
): Promise<FlagVariant> {
  if (selector) {
    const result = resolveVariant(selector, flag.variants);
    if (result.error || !result.variant) {
      throw new Error(result.error || `Variant "${selector}" not found`);
    }
    return result.variant;
  }

  if (!client.stdin.isTTY || isFlagsJsonOutput(client)) {
    throw new Error(
      isBareUpdate
        ? 'Missing required option --variant. Use --variant <VARIANT>, --description <TEXT> to only change the description, or run interactively in a terminal.'
        : 'Missing required option --variant. Use --variant <VARIANT>, or run interactively in a terminal.'
    );
  }

  const selectedVariantId = await client.input.select({
    message: 'Select a variant to update:',
    choices: flag.variants.map(variant => ({
      name: formatVariantForLog(variant),
      value: variant.id,
    })),
  });

  const selectedVariant = flag.variants.find(v => v.id === selectedVariantId);
  if (!selectedVariant) {
    throw new Error('No variant selected');
  }

  return selectedVariant;
}

async function promptForVariantValueUpdate(
  client: Client,
  flag: Flag,
  selectedVariant: FlagVariant
): Promise<string | undefined> {
  const valueResponse = await client.input.text({
    message: `Enter a new value for ${formatVariantForDisplay(selectedVariant)} (press Enter to keep ${formatVariantValue(selectedVariant.value)}):`,
    validate: value => {
      if (!value.trim()) {
        return true;
      }
      const result = validateVariantValue(value, flag.kind);
      return result === null ? true : result;
    },
  });

  return normalizeOptionalInput(valueResponse);
}

async function promptForVariantLabelUpdate(
  client: Client,
  selectedVariant: FlagVariant
): Promise<string | undefined> {
  const currentLabel = selectedVariant.label;
  const labelResponse = await client.input.text({
    message: currentLabel
      ? `Enter a new label for ${formatVariantForDisplay(selectedVariant)} (press Enter to keep ${JSON.stringify(currentLabel)}):`
      : `Enter an optional label for ${formatVariantForDisplay(selectedVariant)} (press Enter to skip):`,
  });

  return normalizeOptionalInput(labelResponse);
}

function applyVariantUpdates(
  flag: Flag,
  updates: ParsedVariantUpdate[]
): { variants: FlagVariant[]; changedVariants: FlagVariant[] } {
  const variants = flag.variants.map(variant => ({ ...variant }));
  const changedVariantIds = new Set<string>();

  for (const update of updates) {
    const result = resolveVariant(update.selector, variants);
    if (result.error || !result.variant) {
      throw new Error(result.error || `Variant "${update.selector}" not found`);
    }

    const nextValue =
      update.valueInput !== undefined
        ? parseUpdatedVariantValue(update.valueInput, flag.kind, result.variant)
        : result.variant.value;
    const nextLabel = update.label ?? result.variant.label;
    const variantIndex = variants.findIndex(v => v.id === result.variant!.id);
    const existingVariant = variants[variantIndex];

    const hasChanged =
      !deepEqual(existingVariant.value, nextValue) ||
      existingVariant.label !== nextLabel;

    variants[variantIndex] = {
      ...existingVariant,
      value: nextValue,
      label: nextLabel,
    };

    if (hasChanged) {
      changedVariantIds.add(existingVariant.id);
    }
  }

  return {
    variants,
    changedVariants: variants.filter(variant =>
      changedVariantIds.has(variant.id)
    ),
  };
}

function parseUpdatedVariantValue(
  valueInput: string,
  kind: Flag['kind'],
  existingVariant: FlagVariant
): FlagVariant['value'] {
  const validationError = validateVariantValue(valueInput, kind);
  if (validationError) {
    throw new Error(validationError);
  }

  if (kind === 'boolean') {
    const nextValue = valueInput.toLowerCase() === 'true';
    if (nextValue !== existingVariant.value) {
      throw new Error(
        'Boolean variant values cannot be changed. You can update the label only.'
      );
    }
    return nextValue;
  }

  if (kind === 'number') {
    return Number(valueInput);
  }

  if (kind === 'json') {
    return JSON.parse(valueInput) as FlagVariant['value'];
  }

  return valueInput;
}
