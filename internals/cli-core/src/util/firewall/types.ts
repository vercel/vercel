export interface FirewallCondition {
  type: string;
  op: string;
  neg?: boolean;
  key?: string;
  value?: string | string[] | number;
}

export interface FirewallConditionGroup {
  conditions: FirewallCondition[];
}

export interface FirewallRateLimitConfig {
  algo: string;
  window: number;
  limit: number;
  keys: string[];
  action?: string;
}

export interface FirewallRedirectConfig {
  location: string;
  permanent: boolean;
}

export interface FirewallMitigateAction {
  action: string;
  rateLimit?: FirewallRateLimitConfig | null;
  redirect?: FirewallRedirectConfig | null;
  actionDuration?: string | null;
}

export interface FirewallRuleAction {
  mitigate?: FirewallMitigateAction;
}

export interface FirewallRule {
  id: string;
  name: string;
  description?: string;
  active: boolean;
  conditionGroup: FirewallConditionGroup[];
  action: FirewallRuleAction;
  valid?: boolean;
  validationErrors?: string[];
}

export interface FirewallIpRule {
  id: string;
  ip: string;
  hostname: string;
  action: string;
  notes?: string;
}

export type FirewallChangeAction =
  | 'rules.insert'
  | 'rules.update'
  | 'rules.remove'
  | 'rules.priority'
  | 'ip.insert'
  | 'ip.remove'
  | 'ip.update'
  | 'firewallEnabled'
  | 'ja3Enabled'
  | 'ja4Enabled'
  | 'crs.update'
  | 'crs.disable'
  | 'managedRules.update'
  | 'managedRuleGroup.update'
  | 'botId.toggle'
  | 'logHeaders.update';

export interface FirewallConfigChange {
  action: FirewallChangeAction;
  id?: string | null;
  value?: unknown;
}

export type ManagedRuleAction = 'log' | 'challenge' | 'deny';

export interface ManagedRuleGroupConfig {
  active: boolean;
  action?: ManagedRuleAction;
}

export interface ManagedRuleConfig {
  active: boolean;
  action?: ManagedRuleAction;
  ruleGroups?: Record<string, ManagedRuleGroupConfig>;
}

export interface ManagedRulesResponse {
  /** Legacy key for Bot Protection; `bot_protection` supersedes it. */
  bot_filter?: ManagedRuleConfig;
  bot_protection?: ManagedRuleConfig;
  ai_bots?: ManagedRuleConfig;
  owasp?: ManagedRuleConfig;
  traffic_sources?: ManagedRuleConfig;
  vercel_ruleset?: ManagedRuleConfig;
  [key: string]: ManagedRuleConfig | undefined;
}

export interface FirewallConfigResponse {
  ownerId: string;
  projectKey: string;
  id: string;
  version: number;
  updatedAt: string;
  firewallEnabled: boolean;
  /**
   * OWASP rule groups (`gen`, `xss`, `sqli`, ...). The API resets them to
   * their defaults whenever OWASP is turned on or off.
   */
  crs?: Record<string, ManagedRuleGroupConfig>;
  rules: FirewallRule[];
  ips: FirewallIpRule[];
  changes: FirewallConfigChange[];
  managedRules?: ManagedRulesResponse;
  botIdEnabled?: boolean;
  logHeaders?: '*' | string[];
}

export interface FirewallConfigListResponse {
  active: FirewallConfigResponse | null;
  draft: FirewallConfigResponse | null;
  versions: FirewallConfigResponse[];
}

export interface FirewallConfigPatch {
  action: FirewallChangeAction;
  id?: string | null;
  value?: unknown;
}

export interface ProjectSecurityResponse {
  security?: {
    attackModeEnabled?: boolean;
    /** Epoch milliseconds */
    attackModeActiveUntil?: number | null;
    attackModeUpdatedAt?: number;
    /**
     * System bypass entries encoded as `<cidr>#<expiry>`, where `<expiry>` is
     * epoch seconds. An unexpired all-sources entry (`0.0.0.0/0` or `::/0`)
     * means system mitigations are paused.
     *
     * Unlike the `/firewall/bypass` endpoint this is not plan-gated, so it is
     * the only reliable source for mitigation status.
     */
    firewallBypassIps?: string[];
    /**
     * Security+ enabled for this project alone, independent of the team's
     * subscription. Both grant the entitlement.
     */
    securityPlus?: boolean;
  };
}

export interface BypassRule {
  OwnerId: string;
  Id: string;
  Domain: string;
  Ip: string;
  ProjectId?: string;
  Note?: string;
  IsProjectRule?: boolean;
  CreatedAt?: string;
  /** Expiration time in epoch seconds */
  ExpiresAt?: number | null;
}

export interface BypassListResponse {
  result: BypassRule[];
  pagination?: { OwnerId: string; Id: string } | null;
}

export interface AddBypassRequest {
  sourceIp?: string;
  allSources?: boolean;
  domain?: string;
  projectScope?: boolean;
  note?: string;
  ttl?: number;
}

export interface AddBypassResponse {
  ok: boolean;
  result: BypassRule[];
  pagination: null;
}

export interface RemoveBypassRequest {
  sourceIp?: string;
  allSources?: boolean;
  domain?: string;
  projectScope?: boolean;
}

export interface RemoveBypassResponse {
  ok: boolean;
}

export interface UpdateAttackModeResponse {
  attackModeEnabled: boolean;
  /** Epoch milliseconds */
  attackModeUpdatedAt: number;
}
