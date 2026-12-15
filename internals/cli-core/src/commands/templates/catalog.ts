import { MAX_SEARCH_QUERY_LENGTH } from '../../util/vercel-content';
import { z } from 'zod';
import fetch from '../../util/fetch';
import { templateCatalogSchema } from './catalog-schema';
import { TemplateError } from './errors';
import { AGENT_REASON } from '../../util/agent-output-constants';
import type { JsonWarning } from '../../util/json-output';

const summarySchema = templateCatalogSchema.omit({
  manifest: true,
  overview: true,
});
const searchSchema = z.object({
  templates: z.array(summarySchema),
  page: z.number().int(),
  limit: z.number().int(),
  hasMore: z.boolean(),
});

function catalogUrl(path: string): string {
  const base =
    process.env.VERCEL_TEMPLATES_API_URL ??
    'https://vercel.com/api/templates/v1';
  let url: URL;
  try {
    url = new URL(base);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Invalid catalog URL');
  } catch {
    throw new TemplateError(
      'invalid_config',
      'VERCEL_TEMPLATES_API_URL must be an HTTP or HTTPS catalog base URL without credentials, a query, or a fragment.'
    );
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/`;
  return new URL(path, url).href;
}

async function request(path: string, exactTemplate = false) {
  const response = await fetch(catalogUrl(path), {
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  });
  if (!response.ok)
    throw new TemplateError(
      response.status === 400
        ? 'invalid_arguments'
        : response.status === 404 && exactTemplate
          ? 'not_found'
          : response.status === 429
            ? 'rate_limited'
            : 'service_unavailable',
      response.status === 400
        ? 'Invalid catalog query or filter. Check the template slug, filter slugs, and pagination options.'
        : response.status === 404 && exactTemplate
          ? 'Template not found.'
          : 'The template catalog is not available. Check the catalog endpoint and try again.'
    );
  return response.json();
}
export async function getTemplate(identifier: string) {
  if (
    !identifier ||
    identifier.length > 200 ||
    /[\s/\\\x00-\x1f]/.test(identifier)
  )
    throw new TemplateError(
      'invalid_arguments',
      'Provide an exact template slug or ID.'
    );
  const result = z
    .object({ template: templateCatalogSchema })
    .parse(
      await request(`templates/${encodeURIComponent(identifier)}`, true)
    ).template;
  return supportedKind(result);
}
export async function searchCatalog(
  query: string,
  flags: Record<string, unknown>
) {
  const params = new URLSearchParams({ search: query });
  if (flags['--next'] !== undefined)
    params.set('page', String(flags['--next']));
  for (const key of ['framework', 'type', 'limit'])
    if (flags[`--${key}`] !== undefined)
      params.set(key, String(flags[`--${key}`]));
  const limit = Number(params.get('limit') ?? 20);
  const page = Number(params.get('page') ?? 0);
  if (
    query.length > MAX_SEARCH_QUERY_LENGTH ||
    !/^\d+$/.test(params.get('limit') ?? '20') ||
    !/^\d+$/.test(params.get('page') ?? '0') ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    !Number.isInteger(page) ||
    page < 0 ||
    page > 100
  )
    throw new TemplateError(
      'invalid_arguments',
      `Use a positive integer for --limit, a catalog cursor from --next, and a query of at most ${MAX_SEARCH_QUERY_LENGTH} characters.`
    );
  const warnings: JsonWarning[] = [];
  if (limit > 100) {
    params.set('limit', '100');
    warnings.push({
      reason: AGENT_REASON.LIMIT_CLAMPED,
      message: `--limit ${limit} is above the maximum of 100. Using 100.`,
    });
  }
  const result = searchSchema.parse(await request(`search?${params}`));
  return {
    ...result,
    templates: result.templates.map(supportedKind),
    next: result.hasMore ? String(result.page + 1) : null,
    ...(warnings.length ? { warnings } : {}),
  };
}

const SUPPORTED_KINDS = new Set(['application']);
const INELIGIBLE_FALLBACK_REASON =
  'This template cannot be deployed through the CLI.';

function supportedKind<
  T extends {
    kind: string;
    deployment: { eligible: boolean; reasons: string[] };
  },
>(entry: T): T {
  if (!SUPPORTED_KINDS.has(entry.kind))
    return {
      ...entry,
      deployment: {
        eligible: false,
        reasons: [
          ...entry.deployment.reasons,
          'This template kind is not supported by this CLI version.',
        ],
      },
    };
  if (!entry.deployment.eligible && !entry.deployment.reasons.length)
    return {
      ...entry,
      deployment: { eligible: false, reasons: [INELIGIBLE_FALLBACK_REASON] },
    };
  return entry;
}
