import { packageName } from '../../util/pkg-name';
import {
  environmentOption,
  jsonOption,
  targetOption,
} from '../../util/arg-common';

export const redeployCommand = {
  name: 'redeploy',
  aliases: [],
  description: 'Rebuild and deploy a previous deployment.',
  arguments: [
    {
      name: 'deployment',
      required: true,
    },
  ],
  options: [
    {
      name: 'no-wait',
      shorthand: null,
      description: "Don't wait for the redeploy to finish",
      type: Boolean,
      deprecated: false,
    },
    {
      ...environmentOption,
      description:
        "Environment to redeploy to: production, preview, or a custom environment (default: the original deployment's environment)",
    },
    targetOption,
    {
      name: 'approve-commit-author',
      shorthand: null,
      description:
        "If the deployment was blocked because its commit author isn't a member or is a Viewer, add them to the team as a Developer so the redeploy can build. This may add a paid seat to the team",
      type: Boolean,
      deprecated: false,
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Rebuild and deploy an existing deployment using id or url',
      value: `${packageName} redeploy my-deployment.vercel.app`,
    },
    {
      name: 'Write Deployment URL to a file',
      value: `${packageName} redeploy my-deployment.vercel.app > deployment-url.txt`,
    },
    {
      name: 'Rebuild and deploy an existing deployment to a specific environment',
      value: `${packageName} redeploy my-deployment.vercel.app --environment preview`,
    },
    {
      name: 'Redeploy a blocked deployment and add its commit author to the team',
      value: `${packageName} redeploy my-deployment.vercel.app --approve-commit-author`,
    },
  ],
} as const;
