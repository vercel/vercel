import { packageName } from '../../util/pkg-name';
import { projectOption, yesOption } from '../../util/arg-common';

export const tunnelCommand = {
  name: 'tunnel',
  aliases: [],
  description:
    "Forward a public URL to a server on this machine's port, through a preview deployment of the linked project",
  hidden: true,
  arguments: [],
  options: [
    {
      name: 'port',
      shorthand: null,
      type: Number,
      argument: 'PORT',
      deprecated: false,
      description: 'The local port to forward every request to',
    },
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'LABEL',
      deprecated: false,
      description:
        "The start of the tunnel's URL, before its random suffix (default: tun-<team>-<project>)",
    },
    projectOption,
    {
      ...yesOption,
      description: 'Deprecated: has no effect',
    },
  ],
  examples: [
    {
      name: 'Forward a URL to a server on port 3000',
      value: `${packageName} tunnel --port 3000`,
    },
    {
      name: 'Name the URL',
      value: `${packageName} tunnel --port 3000 --name demo`,
    },
  ],
} as const;
