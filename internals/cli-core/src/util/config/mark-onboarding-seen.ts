import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import type Client from '../client';
import output from '../../output-manager';
import { getConfigFilePath } from './files';

/** Persist only the marker, never invocation-specific team or scope overrides. */
export function markOnboardingSeen(
  client: Client,
  key:
    | 'usedBefore'
    | 'agentOnboardingSeen'
    | 'loginWelcomeSeen'
    | 'loginIntroductionSeen'
): void {
  client.config[key] = true;
  try {
    const path = getConfigFilePath();
    writeGlobalConfigFile(path, { ...readGlobalConfigFile(path), [key]: true });
  } catch {
    output.debug(`Could not save ${key}.`);
  }
}
