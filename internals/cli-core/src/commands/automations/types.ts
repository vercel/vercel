export type AutomationSource = 'builtin' | 'repository' | 'api';
export type AutomationStatus = 'enabled' | 'disabled';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'revoked';
export type ExecutionStatus =
  | 'not_started'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type PlanStepStatus =
  | 'not_started'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped';
export type TriggerType = 'event' | 'cron' | 'manual';

export interface PermissionSet {
  vercel?: {
    baseline?: string;
    scopes: string[];
    resources?: string[];
  };
  github?: {
    baseline?: string;
    repositories?: string[];
    resources?: string[];
    scopes: string[];
  };
  [provider: string]: unknown;
}

export interface ApproverRecord {
  userId: string;
  approvedAt: string;
  grantedPermissions: PermissionSet;
}

export interface Capability {
  allowed: boolean;
  reason?: string;
  link?: string;
  warning?: string;
}

export interface AutomationCapabilities {
  replaceScript: Capability;
  delete: Capability;
  setConfig: Capability;
  setStatus: Capability;
  runManually: Capability;
}

export interface AutomationTrigger {
  id?: string;
  type: TriggerType;
  schedule?: string;
  event?: string;
  filter?: Record<string, unknown>;
  inputSchema?: Record<string, Record<string, unknown>>;
}

export interface AutomationConfig {
  schema: Record<string, Record<string, unknown>>;
  values: Record<string, unknown>;
}

export interface AutomationRepository {
  name: string;
  path: string;
  ref: string;
  commit: string;
  syncError: string | null;
}

export interface PlanTemplate {
  id: string;
  automationId: string;
  scriptDigest: string;
  approval: ApprovalStatus;
  requestedPermissions: PermissionSet;
  missingPermissions: PermissionSet;
  approvers: ApproverRecord[];
  steps: Array<{ id: string; title: string; description?: string }>;
  links?: {
    dashboard?: string;
  };
}

export interface Automation {
  id: string;
  name: string;
  package?: string;
  description: string | null;
  source?: AutomationSource;
  status: AutomationStatus;
  triggers: AutomationTrigger[];
  config: AutomationConfig;
  planTemplate: PlanTemplate;
  capabilities: AutomationCapabilities;
  repository?: AutomationRepository;
  script?: string;
  etag?: string;
  revision?: string;
  links: {
    dashboard?: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface PlanStepToolCall {
  id?: string;
  stepId?: string;
  name: string;
  status?: string;
  input?: unknown;
  output?: unknown;
  startedAt?: string;
  completedAt?: string;
}

export interface PlanStep {
  id: string;
  title: string;
  description?: string;
  status: PlanStepStatus;
  logs?: string[];
  toolCalls?: PlanStepToolCall[];
}

export interface Plan {
  id: string;
  kind: 'execution' | 'proposed';
  title: string;
  description?: string | null;
  automationId: string;
  runId: string;
  planTemplateId?: string;
  approval: ApprovalStatus;
  execution: ExecutionStatus;
  requestedPermissions: PermissionSet;
  missingPermissions: PermissionSet;
  approvers: ApproverRecord[];
  rejection?: {
    userId?: string;
    message?: string;
    rejectedAt?: string;
  };
  expiresAt?: string;
  steps: PlanStep[];
  links: {
    dashboard?: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface ProposedPlanSummary {
  id: string;
  title: string;
  approval: ApprovalStatus;
  execution: ExecutionStatus;
}

export interface RunSubject {
  type: string;
  id: string;
  name?: string;
}

export interface RunTrigger {
  type: TriggerType;
  event?: string;
  schedule?: string;
  scheduledAt?: string;
  input?: Record<string, unknown> | string;
}

export interface Run {
  id: string;
  automation: {
    id: string;
    name: string;
  };
  planTemplateId?: string;
  scriptDigest?: string;
  status: RunStatus;
  trigger: RunTrigger;
  subjects: RunSubject[];
  startedAt: string;
  completedAt?: string;
  plan?: Plan;
  proposedPlans: ProposedPlanSummary[];
  result?: unknown;
  error?: {
    message: string;
    stepId?: string;
  };
  links: {
    dashboard?: string;
  };
}

export interface ValidationIssue {
  field: string;
  reason: string;
  message: string;
  line?: number;
  column?: number;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  meta?: {
    name: string;
    description?: string;
    triggers: Array<{ type: string; event?: string; schedule?: string }>;
    steps: Array<{ id: string; title: string }>;
    permissions: PermissionSet;
    config?: Record<string, Record<string, unknown>>;
  };
}

export class MalformedApiResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedApiResponseError';
  }
}

export interface ListPage<T> {
  items: T[];
  pagination: {
    next: string | null;
  };
}

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawRecord)
    : undefined;
}

function asTimestampIso(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return undefined;
}

function normalizePermissions(raw: unknown): PermissionSet {
  const rec = asRecord(raw);
  return rec ? ({ ...rec } as PermissionSet) : {};
}

function normalizeApprovers(raw: unknown): ApproverRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => asRecord(item))
    .filter((item): item is RawRecord => Boolean(item))
    .map(item => ({
      userId: String(item.userId ?? ''),
      approvedAt: asTimestampIso(item.approvedAt) ?? '',
      grantedPermissions: normalizePermissions(item.grantedPermissions),
    }));
}

function requireNonEmptyId(rec: RawRecord, resource: string): string {
  if (typeof rec.id !== 'string' || rec.id.length === 0) {
    throw new MalformedApiResponseError(
      `The Vercel API returned ${resource} without an id.`
    );
  }
  return rec.id;
}

function normalizeAutomationStatus(raw: unknown): AutomationStatus {
  if (raw === 'enabled' || raw === 'disabled') {
    return raw;
  }
  throw new MalformedApiResponseError(
    'The Vercel API returned an unexpected automation status.'
  );
}

function normalizeApprovalStatus(raw: unknown): ApprovalStatus {
  if (
    raw === 'approved' ||
    raw === 'pending' ||
    raw === 'rejected' ||
    raw === 'revoked'
  ) {
    return raw;
  }
  throw new MalformedApiResponseError(
    'The Vercel API returned an unexpected approval status.'
  );
}

function normalizeExecutionStatus(raw: unknown): ExecutionStatus {
  if (
    raw === 'not_started' ||
    raw === 'running' ||
    raw === 'completed' ||
    raw === 'failed' ||
    raw === 'cancelled'
  ) {
    return raw;
  }
  throw new MalformedApiResponseError(
    'The Vercel API returned an unexpected Plan execution status.'
  );
}

function normalizeStepStatus(raw: unknown): PlanStepStatus {
  if (
    raw === 'not_started' ||
    raw === 'running' ||
    raw === 'completed' ||
    raw === 'failed' ||
    raw === 'skipped'
  ) {
    return raw;
  }
  throw new MalformedApiResponseError(
    'The Vercel API returned an unexpected step status.'
  );
}

function normalizeRunStatus(raw: unknown): RunStatus {
  if (
    raw === 'running' ||
    raw === 'completed' ||
    raw === 'failed' ||
    raw === 'cancelled'
  ) {
    return raw;
  }
  throw new MalformedApiResponseError(
    'The Vercel API returned an unexpected run status.'
  );
}

/**
 * Reads a server-declared capability entry. Missing entries default closed
 * (`{ allowed: false }`) so the CLI never infers permissions or editability
 * from `source`, IDs, or triggers.
 */
function normalizeCapability(raw: unknown): Capability {
  const rec = asRecord(raw);
  if (!rec) return { allowed: false };
  return {
    allowed: rec.allowed === true,
    ...(typeof rec.reason === 'string' ? { reason: rec.reason } : {}),
    ...(typeof rec.link === 'string' ? { link: rec.link } : {}),
    ...(typeof rec.warning === 'string' ? { warning: rec.warning } : {}),
  };
}

function normalizeTriggers(raw: unknown): AutomationTrigger[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => asRecord(item))
    .filter((item): item is RawRecord => Boolean(item))
    .map(item => {
      const type =
        item.type === 'cron' || item.type === 'event' || item.type === 'manual'
          ? item.type
          : 'manual';
      const inputSchema = asRecord(item.inputSchema) as
        | Record<string, Record<string, unknown>>
        | undefined;
      return {
        ...(typeof item.id === 'string' ? { id: item.id } : {}),
        type,
        ...(typeof item.schedule === 'string'
          ? { schedule: item.schedule }
          : {}),
        ...(typeof item.event === 'string' ? { event: item.event } : {}),
        ...(asRecord(item.filter) ? { filter: asRecord(item.filter) } : {}),
        ...(inputSchema ? { inputSchema } : {}),
      };
    });
}

/** Parses an Automation resource from the Automations API response. */
export function normalizeAutomation(raw: unknown): Automation {
  const rec = asRecord(raw);
  if (!rec) {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed automation response.'
    );
  }
  const id = requireNonEmptyId(rec, 'an automation');
  const name = String(rec.name ?? id);
  const source: AutomationSource | undefined =
    rec.source === 'builtin' ||
    rec.source === 'repository' ||
    rec.source === 'api'
      ? rec.source
      : undefined;

  const status = normalizeAutomationStatus(rec.status);
  const triggers = normalizeTriggers(rec.triggers);

  const rawConfig = asRecord(rec.config);
  const rawConfigValues = asRecord(rec.configValues);
  const isWrappedConfig =
    rawConfig !== undefined &&
    (asRecord(rawConfig.schema) !== undefined ||
      asRecord(rawConfig.values) !== undefined);
  const config: AutomationConfig = isWrappedConfig
    ? {
        schema: (asRecord(rawConfig?.schema) ?? {}) as Record<
          string,
          Record<string, unknown>
        >,
        values: (asRecord(rawConfig?.values) ??
          rawConfigValues ??
          {}) as Record<string, unknown>,
      }
    : {
        schema: (rawConfig ?? {}) as Record<string, Record<string, unknown>>,
        values: (rawConfigValues ?? {}) as Record<string, unknown>,
      };

  if (
    rec.planTemplate !== undefined &&
    rec.planTemplate !== null &&
    !asRecord(rec.planTemplate)
  ) {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed automation plan template.'
    );
  }
  const rawTemplate = asRecord(rec.planTemplate);
  const templateSteps = Array.isArray(rawTemplate?.steps)
    ? rawTemplate.steps
        .map(step => asRecord(step))
        .filter((step): step is RawRecord => Boolean(step))
        .map(step => ({
          id: String(step.id ?? ''),
          title: String(step.title ?? step.id ?? ''),
          ...(typeof step.description === 'string'
            ? { description: step.description }
            : {}),
        }))
    : [];

  const templateLinks = asRecord(rawTemplate?.links);
  const planTemplate: PlanTemplate = {
    id: String(rawTemplate?.id ?? ''),
    automationId: String(rawTemplate?.automationId ?? id),
    scriptDigest: String(rawTemplate?.scriptDigest ?? ''),
    approval: rawTemplate
      ? normalizeApprovalStatus(
          rawTemplate.approval ?? rawTemplate.approvalStatus
        )
      : 'pending',
    requestedPermissions: normalizePermissions(
      rawTemplate?.requestedPermissions ?? rawTemplate?.permissions
    ),
    missingPermissions: normalizePermissions(rawTemplate?.missingPermissions),
    approvers: normalizeApprovers(rawTemplate?.approvers),
    steps: templateSteps,
    ...(templateLinks
      ? {
          links: {
            ...(typeof templateLinks.dashboard === 'string'
              ? { dashboard: templateLinks.dashboard }
              : {}),
          },
        }
      : {}),
  };

  const rawCaps = asRecord(rec.capabilities);
  const capabilities: AutomationCapabilities = {
    replaceScript: normalizeCapability(rawCaps?.replaceScript),
    delete: normalizeCapability(rawCaps?.delete),
    setConfig: normalizeCapability(rawCaps?.setConfig),
    setStatus: normalizeCapability(rawCaps?.setStatus),
    runManually: normalizeCapability(rawCaps?.runManually),
  };

  const rawRepo = asRecord(rec.repository);
  const repository: AutomationRepository | undefined = rawRepo
    ? {
        name: String(rawRepo.name ?? ''),
        path: String(rawRepo.path ?? ''),
        ref: String(rawRepo.ref ?? ''),
        commit: String(rawRepo.commit ?? ''),
        syncError:
          typeof rawRepo.syncError === 'string' ? rawRepo.syncError : null,
      }
    : undefined;

  const rawLinks = asRecord(rec.links);
  const links: { dashboard?: string } = {
    ...(typeof rawLinks?.dashboard === 'string'
      ? { dashboard: rawLinks.dashboard }
      : {}),
  };

  return {
    id,
    name,
    ...(typeof rec.package === 'string' ? { package: rec.package } : {}),
    description: typeof rec.description === 'string' ? rec.description : null,
    ...(source !== undefined ? { source } : {}),
    status,
    triggers,
    config,
    planTemplate,
    capabilities,
    ...(repository ? { repository } : {}),
    ...(typeof rec.script === 'string' ? { script: rec.script } : {}),
    ...(typeof rec.etag === 'string' ? { etag: rec.etag } : {}),
    ...(typeof rec.revision === 'string'
      ? { revision: rec.revision }
      : typeof rec.version === 'string'
        ? { revision: rec.version }
        : {}),
    links,
    ...(asTimestampIso(rec.createdAt)
      ? { createdAt: asTimestampIso(rec.createdAt) }
      : {}),
    ...(asTimestampIso(rec.updatedAt)
      ? { updatedAt: asTimestampIso(rec.updatedAt) }
      : {}),
  };
}

/** Parses an execution or proposed Plan resource from the Automations API response. */
export function normalizePlan(raw: unknown): Plan {
  const rec = asRecord(raw);
  if (!rec) {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed Plan response.'
    );
  }
  const id = requireNonEmptyId(rec, 'a Plan');
  const rawSteps = Array.isArray(rec.steps) ? rec.steps : [];

  const steps: PlanStep[] = rawSteps
    .map(step => asRecord(step))
    .filter((step): step is RawRecord => Boolean(step))
    .map(step => {
      const stepId = String(step.id ?? '');
      const logs = Array.isArray(step.logs)
        ? step.logs.map(entry => String(entry))
        : undefined;
      const toolCalls: PlanStepToolCall[] | undefined = Array.isArray(
        step.toolCalls
      )
        ? step.toolCalls
            .map(call => asRecord(call))
            .filter((call): call is RawRecord => Boolean(call))
            .map(call => ({
              ...(typeof call.id === 'string' ? { id: call.id } : {}),
              ...(typeof call.stepId === 'string'
                ? { stepId: call.stepId }
                : {}),
              name: String(call.name ?? ''),
              ...(typeof call.status === 'string'
                ? { status: call.status }
                : {}),
              ...(call.input !== undefined ? { input: call.input } : {}),
              ...(call.output !== undefined ? { output: call.output } : {}),
              ...(asTimestampIso(call.startedAt)
                ? { startedAt: asTimestampIso(call.startedAt) }
                : {}),
              ...(asTimestampIso(call.completedAt)
                ? { completedAt: asTimestampIso(call.completedAt) }
                : {}),
            }))
        : undefined;
      return {
        id: stepId,
        title: String(step.title ?? stepId),
        ...(typeof step.description === 'string'
          ? { description: step.description }
          : {}),
        status: normalizeStepStatus(step.status),
        ...(logs !== undefined ? { logs } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
      };
    });

  const rawRejection = asRecord(rec.rejection);
  const rejection = rawRejection
    ? {
        ...(typeof rawRejection.userId === 'string'
          ? { userId: rawRejection.userId }
          : {}),
        ...(typeof rawRejection.message === 'string'
          ? { message: rawRejection.message }
          : {}),
        ...(asTimestampIso(rawRejection.rejectedAt)
          ? { rejectedAt: asTimestampIso(rawRejection.rejectedAt) }
          : {}),
      }
    : undefined;

  const rawLinks = asRecord(rec.links);

  return {
    id,
    kind: rec.kind === 'execution' ? 'execution' : 'proposed',
    title: String(rec.title ?? ''),
    ...(rec.description !== undefined
      ? {
          description:
            typeof rec.description === 'string' ? rec.description : null,
        }
      : {}),
    automationId: String(rec.automationId ?? ''),
    runId: String(rec.runId ?? ''),
    ...(typeof rec.planTemplateId === 'string'
      ? { planTemplateId: rec.planTemplateId }
      : {}),
    approval: normalizeApprovalStatus(rec.approval ?? rec.approvalStatus),
    execution: normalizeExecutionStatus(rec.execution ?? rec.executionStatus),
    requestedPermissions: normalizePermissions(
      rec.requestedPermissions ?? rec.permissions
    ),
    missingPermissions: normalizePermissions(rec.missingPermissions),
    approvers: normalizeApprovers(rec.approvers),
    ...(rejection ? { rejection } : {}),
    ...(asTimestampIso(rec.expiresAt)
      ? { expiresAt: asTimestampIso(rec.expiresAt) }
      : {}),
    steps,
    links: {
      ...(typeof rawLinks?.dashboard === 'string'
        ? { dashboard: rawLinks.dashboard }
        : {}),
    },
    ...(asTimestampIso(rec.createdAt)
      ? { createdAt: asTimestampIso(rec.createdAt) }
      : {}),
    ...(asTimestampIso(rec.updatedAt)
      ? { updatedAt: asTimestampIso(rec.updatedAt) }
      : {}),
  };
}

/** Parses a Run resource from the Automations API response. */
export function normalizeRun(raw: unknown): Run {
  const rec = asRecord(raw);
  if (!rec) {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed automation run response.'
    );
  }
  const id = requireNonEmptyId(rec, 'an automation run');
  const rawAuto = asRecord(rec.automation);
  const automationId = String(rawAuto?.id ?? rec.automationId ?? '');
  const automationName = String(
    rawAuto?.name ?? rec.automationName ?? automationId
  );

  const rawTrigger = asRecord(rec.trigger) ?? {};
  const triggerType: TriggerType =
    rawTrigger.type === 'event' ||
    rawTrigger.type === 'cron' ||
    rawTrigger.type === 'manual'
      ? rawTrigger.type
      : 'manual';
  const trigger: RunTrigger = {
    type: triggerType,
    ...(typeof rawTrigger.event === 'string'
      ? { event: rawTrigger.event }
      : {}),
    ...(typeof rawTrigger.schedule === 'string'
      ? { schedule: rawTrigger.schedule }
      : {}),
    ...(asTimestampIso(rawTrigger.scheduledAt)
      ? { scheduledAt: asTimestampIso(rawTrigger.scheduledAt) }
      : {}),
    ...(rawTrigger.input !== undefined
      ? { input: rawTrigger.input as Record<string, unknown> | string }
      : {}),
  };

  const subjects: RunSubject[] = Array.isArray(rec.subjects)
    ? rec.subjects
        .map(s => asRecord(s))
        .filter((s): s is RawRecord => Boolean(s))
        .map(s => ({
          type: String(s.type ?? ''),
          id: String(s.id ?? ''),
          ...(typeof s.name === 'string' ? { name: s.name } : {}),
        }))
    : [];

  const rawPlan = asRecord(rec.plan);
  const plan = rawPlan ? normalizePlan(rawPlan) : undefined;

  const proposedPlans: ProposedPlanSummary[] = Array.isArray(rec.proposedPlans)
    ? rec.proposedPlans
        .map(p => asRecord(p))
        .filter((p): p is RawRecord => Boolean(p))
        .map(p => ({
          id: requireNonEmptyId(p, 'a proposed Plan'),
          title: String(p.title ?? ''),
          approval: normalizeApprovalStatus(p.approval ?? p.approvalStatus),
          execution: normalizeExecutionStatus(p.execution ?? p.executionStatus),
        }))
    : [];

  const rawError = asRecord(rec.error);
  const error = rawError
    ? {
        message: String(rawError.message ?? 'Run failed.'),
        ...(typeof rawError.stepId === 'string'
          ? { stepId: rawError.stepId }
          : {}),
      }
    : typeof rec.error === 'string' && rec.error.length > 0
      ? { message: rec.error }
      : undefined;

  const rawLinks = asRecord(rec.links);
  const startedAt = asTimestampIso(rec.startedAt) ?? '';
  const completedAt = asTimestampIso(rec.completedAt);

  return {
    id,
    automation: {
      id: automationId,
      name: automationName,
    },
    ...(typeof rec.planTemplateId === 'string'
      ? { planTemplateId: rec.planTemplateId }
      : {}),
    ...(typeof rec.scriptDigest === 'string'
      ? { scriptDigest: rec.scriptDigest }
      : {}),
    status: normalizeRunStatus(rec.status),
    trigger,
    subjects,
    startedAt,
    ...(completedAt ? { completedAt } : {}),
    ...(plan ? { plan } : {}),
    proposedPlans,
    ...(rec.result !== undefined ? { result: rec.result } : {}),
    ...(error ? { error } : {}),
    links: {
      ...(typeof rawLinks?.dashboard === 'string'
        ? { dashboard: rawLinks.dashboard }
        : {}),
    },
  };
}

export function normalizeValidationResult(raw: unknown): ValidationResult {
  const rec = asRecord(raw);
  if (!rec || typeof rec.valid !== 'boolean') {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed validation response.'
    );
  }
  if (rec.issues !== undefined && !Array.isArray(rec.issues)) {
    throw new MalformedApiResponseError(
      'The Vercel API returned a malformed validation response.'
    );
  }

  const issues: ValidationIssue[] = (rec.issues ?? []).map(item => {
    const issue = asRecord(item);
    return {
      field:
        typeof issue?.field === 'string' && issue.field.length > 0
          ? issue.field
          : 'script',
      reason:
        typeof issue?.reason === 'string' && issue.reason.length > 0
          ? issue.reason
          : 'invalid_script',
      message:
        typeof issue?.message === 'string' && issue.message.length > 0
          ? issue.message
          : 'Script validation failed.',
      ...(typeof issue?.line === 'number' ? { line: issue.line } : {}),
      ...(typeof issue?.column === 'number' ? { column: issue.column } : {}),
    };
  });

  const rawMeta = asRecord(rec.meta);
  const meta = rawMeta
    ? {
        name: typeof rawMeta.name === 'string' ? rawMeta.name : '',
        ...(typeof rawMeta.description === 'string'
          ? { description: rawMeta.description }
          : {}),
        triggers: Array.isArray(rawMeta.triggers)
          ? rawMeta.triggers
              .map(item => asRecord(item))
              .filter((item): item is RawRecord => Boolean(item))
              .map(item => ({
                type: typeof item.type === 'string' ? item.type : 'manual',
                ...(typeof item.event === 'string'
                  ? { event: item.event }
                  : {}),
                ...(typeof item.schedule === 'string'
                  ? { schedule: item.schedule }
                  : {}),
              }))
          : [],
        steps: Array.isArray(rawMeta.steps)
          ? rawMeta.steps
              .map(item => asRecord(item))
              .filter((item): item is RawRecord => Boolean(item))
              .map(item => ({
                id: String(item.id ?? ''),
                title: String(item.title ?? ''),
              }))
          : [],
        permissions: normalizePermissions(rawMeta.permissions),
        ...(asRecord(rawMeta.config)
          ? {
              config: asRecord(rawMeta.config) as Record<
                string,
                Record<string, unknown>
              >,
            }
          : {}),
      }
    : undefined;

  return {
    valid: rec.valid,
    issues,
    ...(meta ? { meta } : {}),
  };
}
