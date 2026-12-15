// Every test in this lane needs a Testserver sandbox. A storm run
// without a Testserver side (no `resources.testserverPool` in
// storm.config.ts and no `--testserver-<option>` flag) still
// runs Vitest, and each test then fails on its own. `vitest.config.mts` calls
// `requireTestserver` so such a run stops with one error before any test.
import { readRunPayload, RUN_PAYLOAD_VARIABLE } from '#storm/sdk';
import { testserverConnection } from '#storm/testserver/connection';

export const NO_TESTSERVER_ERROR =
  'This storm run holds no Testserver sandbox, and every test in this lane needs one. ' +
  'Keep `resources.testserverPool` in storm.config.ts, and run the lane with `pnpm test-storm`.';

/**
 * Throws `NO_TESTSERVER_ERROR` when `env` holds a run payload that lists no
 * Testserver sandbox. Does nothing outside a storm run, where
 * `STORM_RUN` is unset: `storm test` loads the config there to
 * count the tests with `vitest list`.
 */
export function requireTestserver(
  env: Readonly<Record<string, string | undefined>>
): void {
  const raw = env[RUN_PAYLOAD_VARIABLE];
  if (raw === undefined || raw === '') return;
  const connection = readRunPayload(env).get(testserverConnection);
  if (!connection.present || connection.value.sandboxes.length === 0) {
    throw new Error(NO_TESTSERVER_ERROR);
  }
}
