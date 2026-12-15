import chalk from 'chalk';
import ms from 'ms';
import type Client from '../../util/client';
import table from '../../util/output/table';
import {
  formatAlignedLabel,
  printAlignedLabel,
} from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import type {
  Automation,
  AutomationTrigger,
  PermissionSet,
  Plan,
  PlanStep,
  Run,
} from './types';

export function printAutomationReceipt(
  verb: string,
  subject: string,
  rows: Array<[string, string]> = [],
  options: { gutter?: string } = {}
): void {
  const gutter = 'gutter' in options ? options.gutter : '✓';
  printAlignedLabel(verb, remoteText(subject), gutter ? { gutter } : {});
  for (const [label, value] of rows) {
    printAlignedLabel(label, remoteText(value));
  }
}

export function formatSourceLabel(automation: Automation): string {
  if (automation.source === 'builtin') {
    return 'Managed by Vercel';
  }
  if (automation.source === 'repository') {
    return automation.repository?.name
      ? remoteText(automation.repository.name)
      : 'Repository';
  }
  if (automation.source === 'api') {
    return 'API';
  }
  return '-';
}

export function formatTriggersSummary(triggers: AutomationTrigger[]): string {
  if (triggers.length === 0) return 'none';
  return triggers
    .map(trigger => {
      if (trigger.type === 'cron') {
        return `cron (${remoteText(trigger.schedule ?? '')})`;
      }
      if (trigger.type === 'event') {
        return `event (${remoteText(trigger.event ?? '')})`;
      }
      return 'manual';
    })
    .join(', ');
}

function extractPermissionStringList(
  value: unknown
): { ok: true; values: string[] } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, values: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false };
  }
  const values: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) {
      return { ok: false };
    }
    values.push(remoteText(item));
  }
  return { ok: true, values };
}

/**
 * Formats a PermissionSet for human review and reports whether every non-empty
 * entry rendered cleanly. Approval flows must fail closed when `complete` is
 * false so a user never approves permissions they did not see in full.
 */
export function formatPermissionsForReview(permissions: PermissionSet): {
  lines: string[];
  complete: boolean;
} {
  const lines: string[] = [];
  let complete = true;

  for (const [provider, raw] of Object.entries(permissions)) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      complete = false;
      continue;
    }

    const safeProvider = remoteText(provider);
    const rec = raw as Record<string, unknown>;

    const scopesRes = extractPermissionStringList(rec.scopes);
    const reposRes = extractPermissionStringList(rec.repositories);
    const resourcesRes = extractPermissionStringList(rec.resources);
    if (!scopesRes.ok || !reposRes.ok || !resourcesRes.ok) {
      complete = false;
    }

    const scopes = scopesRes.ok ? scopesRes.values : [];
    const targets = [
      ...(reposRes.ok ? reposRes.values : []),
      ...(resourcesRes.ok ? resourcesRes.values : []),
    ];

    if (scopes.length > 0) {
      const suffix = targets.length > 0 ? ` (${targets.join(', ')})` : '';
      lines.push(`${safeProvider}: ${scopes.join(', ')}${suffix}`);
    } else if (targets.length > 0) {
      complete = false;
    }

    if (rec.baseline !== undefined && rec.baseline !== null) {
      if (typeof rec.baseline === 'string') {
        if (rec.baseline.length > 0) {
          lines.push(`${safeProvider} baseline: ${remoteText(rec.baseline)}`);
        }
      } else {
        const baselineRes = extractPermissionStringList(rec.baseline);
        if (!baselineRes.ok) {
          complete = false;
        } else if (baselineRes.values.length > 0) {
          lines.push(
            `${safeProvider} baseline: ${baselineRes.values.join(', ')}`
          );
        }
      }
    }

    for (const [resource, resourceScopes] of Object.entries(rec)) {
      if (
        resource === 'scopes' ||
        resource === 'repositories' ||
        resource === 'resources' ||
        resource === 'baseline'
      ) {
        continue;
      }
      if (resourceScopes === undefined || resourceScopes === null) continue;
      const resourceRes = extractPermissionStringList(resourceScopes);
      if (!resourceRes.ok) {
        complete = false;
        continue;
      }
      if (resourceRes.values.length > 0) {
        lines.push(
          `${safeProvider} (${remoteText(resource)}): ${resourceRes.values.join(', ')}`
        );
      }
    }
  }

  return { lines, complete };
}

export function formatPermissionsLines(permissions: PermissionSet): string[] {
  return formatPermissionsForReview(permissions).lines;
}

export function formatTimestamp(
  iso: string | undefined,
  isTTY: boolean
): string {
  if (!iso) return '-';
  if (!isTTY) return iso;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  const diffMs = Math.max(0, Date.now() - parsed);
  if (diffMs < 7 * 24 * 60 * 60 * 1000) {
    return `${ms(diffMs)} ago`;
  }
  return iso.slice(0, 10);
}

export function formatDuration(
  startedAt: string,
  completedAt: string | undefined
): string {
  if (!completedAt) return '-';
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '-';
  return ms(end - start);
}

export function writeTable(
  client: Client,
  headers: string[],
  rows: string[][]
): void {
  if (!client.stdout.isTTY) {
    const lines = [
      headers.join('\t'),
      ...rows.map(row =>
        row.map(cell => cell.replaceAll('\t', ' ')).join('\t')
      ),
    ];
    client.stdout.write(`${lines.join('\n')}\n`);
    return;
  }
  const rendered = table([headers.map(h => chalk.dim(h)), ...rows], { hsep: 3 })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n');
  client.stdout.write(`${rendered}\n`);
}

export function printAutomationsTable(
  client: Client,
  automations: Automation[]
): void {
  const headers = ['ID', 'Name', 'Source', 'Status', 'Approval', 'Triggers'];
  const rows = automations.map(auto => [
    auto.id,
    remoteText(auto.name),
    formatSourceLabel(auto),
    auto.status,
    auto.planTemplate.approval,
    formatTriggersSummary(auto.triggers),
  ]);
  writeTable(client, headers, rows);
}

export function printAutomationDetails(
  client: Client,
  automation: Automation,
  opts: { includeScript?: boolean } = {}
): void {
  const lines: string[] = [];
  const pushRow = (label: string, value: string) =>
    lines.push(formatAlignedLabel(label, value));

  pushRow('Automation ID', remoteText(automation.id));
  pushRow('Name', remoteText(automation.name));
  if (automation.description) {
    pushRow('Description', remoteText(automation.description));
  }
  if (automation.source) {
    pushRow('Source', formatSourceLabel(automation));
  }
  pushRow('Status', automation.status);
  pushRow('Approval', automation.planTemplate.approval);
  pushRow('Triggers', formatTriggersSummary(automation.triggers));

  if (automation.repository) {
    pushRow('Repository', remoteText(automation.repository.name));
    pushRow('Path', remoteText(automation.repository.path));
    pushRow('Ref', remoteText(automation.repository.ref));
    pushRow('Commit', remoteText(automation.repository.commit));
    if (automation.repository.syncError) {
      pushRow('Sync Error', remoteText(automation.repository.syncError));
    }
  }

  const configKeys = Object.keys(automation.config.schema);
  if (configKeys.length > 0) {
    lines.push('', '  Config:');
    for (const key of configKeys) {
      const value =
        automation.config.values[key] ?? automation.config.schema[key]?.default;
      lines.push(
        `    ${remoteText(key)}: ${remoteText(JSON.stringify(value))}`
      );
    }
  }

  const requestedPerms = formatPermissionsLines(
    automation.planTemplate.requestedPermissions
  );
  if (requestedPerms.length > 0) {
    lines.push('', '  Permissions:');
    for (const line of requestedPerms) {
      lines.push(`    ${line}`);
    }
  }

  const missingPerms = formatPermissionsLines(
    automation.planTemplate.missingPermissions
  );
  if (missingPerms.length > 0) {
    lines.push('', '  Missing Permissions:');
    for (const line of missingPerms) {
      lines.push(`    ${line}`);
    }
  }

  if (automation.planTemplate.steps.length > 0) {
    lines.push('', '  Steps:');
    for (const stepItem of automation.planTemplate.steps) {
      lines.push(
        `    ${remoteText(stepItem.id)}  ${remoteText(stepItem.title)}`
      );
    }
  }

  lines.push('', '  Capabilities:');
  for (const [key, cap] of Object.entries(automation.capabilities)) {
    const note = cap.reason ? ` (${remoteText(cap.reason)})` : '';
    const link = cap.link ? ` ${remoteText(cap.link)}` : '';
    lines.push(
      `    ${remoteText(key)}: ${cap.allowed ? 'allowed' : 'blocked'}${note}${link}`
    );
  }

  if (automation.links.dashboard) {
    lines.push('');
    pushRow('Dashboard', remoteText(automation.links.dashboard));
  }

  client.stdout.write(`${lines.join('\n')}\n`);

  if (opts.includeScript && automation.script !== undefined) {
    const renderedScript = client.stdout.isTTY
      ? automation.script
          .split('\n')
          .map(line => remoteText(line))
          .join('\n')
      : automation.script;
    client.stdout.write(
      `\n${renderedScript}${renderedScript.endsWith('\n') ? '' : '\n'}`
    );
  }
}

export function printRunsTable(client: Client, runs: Run[]): void {
  const isTTY = Boolean(client.stdout.isTTY);
  const headers = [
    'Automation Run ID',
    'Automation',
    'Status',
    'Trigger',
    'Started',
    'Duration',
  ];
  const rows = runs.map(run => [
    remoteText(run.id),
    remoteText(run.automation.name),
    run.status,
    run.trigger.type === 'event' && run.trigger.event
      ? `event:${remoteText(run.trigger.event)}`
      : run.trigger.type,
    formatTimestamp(run.startedAt, isTTY),
    formatDuration(run.startedAt, run.completedAt),
  ]);
  writeTable(client, headers, rows);
}

export function printRunDetails(
  client: Client,
  run: Run,
  opts: { stepId?: string } = {}
): void {
  const lines: string[] = [];
  const pushRow = (label: string, value: string) =>
    lines.push(formatAlignedLabel(label, value));

  pushRow('Automation Run ID', remoteText(run.id));
  pushRow(
    'Automation',
    `${remoteText(run.automation.name)} (${remoteText(run.automation.id)})`
  );
  pushRow('Status', run.status);
  pushRow(
    'Trigger',
    run.trigger.type === 'event' && run.trigger.event
      ? `event (${remoteText(run.trigger.event)})`
      : run.trigger.type === 'cron' && run.trigger.schedule
        ? `cron (${remoteText(run.trigger.schedule)})`
        : run.trigger.type
  );
  pushRow('Started', run.startedAt ? remoteText(run.startedAt) : '-');
  if (run.completedAt) {
    pushRow('Completed', remoteText(run.completedAt));
    pushRow('Duration', formatDuration(run.startedAt, run.completedAt));
  }
  if (run.error) {
    pushRow('Error', remoteText(run.error.message));
  }
  if (run.links.dashboard) {
    pushRow('Dashboard', remoteText(run.links.dashboard));
  }

  const steps = run.plan?.steps ?? [];
  if (opts.stepId) {
    const selected = steps.find(s => s.id === opts.stepId);
    if (selected) {
      lines.push(...formatStepDetailLines(selected));
    }
  } else if (steps.length > 0) {
    lines.push('', '  Steps:');
    for (const s of steps) {
      lines.push(
        `    [${s.status}] ${remoteText(s.id)}  ${remoteText(s.title)}`
      );
    }
  }

  if (run.proposedPlans.length > 0) {
    lines.push('', '  Proposed Plans:');
    for (const plan of run.proposedPlans) {
      lines.push(
        `    ${remoteText(plan.id)}  ${remoteText(plan.title)}  (approval: ${plan.approval}, status: ${plan.execution})`
      );
    }
  }

  client.stdout.write(`${lines.join('\n')}\n`);
}

function formatStepDetailLines(stepItem: PlanStep): string[] {
  const lines: string[] = [
    '',
    `  Step ${remoteText(stepItem.id)} — ${remoteText(stepItem.title)}`,
    formatAlignedLabel('Status', stepItem.status),
  ];
  if (stepItem.logs && stepItem.logs.length > 0) {
    lines.push('', '  Logs:');
    for (const line of stepItem.logs) {
      lines.push(`    ${remoteText(line)}`);
    }
  }
  if (stepItem.toolCalls && stepItem.toolCalls.length > 0) {
    lines.push('', '  Tool Calls:');
    for (const call of stepItem.toolCalls) {
      const status = call.status ? ` [${remoteText(call.status)}]` : '';
      lines.push(`    ${remoteText(call.name)}${status}`);
    }
  }
  return lines;
}

export function printPlansTable(client: Client, plans: Plan[]): void {
  const headers = ['Plan ID', 'Title', 'Approval', 'Status', 'Run ID'];
  const rows = plans.map(plan => [
    remoteText(plan.id),
    remoteText(plan.title),
    plan.approval,
    plan.execution,
    plan.runId ? remoteText(plan.runId) : '-',
  ]);
  writeTable(client, headers, rows);
}

export function printPlanDetails(client: Client, plan: Plan): void {
  const lines: string[] = [];
  const pushRow = (label: string, value: string) =>
    lines.push(formatAlignedLabel(label, value));

  pushRow('Plan ID', remoteText(plan.id));
  pushRow('Title', remoteText(plan.title));
  pushRow('Approval', plan.approval);
  pushRow('Status', plan.execution);
  if (plan.automationId) {
    pushRow('Automation ID', remoteText(plan.automationId));
  }
  if (plan.runId) {
    pushRow('Automation Run ID', remoteText(plan.runId));
  }
  if (plan.expiresAt) {
    pushRow('Expires', remoteText(plan.expiresAt));
  }
  if (plan.rejection?.message) {
    pushRow('Rejection', remoteText(plan.rejection.message));
  }

  const requested = formatPermissionsLines(plan.requestedPermissions);
  if (requested.length > 0) {
    lines.push('', '  Requested Permissions:');
    for (const line of requested) {
      lines.push(`    ${line}`);
    }
  }

  const missing = formatPermissionsLines(plan.missingPermissions);
  if (missing.length > 0) {
    lines.push('', '  Missing Permissions:');
    for (const line of missing) {
      lines.push(`    ${line}`);
    }
  }

  if (plan.approvers.length > 0) {
    lines.push('', '  Approvers:');
    for (const approver of plan.approvers) {
      const when = approver.approvedAt
        ? ` (${remoteText(approver.approvedAt)})`
        : '';
      lines.push(`    ${remoteText(approver.userId)}${when}`);
    }
  }

  if (plan.steps.length > 0) {
    lines.push('', '  Steps:');
    for (const s of plan.steps) {
      lines.push(
        `    [${s.status}] ${remoteText(s.id)}  ${remoteText(s.title)}`
      );
    }
  }

  if (plan.links.dashboard) {
    lines.push('');
    pushRow('Dashboard', remoteText(plan.links.dashboard));
  }

  client.stdout.write(`${lines.join('\n')}\n`);
}
