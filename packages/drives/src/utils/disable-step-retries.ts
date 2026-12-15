/**
 * Stops a workflow from retrying these steps. The workflow bundle moves step
 * methods off the class after it is defined, so they can be missing here.
 * Retries only run in the step bundle, where they are there.
 */
export function disableStepRetries(steps: unknown[]): void {
  for (const step of steps) {
    if (typeof step === 'function') {
      (step as { maxRetries?: number }).maxRetries = 0;
    }
  }
}
