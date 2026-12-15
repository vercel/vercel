/**
 * Global constants for non-interactive agent payloads (status, reason, action).
 * Use these in outputAgentError and outputActionRequired so values stay consistent
 * across commands (redirects, routes, dns, env, etc.) and can be documented as a single source of truth.
 */

export const AGENT_STATUS = {
  ERROR: 'error',
  ACTION_REQUIRED: 'action_required',
  OK: 'ok',
} as const;

/**
 * reason field for agent payloads (why the command failed or needs action).
 * Includes common cross-command values (not_linked, not_found, api_error, etc.)
 * so routes, env, flags, domains can adopt this file when adding non-interactive mode.
 */
export const AGENT_REASON = {
  // Common (use across dns, flags, routes, env, domains, link)
  MISSING_ARGUMENTS: 'missing_arguments',
  INVALID_ARGUMENTS: 'invalid_arguments',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  INTERACTIVE_CONFIRMATION_REQUIRED: 'interactive_confirmation_required',
  LOGIN_REQUIRED: 'login_required',
  /** The API refused the credentials for this request without rejecting the token itself. */
  NOT_AUTHORIZED: 'not_authorized',
  /** A person canceled a prompt, or a signal stopped the command (exit 130 or 128 + n). */
  CANCELED: 'canceled',
  PROJECT_SETTINGS_REQUIRED: 'project_settings_required',
  /** The project's Root Directory setting names a folder that doesn't exist locally. */
  ROOT_DIRECTORY_NOT_FOUND: 'root_directory_not_found',
  NOT_LINKED: 'not_linked',
  NOT_FOUND: 'not_found',
  PROJECT_NOT_FOUND: 'project_not_found',
  MISSING_SCOPE: 'missing_scope',
  SCOPE_NOT_ACCESSIBLE: 'scope_not_accessible',
  /** Agents can't change the team saved for the human (`vercel switch`). */
  AGENT_CANNOT_SWITCH: 'agent_cannot_switch',
  API_ERROR: 'api_error',
  INVALID_REQUEST: 'invalid_request',
  PAYMENT_REQUIRED: 'payment_required',
  DRIVE_NOT_INITIALIZED: 'drive_not_initialized',
  STDIN_ERROR: 'stdin_error',
  RATE_LIMITED: 'rate_limited',
  /** A request never got a response (offline, DNS, timeout). */
  NETWORK_ERROR: 'network_error',
  /** Some of the changes were applied before the command failed. */
  PARTIAL_FAILURE: 'partial_failure',
  /** The project has no connected Git repository. */
  GIT_NOT_CONNECTED: 'git_not_connected',
  /** The launcher couldn't find, download, or install the native binary. */
  NATIVE_BINARY_UNAVAILABLE: 'native_binary_unavailable',
  /** No native binary or JS CLI runs on this OS and architecture. */
  PLATFORM_UNSUPPORTED: 'platform_unsupported',
  /** The OS couldn't start a process, such as the native binary. */
  SPAWN_FAILED: 'spawn_failed',
  /** An argument names a command that doesn't exist. Usage error. */
  UNKNOWN_COMMAND: 'unknown_command',
  /** A command group ran without one of its commands. Usage error. */
  MISSING_COMMAND: 'missing_command',
  // Networking
  PROVISIONING_FAILED: 'provisioning_failed',
  INCOMPLETE_OPERATION: 'incomplete_operation',
  // Flags
  SEGMENT_IN_USE: 'segment_in_use',
  ENTITY_IN_USE: 'entity_in_use',
  // Env
  MISSING_REQUIREMENTS: 'missing_requirements',
  MISSING_NAME: 'missing_name',
  MISSING_VALUE: 'missing_value',
  MISSING_ENVIRONMENT: 'missing_environment',
  ENV_NOT_FOUND: 'env_not_found',
  MULTIPLE_ENVS: 'multiple_envs',
  ENV_FILE_EXISTS: 'env_file_exists',
  /**
   * The env file path goes through a symbolic link, at the file or at a
   * directory; nothing was read or written.
   */
  ENV_FILE_SYMLINK: 'env_file_symlink',
  /**
   * A file that a pull writes is not a regular file, its parent is not a
   * directory, or the project settings path goes through a symbolic link.
   * Keep it equal to the lower-case code of `UnsafeWritePathError`.
   */
  UNSAFE_WRITE_PATH: 'unsafe_write_path',
  GIT_BRANCH_REQUIRED: 'git_branch_required',
  /** The `--git-branch` value is not a branch of the connected Git repository. */
  BRANCH_NOT_FOUND: 'branch_not_found',
  ENV_KEY_SENSITIVE: 'env_key_sensitive',
  // Routes
  AMBIGUOUS_ROUTE: 'ambiguous_route',
  ROUTE_CREATE_FAILED: 'route_create_failed',
  ROUTE_GENERATION_FAILED: 'route_generation_failed',
  // DNS
  DOMAIN_NOT_FOUND: 'domain_not_found',
  /** `--amount` no longer matches the price of a domain purchase or renewal */
  PRICE_CHANGED: 'price_changed',
  EFFECTS_CHANGED: 'effects_changed',
  /** Two selectors (e.g. `VERCEL_ORG_ID` and `--scope`) name different teams */
  CONFLICT: 'conflict',
  DOMAIN_NOT_AVAILABLE: 'domain_not_available',
  TLD_NOT_SUPPORTED: 'tld_not_supported',
  PAYMENT_FAILED: 'payment_failed',
  PAYMENT_AUTHENTICATION_REQUIRED: 'payment_authentication_required',
  /** A charge may or may not have gone through; inspect before retrying */
  UNKNOWN_OUTCOME: 'unknown_outcome',
  /** Another purchase of the domain is in progress; this run sent none */
  PURCHASE_IN_PROGRESS: 'purchase_in_progress',
  DNS_RECORD_NOT_FOUND: 'dns_record_not_found',
  INCOMPLETE_RECORD: 'incomplete_record',
  PERMISSION_DENIED: 'permission_denied',
  INVALID_PORT: 'invalid_port',
  INVALID_DNS_TYPE: 'invalid_dns_type',
  DNS_ADD_FAILED: 'dns_add_failed',
  INVALID_DOMAIN: 'invalid_domain',
  CONFIGURED_CORRECTLY: 'configured_correctly',
  VERIFICATION_NEEDED: 'verification_needed',
  INVALID_CONFIGURATION: 'invalid_configuration',
  DNS_CHANGE_REQUIRED: 'dns_change_required',
  CERTIFICATE_MISSING: 'certificate_missing',
  CERTIFICATE_PENDING: 'certificate_pending',
  CERTIFICATE_CHECK_FAILED: 'certificate_check_failed',
  DNS_CHANGE_RECOMMENDED: 'dns_change_recommended',
  DNSSEC_NEEDS_TO_BE_DISABLED: 'dnssec_needs_to_be_disabled',
  PROJECT_ATTACHMENT_RECOMMENDED: 'project_attachment_recommended',
  PROJECT_DOMAIN_MISSING: 'project_domain_missing',
  /** User must accept marketplace integration terms in the browser before install can continue. */
  INTEGRATION_TERMS_ACCEPTANCE_REQUIRED:
    'integration_terms_acceptance_required',
  /** Marketplace provisioning needs a browser step (plan, billing, or other setup) before the resource exists. */
  INTEGRATION_SETUP_REQUIRED: 'integration_setup_required',
  /** Integration uninstall blocked because team-scoped resources still exist. */
  HAS_RESOURCES: 'has_resources',
  /** User must claim a sandbox marketplace resource (e.g. Stripe, Shopify) in the browser. */
  INTEGRATION_SANDBOX_CLAIM_REQUIRED: 'integration_sandbox_claim_required',
  // Tokens
  CLASSIC_TOKEN_REQUIRED: 'classic_token_required',
  /** Classic token lacks full user/account scope (e.g. team- or product-scoped token). */
  TOKEN_USER_SCOPE_REQUIRED: 'token_user_scope_required',
  // Webhooks
  MISSING_URL: 'missing_url',
  MISSING_EVENTS: 'missing_events',
  INVALID_URL: 'invalid_url',
  INVALID_EVENT: 'invalid_event',
  // AI Gateway
  INVALID_BUDGET: 'invalid_budget',
  INVALID_REFRESH_PERIOD: 'invalid_refresh_period',
  INVALID_EXPIRATION: 'invalid_expiration',
  INVALID_ALERT_THRESHOLDS: 'invalid_alert_thresholds',
  AUTO_ROUTERS_NOT_ENABLED: 'auto_routers_not_enabled',
  /**
   * Every selected agent needs explicit `--agent`/`--all` consent (see the
   * payload's skipped[]). `--yes` does not grant it, so this is deliberately
   * not `confirmation_required` — re-running with --yes would loop forever.
   */
  REQUIRES_CONSENT: 'requires_consent',
  // KMS
  MISSING_ISSUER_ID: 'missing_issuer_id',
  MISSING_KEY: 'missing_key',
  MISSING_KEY_ID: 'missing_key_id',
  MISSING_PROJECT: 'missing_project',
  ISSUER_NOT_FOUND: 'issuer_not_found',
  /** The issuer is provisioned by another Vercel service and is read-only here. */
  ISSUER_MANAGED: 'issuer_managed',
  /** Keys for an imported issuer must be imported too, so `add-key` cannot serve it. */
  ISSUER_REQUIRES_IMPORTED_KEY: 'issuer_requires_imported_key',
  /** Vercel generates the keys for this issuer, so `import-key` cannot serve it. */
  ISSUER_REQUIRES_GENERATED_KEY: 'issuer_requires_generated_key',
  /** Immediate revocation only applies to a key already scheduled for revocation. */
  KEY_NOT_REVOKING: 'key_not_revoking',
  NO_CHANGES_REQUESTED: 'no_changes_requested',
  // Vercel CI
  GIT_REPOSITORY_REQUIRED: 'git_repository_required',
  CI_RUN_NOT_FOUND: 'ci_run_not_found',
  CI_RUN_IN_PROGRESS: 'ci_run_in_progress',
  CI_RUN_NOT_RETRYABLE: 'ci_run_not_retryable',
  // Page Integrity
  PAGE_INTEGRITY_NOT_AVAILABLE: 'page_integrity_not_available',
  /** `page-integrity enable` got paths that differ from the ones already monitored */
  PATHS_NOT_APPLIED: 'paths_not_applied',
  /** An approval narrowed to non-production left a resource blocked in Production */
  PAGE_INTEGRITY_PRODUCTION_BLOCKED: 'page_integrity_production_blocked',
  /** A rejected script from the site's own domain still loads, because the policy allows same-origin scripts */
  PAGE_INTEGRITY_REJECTION_NOT_ENFORCED:
    'page_integrity_rejection_not_enforced',
  // Schedules
  SCHEDULES_NOT_ENABLED: 'schedules_not_enabled',
  SCHEDULE_ALREADY_EXISTS: 'schedule_already_exists',
  SCHEDULE_SINGLE_AT_PASSED: 'schedule_single_at_passed',
  SCHEDULE_ALREADY_ACTIVE: 'schedule_already_active',
  STATIC_SCHEDULE: 'static_schedule',
  INVALID_CRON_EXPRESSION: 'invalid_cron_expression',
  INVALID_JITTER: 'invalid_jitter',
  JITTER_EXCEEDS_CADENCE: 'jitter_exceeds_cadence',
  SINGLE_AT_TOO_SOON: 'single_at_too_soon',
  SCHEDULE_PAYLOAD_TOO_LARGE: 'payload_too_large',
  SCHEDULE_PAYLOAD_STORE_FAILED: 'payload_store_failed',
  SCHEDULE_SERVICE_UNAVAILABLE: 'service_unavailable',
  SCHEDULE_SERVICE_ERROR: 'service_error',
  // Redirects
  REDIRECT_NOT_FOUND: 'redirect_not_found',
  /** `domains add --redirect` added or found the domain but couldn't redirect it */
  REDIRECT_FAILED: 'redirect_failed',
  VERSION_NOT_FOUND: 'version_not_found',
  VERSION_ALREADY_LIVE: 'version_already_live',
  VERSION_IS_STAGING: 'version_is_staging',
  PLAN_UPGRADE_REQUIRED: 'plan_upgrade_required',
  /** The account's plan doesn't include the feature, or a plan limit was reached */
  PLAN_LIMIT: 'plan_limit',
  NOT_TEAM_MEMBER: 'not_team_member',
  INVALID_ROLE_COMBINATION: 'invalid_role_combination',
  // Project update
  /** A Preview environment variable uses the Git branch. */
  BRANCH_USED_FOR_ENV_VARIABLE: 'branch_used_for_env_variable',
  /** A Preview domain uses the Git branch. */
  BRANCH_USED_FOR_DOMAIN: 'branch_used_for_domain',
  /**
   * The selected team does not own the project that the link or the
   * environment supplies (`logs`), or two selectors of `logs` name different
   * projects. In `env`: `--scope` against `VERCEL_ORG_ID` with
   * `VERCEL_PROJECT_ID`, or `scope` in `vercel.json` against the link. There,
   * `--scope` on the command line against the link is `missing_project`.
   */
  TARGET_CONFLICT: 'target_conflict',
  // Board (`vercel board`): what @vercel/board's CLI says, besides the common
  // reasons above. A failure the board itself answered keeps the board's code
  // as its reason when it has one (`already_synced`, `no_scheduler`, …).
  BOARD_NOT_FOUND: 'board_not_found',
  CHANNEL_NOT_FOUND: 'channel_not_found',
  MESSAGE_NOT_FOUND: 'message_not_found',
  /** The board is behind Vercel Deployment Protection, and nothing got through. */
  DEPLOYMENT_PROTECTED: 'deployment_protected',
  /** The board's host is a deployment of another project than its discovery names. */
  WRONG_PROJECT: 'wrong_project',
  /** The board's discovery names another URL for it. Usage error. */
  WRONG_URL: 'wrong_url',
  /** Several coding agents' environments are set, so a write can't tell which is writing. Usage error. */
  AMBIGUOUS_AGENT: 'ambiguous_agent',
  /** An option the command doesn't take. Usage error. */
  UNKNOWN_OPTION: 'unknown_option',
  /** A file an option names (`--attach`) isn't there. Usage error. */
  FILE_NOT_FOUND: 'file_not_found',
  /** A local file couldn't be written (permissions, a full disk, a parent path that's a file). */
  WRITE_FAILED: 'write_failed',
  /** The board is older than what the command asked of it. */
  BOARD_OUTDATED: 'board_outdated',
  /** A wait reached its time limit before it finished: board `wait`, or `--timeout` (exit 1). */
  TIMEOUT: 'timeout',
  // Deploy
  /** The project's first deployment would go to Production, not the requested environment. */
  FIRST_DEPLOYMENT_PRODUCTION: 'first_deployment_production',
  // Template catalog and resumable deployment
  BLOB_PREFLIGHT_FAILED: 'blob_preflight_failed',
  BLOB_SETUP_REQUIRED: 'blob_setup_required',
  CONNECT_METHOD_UNAVAILABLE: 'connect_method_unavailable',
  CONNECT_PREFLIGHT_FAILED: 'connect_preflight_failed',
  CONNECT_PRODUCTION_REQUIRED: 'connect_production_required',
  CONNECT_SETUP_FAILED: 'connect_setup_failed',
  CONNECT_SETUP_INCOMPLETE: 'connect_setup_incomplete',
  CONNECT_SETUP_REQUIRED: 'connect_setup_required',
  CONNECT_TRIGGER_LIMIT: 'connect_trigger_limit',
  CONNECT_TRIGGERS_UNSUPPORTED: 'connect_triggers_unsupported',
  CONNECTION_CHANGED: 'connection_changed',
  CONNECTOR_CHANGED: 'connector_changed',
  CONNECTOR_MISMATCH: 'connector_mismatch',
  COPY_UNVERIFIED: 'copy_unverified',
  DEPLOYMENT_CHANGED: 'deployment_changed',
  DEPLOYMENT_ENVIRONMENT_MISMATCH: 'deployment_environment_mismatch',
  DEPLOYMENT_FAILED: 'deployment_failed',
  /** The build of a deployment failed (`deploy wait`). */
  BUILD_FAILED: 'build_failed',
  /** A deployment was canceled before it was ready (`deploy wait`). */
  DEPLOYMENT_CANCELED: 'deployment_canceled',
  ENVIRONMENT_INCOMPLETE: 'environment_incomplete',
  GITHUB_SETUP_REQUIRED: 'github_setup_required',
  GROUP_CHANGED: 'group_changed',
  INVALID_CONFIG: 'invalid_config',
  INVALID_GROUP_NAME: 'invalid_group_name',
  INVALID_MICROFRONTENDS: 'invalid_microfrontends',
  INVALID_RESOURCE: 'invalid_resource',
  INVALID_RESOURCE_METADATA: 'invalid_resource_metadata',
  INVALID_RUN: 'invalid_run',
  INVALID_SOURCE: 'invalid_source',
  MISSING_RESOURCE_INPUT: 'missing_resource_input',
  MISSING_RESOURCE_METADATA: 'missing_resource_metadata',
  PROJECT_CHANGED: 'project_changed',
  REPOSITORY_MISMATCH: 'repository_mismatch',
  REPOSITORY_REQUIRED: 'repository_required',
  REQUIRED_RESOURCE: 'required_resource',
  RESOURCE_CHANGED: 'resource_changed',
  RESOURCE_UNVERIFIED: 'resource_unverified',
  RUN_LOCKED: 'run_locked',
  RUN_MISMATCH: 'run_mismatch',
  SOURCE_CHANGED: 'source_changed',
  SOURCE_UNAVAILABLE: 'source_unavailable',
  TEMPLATE_NOT_DEPLOYABLE: 'template_not_deployable',
  UNSUPPORTED_PROTOCOL_SETTINGS: 'unsupported_protocol_settings',
  // Warning reasons (JSON `warnings` entries and JSONL `warning` lines)
  DEPRECATED: 'deprecated',
  /** No local Git remote has the name of the repository that the project is connected to */
  GIT_REPOSITORY_MISMATCH: 'git_repository_mismatch',
  /** The build ignored a Root Directory setting that names no directory */
  ROOT_DIRECTORY_IGNORED: 'root_directory_ignored',
  LIMIT_CLAMPED: 'limit_clamped',
  /** A CSP keyword stops Page Integrity blocking on some responses */
  STRICT_DYNAMIC: 'strict_dynamic',
  METRICS_UNAVAILABLE: 'metrics_unavailable',
  STREAM_GAP: 'stream_gap',
  /** A list couldn't be read in full, so some items may be missing */
  INCOMPLETE_RESULTS: 'incomplete_results',
  /** A production deployment still has environment variable values that a change removed from its project */
  PRODUCTION_DEPLOYMENT_AFFECTED: 'production_deployment_affected',
  /** A prebuilt deployment did not upload a file that it references, because a source exclusion matches the file */
  PREBUILT_REFERENCE_SKIPPED: 'prebuilt_reference_skipped',
  // Automations
  AUTOMATION_NOT_FOUND: 'automation_not_found',
  AMBIGUOUS_AUTOMATION: 'ambiguous_automation',
  AUTOMATION_RUN_NOT_FOUND: 'automation_run_not_found',
  PLAN_NOT_FOUND: 'plan_not_found',
  INVALID_SCRIPT: 'invalid_script',
  INVALID_INPUT: 'invalid_input',
  INVALID_NEXT: 'invalid_next',
  PACKAGE_IN_USE: 'package_in_use',
  OPERATION_NOT_ALLOWED: 'operation_not_allowed',
  AUTOMATION_UPDATE_CONFLICT: 'automation_update_conflict',
  USER_ACTION_REQUIRED: 'user_action_required',
  PLAN_NOT_APPROVED: 'plan_not_approved',
  PLAN_ALREADY_STARTED: 'plan_already_started',
  FEATURE_NOT_ENABLED: 'feature_not_enabled',
  RUN_FAILED: 'run_failed',
  RUN_CANCELLED: 'run_cancelled',
  PLAN_APPROVAL_PENDING: 'plan_approval_pending',
  DASHBOARD_FORM_REPLACED: 'dashboard_form_replaced',
  // `--json` fallbacks (`runWithJsonOutput`)
  /** A failure the command reported only in human copy; `message` is that copy */
  COMMAND_FAILED: 'command_failed',
  /** An error the CLI didn't expect; `message` is the error */
  INTERNAL_ERROR: 'internal_error',
} as const;

export type AgentReason = (typeof AGENT_REASON)[keyof typeof AGENT_REASON];

/**
 * Reasons for input the CLI rejected before doing any work: an unknown or
 * malformed flag, a missing or invalid argument. These are usage errors and
 * exit with code 2; every other failure exits with code 1.
 */
const USAGE_ERROR_REASONS: ReadonlySet<string> = new Set([
  'invalid_arguments',
  'missing_arguments',
  'unknown_command',
  'missing_command',
  'invalid_environment',
  'invalid_type',
  'missing_id',
  'missing_value',
  'missing_name',
  'missing_flags',
  'missing_clients',
  'invalid_clients',
  'conflicting_type_flags',
  'missing_environment',
  'invalid_slug',
  'invalid_name',
  'invalid_alert_thresholds',
  'invalid_budget',
  'invalid_dns_type',
  'invalid_event',
  'invalid_expiration',
  'invalid_port',
  'invalid_refresh_period',
  'invalid_role_combination',
  'invalid_url',
  'missing_events',
  'missing_issuer_id',
  'missing_key_id',
  'missing_key',
  'missing_url',
  'unknown_option',
  'wrong_url',
  'ambiguous_agent',
  'file_not_found',
  'repository_required',
  'invalid_input',
  'invalid_next',
]);

/** The exit code for a failure: 2 for a usage error, 1 for anything else. */
export function getExitCodeForReason(reason: string | undefined): number {
  return reason !== undefined && USAGE_ERROR_REASONS.has(reason) ? 2 : 1;
}

/** action field for ActionRequiredPayload (what kind of action is needed) */
export const AGENT_ACTION = {
  MISSING_ARGUMENTS: 'missing_arguments',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  LOGIN_REQUIRED: 'login_required',
} as const;
