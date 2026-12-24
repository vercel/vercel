import {
  environmentOption,
  formatOption,
  jsonOption,
  projectOption,
  sinceOption,
  untilOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

export const schemaSubcommand = {
  name: 'schema',
  aliases: [],
  description: 'List available metrics or inspect a specific metric.',
  arguments: [{ name: 'metric-or-prefix', required: false }],
  options: [
    {
      ...projectOption,
      description:
        'Filter custom metrics and their dimensions by project name or ID (default: all team projects)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List all metrics',
      value: `${packageName} metrics schema`,
    },
    {
      name: 'List metrics for a specific project',
      value: `${packageName} metrics schema --project my-app`,
    },
    {
      name: 'Show metric details',
      value: `${packageName} metrics schema vercel.function_invocation`,
    },
    {
      name: 'Schema as JSON for agents',
      value: `${packageName} metrics schema vercel.request.count --json`,
    },
  ],
} as const;

// Example for the `--data` help section. It leaves out `timeRange` and
// `scope` so it runs as written: --since and the linked project fill them.
const DATA_QUERY_EXAMPLE = [
  '{',
  '  "metrics": {',
  '    "errors": {',
  '      "metric": "vercel.function_invocation.count",',
  '      "aggregation": "count",',
  '      "filter": "httpStatus >= 500"',
  '    },',
  '    "total": {',
  '      "metric": "vercel.function_invocation.count",',
  '      "aggregation": "count"',
  '    }',
  '  },',
  '  "formulas": { "errorRate": "errors / total * 100" },',
  '  "outputs": ["errorRate"],',
  '  "groupBy": ["route"],',
  '  "bucketSeconds": 3600,',
  '  "seriesSelection": {',
  '    "limit": 5,',
  '    "mode": "exact",',
  '    "rankBy": [{ "metric": "total", "direction": "desc" }]',
  '  }',
  '}',
];

// Example for a `unique` metric with --data: unlike the --aggregation
// unique/<DIM> form, it names the dimension in `dimensions`.
const VIEWS_PER_VISITOR_QUERY = {
  metrics: {
    views: { metric: 'vercel.analytics.page_view.count', aggregation: 'count' },
    visitors: {
      metric: 'vercel.analytics.page_view.count',
      aggregation: 'unique',
      dimensions: ['visitorId'],
    },
  },
  formulas: { viewsPerVisitor: 'views / visitors' },
};

export const metricsCommand = {
  name: 'metrics',
  aliases: [],
  description: 'Query observability metrics for your Vercel project or team.',
  arguments: [{ name: 'metric-id', required: false }],
  subcommands: [
    // Hidden placeholder so the help synopsis renders [command] as optional
    // (help.ts treats `command` as required unless a subcommand has `default: true`)
    {
      name: 'query',
      aliases: [],
      description: '',
      default: true,
      hidden: true,
      arguments: [],
      options: [],
      examples: [],
    },
    schemaSubcommand,
  ],
  options: [
    {
      name: 'aggregation',
      shorthand: null,
      deprecatedShorthand: 'a',
      type: String,
      deprecated: false,
      description:
        'Aggregation function (default: sum for counts/bytes/currency, avg for durations/memory/ratios)',
      argument: 'FN',
    },
    {
      name: 'group-by',
      shorthand: null,
      type: [String],
      deprecated: false,
      description: 'Dimensions to group by (repeatable)',
      argument: 'DIM',
    },
    {
      name: 'limit',
      shorthand: 'n',
      deprecatedShorthand: 'l',
      type: Number,
      deprecated: false,
      description: 'Max groups per time bucket (default: 10)',
      argument: 'N',
    },
    {
      name: 'order-by',
      shorthand: null,
      type: String,
      deprecated: false,
      description:
        'Order grouped results by value or count (default: count, or value when count is unsupported)',
      argument: 'value|count',
    },
    {
      name: 'order',
      shorthand: null,
      type: String,
      deprecated: false,
      description:
        'Order direction for grouped results: asc or desc (default: desc)',
      argument: 'asc|desc',
    },
    {
      name: 'query',
      shorthand: 'q',
      type: [String],
      deprecated: false,
      description: 'KQL filter expression (repeatable, ANDed together)',
      argument: 'TEXT',
    },
    // Hidden: `--filter` and `-f` are the old names of `--query`.
    {
      name: 'filter',
      shorthand: 'f',
      type: [String],
      deprecated: true,
      description: 'Deprecated alias for `--query`',
      argument: 'EXPR',
    },
    {
      name: 'data',
      shorthand: null,
      type: String,
      deprecated: false,
      description:
        'Query with several metrics and formulas as JSON, or - to read it from stdin. Replaces the metric argument and query-shape options; --project, --all, --since, and --until still apply. See "Query (--data)" below',
      argument: 'JSON',
    },
    {
      ...environmentOption,
      description:
        'Limit the query to one environment, such as production or preview',
    },
    {
      name: 'prod',
      shorthand: null,
      type: Boolean,
      deprecated: true,
      description: 'Deprecated alias for `--environment production`',
    },
    {
      ...sinceOption,
      description: `${sinceOption.description} (default: 1h ago)`,
    },
    untilOption,
    {
      name: 'granularity',
      shorthand: null,
      deprecatedShorthand: 'g',
      type: String,
      deprecated: false,
      description:
        'Time bucket size: 1m, 5m, 15m, 1h, 4h, 1d (default: auto; raised when too fine for the time range)',
      argument: 'SIZE',
    },
    {
      name: 'bucket-timezone',
      shorthand: null,
      type: String,
      deprecated: false,
      description:
        'IANA timezone for calendar bucket alignment only; does not shift --since/--until or output timestamps (e.g., Europe/Paris)',
      argument: 'ZONE',
    },
    {
      ...projectOption,
      shorthand: 'p',
    },
    {
      name: 'all',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Query across all projects for the team',
    },
    formatOption,
    jsonOption,
  ],
  helpSections: [
    {
      title: 'Query (--data)',
      placement: 'afterOptions',
      rows: [
        {
          syntax: 'metrics.<alias>',
          description:
            'Required. { metric, aggregation, filter? } with a KQL filter; also accepts per and normalize, or dimensions for unique',
        },
        {
          syntax: 'formulas.<alias>',
          description: 'Arithmetic over metric aliases, such as errors / total',
        },
        {
          syntax: 'outputs',
          description: 'Metric or formula aliases to return',
        },
        { syntax: 'groupBy', description: 'Dimensions to split results by' },
        { syntax: 'filter', description: 'KQL filter applied to every metric' },
        {
          syntax: 'bucketSeconds',
          description: 'Bucket width for a time series; omit for totals only',
        },
        {
          syntax: 'orderBy, rowLimit',
          description: 'Order and limit a totals-only query',
        },
        {
          syntax: 'seriesSelection',
          description: 'Top-N series; needs bucketSeconds and groupBy',
        },
        {
          syntax: 'timeRange',
          description:
            '{ start, end } in RFC 3339 (default: --since and --until)',
        },
        {
          syntax: 'scope',
          description:
            '{ ownerId, projectIds? } with IDs, not names (default: the linked project, --project <NAME_OR_ID>, or --all, in the --scope team)',
        },
      ],
      body: [
        '',
        'A unique aggregation counts distinct values of a dimension. Set "aggregation": "unique" with "dimensions", such as ["visitorId"]. The unique/<DIM> form works only with --aggregation.',
        '',
        `Run \`${packageName} metrics schema <metric>\` for metric IDs, aggregations, and dimensions. The API reports limits and invalid combinations as errors that name the field.`,
      ],
    },
    {
      title: 'Query example (--data)',
      placement: 'afterOptions',
      preformatted: true,
      body: [
        ...DATA_QUERY_EXAMPLE,
        '',
        {
          command: `cat query.json | ${packageName} metrics --since 24h --data -`,
        },
      ],
    },
  ],
  examples: [
    {
      name: '5xx errors by error code in the last hour',
      value: `${packageName} metrics vercel.function_invocation.count --query "httpStatus >= 500" --group-by errorCode --since 1h`,
    },
    {
      name: 'Function invocations by HTTP status code',
      value: `${packageName} metrics vercel.function_invocation.count --group-by httpStatus --since 6h`,
    },
    {
      name: 'Function duration by route',
      value: `${packageName} metrics vercel.function_invocation.function_duration_ms --aggregation avg --group-by route --since 1h`,
    },
    {
      name: 'AI Gateway costs by provider',
      value: `${packageName} metrics vercel.ai_gateway.request.cost --aggregation sum --group-by aiProvider --since 7d`,
    },
    {
      name: 'Core Web Vitals (LCP) by route',
      value: `${packageName} metrics vercel.speed_insights.lcp_ms --aggregation p75 --environment production --group-by route --since 7d`,
    },
    {
      name: 'Routes with the lowest p75 LCP',
      value: `${packageName} metrics vercel.speed_insights.lcp_ms --aggregation p75 --environment production --group-by route --since 7d --order-by value --order asc`,
    },
    {
      name: 'Daily pageviews',
      value: `${packageName} metrics vercel.analytics.page_view.count --since 7d --granularity 1d`,
    },
    {
      name: 'Visitors time series from the top 5 countries',
      value: `${packageName} metrics vercel.analytics.page_view.count --aggregation unique/visitorId --group-by country --since 1d --granularity 1h --limit 5`,
    },
    {
      name: 'Daily bounced visitors (visitors with exactly one page view)',
      value: `${packageName} metrics vercel.analytics.page_view.count --aggregation singleton/visitorId --since 7d --granularity 1d`,
    },
    {
      name: 'Page views per unique visitor with a --data query',
      value: `${packageName} metrics --project acme-web --since 7d --data '${JSON.stringify(VIEWS_PER_VISITOR_QUERY)}'`,
    },
    {
      name: 'List available metrics',
      value: `${packageName} metrics schema`,
    },
    {
      name: 'Function executions matching an API route',
      value: `${packageName} metrics vercel.function_invocation.count --query 'route:"/api"' --group-by route --since 1h`,
    },
    {
      name: 'Function executions matching multiple filters',
      value: `${packageName} metrics vercel.function_invocation.count --query "httpStatus >= 500" --query 'route:"/api"' --since 1h`,
    },
    {
      name: 'Show schema for a metric prefix',
      value: `${packageName} metrics schema vercel.request`,
    },
    {
      name: 'Team-wide function executions by project',
      value: `${packageName} metrics --all vercel.function_invocation.count --group-by projectId --since 24h`,
    },
  ],
} as const;
