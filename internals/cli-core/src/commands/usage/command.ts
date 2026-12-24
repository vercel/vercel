import {
  formatOption,
  jsonOption,
  sinceOption,
  untilOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

export const organizationOption = {
  name: 'organization',
  shorthand: null,
  type: String,
  argument: 'ORGANIZATION',
  deprecated: false,
  description:
    'Show usage for the whole organization, by organization slug or ID, from any team',
} as const;

export const usageCommand = {
  name: 'usage',
  aliases: [],
  summary: 'Show billing usage and costs',
  description:
    'Show billing usage and costs for the current billing cycle or a custom date range',
  arguments: [],
  options: [
    {
      ...sinceOption,
      description:
        'Start time: YYYY-MM-DD (midnight LA time), ISO 8601, or relative, like 7d (default: start of the current billing cycle, or 30 days ago on Hobby)',
    },
    {
      ...untilOption,
      description:
        'End time: YYYY-MM-DD (end of day LA time), ISO 8601, or relative; requires --since (default: now)',
    },
    { name: 'from', shorthand: null, type: String, deprecated: true },
    { name: 'to', shorthand: null, type: String, deprecated: true },
    {
      name: 'breakdown',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      description:
        'Show usage breakdown by time period instead of aggregated totals (daily, weekly, monthly)',
      deprecated: false,
    },
    {
      name: 'group-by',
      shorthand: null,
      type: String,
      argument: 'DIMENSION',
      description:
        'Group usage by a dimension instead of aggregated totals (project, region, team)',
      deprecated: false,
    },
    organizationOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Show usage for the current billing period',
      value: `${packageName} billing usage`,
    },
    {
      name: 'Show usage for a custom date range',
      value: `${packageName} billing usage --since 2025-01-01 --until 2025-01-31`,
    },
    {
      name: 'Show usage for the last 7 days',
      value: `${packageName} billing usage --since 7d`,
    },
    {
      name: 'Show daily usage breakdown',
      value: `${packageName} billing usage --breakdown daily`,
    },
    {
      name: 'Show weekly usage breakdown',
      value: `${packageName} billing usage --breakdown weekly`,
    },
    {
      name: 'Show usage grouped by project',
      value: `${packageName} billing usage --group-by project`,
    },
    {
      name: 'Show usage grouped by region',
      value: `${packageName} billing usage --group-by region`,
    },
    {
      name: 'Show usage for the whole organization',
      value: `${packageName} billing usage --organization acme`,
    },
    {
      name: 'Show organization usage grouped by team',
      value: `${packageName} billing usage --organization acme --group-by team`,
    },
    {
      name: 'Output usage data as JSON',
      value: `${packageName} billing usage --json`,
    },
  ],
} as const;
