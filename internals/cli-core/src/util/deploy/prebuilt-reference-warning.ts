import { AGENT_REASON } from '../agent-output-constants';
import type { JsonWarning } from '../json-output';
import { printPrebuiltWarning } from './print-prebuilt-filepathmap-warning';

/** The code of the `@vercel/client` warning event for skipped references. */
export const PREBUILT_REFERENCE_SKIPPED = 'PREBUILT_REFERENCE_SKIPPED';

/**
 * Reports the prebuilt references that the source exclusions skip. Prints the
 * warning to stderr at once, so that it shows when the deployment fails later.
 * Returns the entry for the `warnings` list of a JSON result.
 */
export function reportSkippedPrebuiltReferences(message: string): JsonWarning {
  printPrebuiltWarning(message);
  return { reason: AGENT_REASON.PREBUILT_REFERENCE_SKIPPED, message };
}
