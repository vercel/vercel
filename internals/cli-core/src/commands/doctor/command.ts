import { packageName } from '../../util/pkg-name';
import { jsonOption } from '../../util/arg-common';

export const doctorCommand = {
  name: 'doctor',
  aliases: ['dr'],
  description:
    'Check your Vercel CLI setup and show how to fix each problem: the CLI version and install, login, team, project link, vercel.json, and Vercel status',
  summary: 'Check your CLI setup and show how to fix problems',
  arguments: [],
  options: [jsonOption],
  examples: [
    {
      name: 'Check your setup',
      value: `${packageName} doctor`,
    },
    {
      name: 'Read the results as JSON',
      value: `${packageName} doctor --json`,
    },
    {
      name: 'List the checks that failed',
      value: `${packageName} doctor --json | jq -r '.checks[] | select(.status == "failed") | .id'`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'No login or linked project is needed. Checks that need one are skipped and say why.',
        'Never prompts, logs in, or links a project.',
        'Each check is OK, Warning, Failed, or Skipped. Exits 0 when the checks ran, even if some failed; with --json, read the status of each check.',
      ],
    },
  ],
} as const;
