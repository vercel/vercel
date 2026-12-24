import type { RunJournal } from './journal';
import { remoteText } from '../../util/output/remote-text';
import type Client from '../../util/client';
import output from '../../output-manager';

/** Only wrap work that cannot prompt; always clear progress before returning. */
export async function withTemplateProgress<T>(
  client: Client,
  message: string,
  work: () => Promise<T>
): Promise<T> {
  if (client.nonInteractive || client.jsonMode) return work();
  output.spinner(message, 100);
  try {
    return await work();
  } finally {
    output.stopSpinner();
  }
}

export function reportTemplateProgress(client: Client, message: string) {
  if (!client.jsonMode) output.print(`  ${remoteText(message)}\n`);
}

export async function withTemplateStage<T>(
  client: Client,
  message: string,
  work: () => Promise<T>
): Promise<T> {
  const safeMessage = remoteText(message);
  if (client.nonInteractive) reportTemplateProgress(client, safeMessage);
  return withTemplateProgress(client, safeMessage, work);
}

export async function runTemplateStep(
  client: Client,
  run: RunJournal,
  label: string,
  verbs: { pending: string; completed: string },
  ...step: Parameters<RunJournal['step']>
) {
  const verifying = Boolean(
    run.state.receipts[step[0]] || run.state.pending === step[0]
  );
  const result = await withTemplateStage(
    client,
    `${verifying ? 'Verifying' : verbs.pending} ${label}…`,
    () => run.step(...step)
  );
  reportTemplateProgress(
    client,
    `${verifying ? 'Verified' : verbs.completed} ${label}`
  );
  return result;
}
