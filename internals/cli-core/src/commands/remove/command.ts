import { packageName } from '../../util/pkg-name';
import { confirmNameOption, yesOption } from '../../util/arg-common';

export const removeCommand = {
  name: 'remove',
  aliases: ['rm'],
  description: 'Delete deployment(s) by project name or deployment ID.',
  arguments: [
    {
      name: 'name|deploymentId',
      required: true,
      multiple: true,
    },
  ],
  options: [
    {
      ...confirmNameOption,
      type: [String],
      description:
        'Approve the delete by naming each deployment or project, as given in the arguments. Repeat it once for each',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    {
      name: 'safe',
      shorthand: null,
      deprecatedShorthand: 's',
      type: Boolean,
      deprecated: false,
      description: 'Skip deployments with an active alias',
    },
    { name: 'hard', shorthand: null, type: Boolean, deprecated: false },
  ],
  examples: [
    {
      name: 'Delete a deployment identified by Deployment ID',
      value: `${packageName} remove dpl_abcdef123456890`,
    },
    {
      name: 'Delete all deployments with Project name `my-app`',
      value: `${packageName} remove my-app`,
    },
    {
      name: 'Delete two deployments with Deployment IDs',
      value: `${packageName} remove dpl_eyWt6zuSdeus dpl_uWHoA9RQ1d1o`,
    },
    {
      name: 'Delete two deployments without a prompt, once a person approves',
      value: `${packageName} remove dpl_eyWt6zuSdeus dpl_uWHoA9RQ1d1o --confirm-name dpl_eyWt6zuSdeus --confirm-name dpl_uWHoA9RQ1d1o`,
    },
  ],
  consequence: 'destructive',
} as const;
