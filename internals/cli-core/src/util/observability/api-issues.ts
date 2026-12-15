/** One validation issue from an observability API error body's `issues` array. */
export interface ApiIssue {
  message: string;
  path?: string;
}

/**
 * The validation issues an observability API error carries. Validation
 * failures have a generic `message` and put the reasons in `issues`
 * (`[{ path, message }]`), which `APIError` copies from the response body.
 * Malformed bodies yield no issues, and entries without a string `message`
 * are skipped.
 */
export function getApiIssues(error: unknown): ApiIssue[] {
  if (typeof error !== 'object' || error === null) return [];
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  const result: ApiIssue[] = [];
  for (const issue of issues) {
    if (typeof issue !== 'object' || issue === null) continue;
    const { message, path } = issue as { message?: unknown; path?: unknown };
    if (typeof message !== 'string' || message.length === 0) continue;
    result.push(typeof path === 'string' ? { path, message } : { message });
  }
  return result;
}
