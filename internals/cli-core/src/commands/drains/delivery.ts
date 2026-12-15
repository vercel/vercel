import {
  DRAIN_TYPE_SPECS,
  S3_COMPRESSIONS,
  S3_ENCRYPTIONS,
  S3_OBJECT_ACLS,
  type DeliveryKind,
  type Drain,
  type DrainDelivery,
  type DrainType,
  type DrainTypeSpec,
  type HttpDelivery,
  type OtherDelivery,
  type OtlpHttpDelivery,
  type S3Compression,
  type S3Delivery,
  type S3Encryption,
  type S3ObjectAcl,
  type WritableDelivery,
} from '../../util/drains/api';
import { CONTROL_CHARACTERS, type Issue } from './input';

/**
 * What the delivery options ask for, keyed by option name.
 *
 * `undefined` is an omitted option: on `update` the stored value stays.
 * `null` removes the setting.
 *
 * Every value is well formed, with one exception. A `url` whose scheme a
 * delivery takes is kept even when the rest of it got an issue (a bad bucket
 * name), because the scheme alone picks the destination and lets
 * `resolveDelivery` check the other options in the same run.
 */
export interface DeliveryChanges {
  url?: string;
  encoding?: 'json' | 'ndjson' | 'proto';
  header?: Record<string, string>;
  /** The `--secret` value as given: the secret itself, or `-` for stdin. */
  secret?: string;
  region?: string;
  'role-arn'?: string;
  compression?: S3Compression;
  encryption?: S3Encryption;
  'kms-key-arn'?: string | null;
  'object-acl'?: S3ObjectAcl | null;
}

export type DeliveryOption = keyof DeliveryChanges;

/** The delivery options as argv parsing returns them. */
export type DeliveryFlags = {
  [Option in Exclude<DeliveryOption, 'header'> as `--${Option}`]?: string;
} & {
  '--header'?: string[];
  '--no-kms-key'?: boolean;
  '--no-object-acl'?: boolean;
};

/** What the delivery is resolved for. */
export type DeliveryTarget =
  /** A new drain of this type. Missing values take the defaults. */
  | { create: DrainType }
  /** A stored drain. Missing values keep what the drain has. */
  | { update: Drain };

/** How a drain's delivery reads in tables, receipts, and `inspect`. */
export interface DeliveryDescription {
  /**
   * An HTTP endpoint shows its host unless `showFullUrl`, since its path and
   * query can hold credentials. An S3 URL shows in full: the API rejects
   * userinfo and query on it, and the prefix says where the objects land.
   */
  endpoint: string | undefined;
  /** The other delivery rows of the detail view, in display order. */
  details: Array<[label: string, value: string]>;
}

interface DeliveryKindSpec {
  /** How copy names the destination: "to <name>", "for <name>". */
  readonly name: string;
  /** URL schemes that select this delivery. */
  readonly protocols: readonly string[];
  /** Accepted encodings. `create` defaults to the first. */
  readonly encodings: readonly string[];
  /** The delivery options it takes. Any other one is an issue. */
  readonly options: readonly DeliveryOption[];
}

const HTTP_OPTIONS = ['url', 'encoding', 'header', 'secret'] as const;

/**
 * Keyed by the API's delivery `type`, so a new member of `WritableDelivery`
 * fails the build until it has a row here and a case in `buildDelivery`,
 * `withSecret`, and `describeDelivery`.
 */
const DELIVERY_KINDS = {
  http: {
    name: 'an HTTP endpoint',
    protocols: ['http:', 'https:'],
    encodings: ['json', 'ndjson'],
    options: HTTP_OPTIONS,
  },
  otlphttp: {
    name: 'an OTLP endpoint',
    protocols: ['http:', 'https:'],
    encodings: ['json', 'proto'],
    options: HTTP_OPTIONS,
  },
  s3: {
    name: 'Amazon S3',
    protocols: ['s3:'],
    encodings: ['json', 'ndjson'],
    options: [
      'url',
      'encoding',
      'region',
      'role-arn',
      'compression',
      'encryption',
      'kms-key-arn',
      'object-acl',
    ],
  },
} as const satisfies Record<DeliveryKind, DeliveryKindSpec>;

const KIND_SPECS: readonly DeliveryKindSpec[] = Object.values(DELIVERY_KINDS);

function specOf(kind: DeliveryKind): DeliveryKindSpec {
  return DELIVERY_KINDS[kind];
}

/**
 * Every delivery option, in the order `create` and `update` declare them.
 * Both must declare all of them, which a test checks.
 */
export const DELIVERY_OPTIONS: readonly DeliveryOption[] = [
  ...new Set(KIND_SPECS.flatMap(kind => kind.options)),
];

const ENCODINGS = [
  ...new Set(
    Object.values(DELIVERY_KINDS).flatMap(kind => [...kind.encodings])
  ),
];

/** The `update` option that removes a setting, by the option that sets it. */
const REMOVAL_OPTIONS: Partial<Record<DeliveryOption, string>> = {
  'kms-key-arn': 'no-kms-key',
  'object-acl': 'no-object-acl',
};

/**
 * What `create` sends for the S3 settings left out, like the dashboard. The
 * compression default depends on the drain type (`s3Compression`).
 */
const S3_DEFAULTS = {
  fileStructure: 'hive',
  serverSideEncryption: 'AES256',
} as const satisfies Partial<S3Delivery>;

const KMS_ENCRYPTIONS: readonly S3Encryption[] = ['aws:kms', 'aws:kms:dsse'];

/**
 * A delivery kind paired with the stored delivery of that kind, if any, so
 * merging can't mix the fields of two kinds.
 */
type Resolution = {
  [Kind in DeliveryKind]: {
    kind: Kind;
    base?: Extract<WritableDelivery, { type: Kind }>;
  };
}[DeliveryKind];

/**
 * Parses the delivery options, pushing one issue per malformed value. It
 * holds every check that reads one option's value alone, so it needs no
 * drain and no drain type, and `update` runs it before its GET.
 *
 * A malformed value is left out of the result (see `DeliveryChanges` for the
 * URL), so `resolveDelivery` never reports it a second time.
 */
export function parseDeliveryOptions(
  flags: DeliveryFlags,
  issues: Issue[]
): DeliveryChanges {
  return {
    url: readUrl(flags['--url'], issues),
    encoding: readChoice('encoding', flags['--encoding'], ENCODINGS, issues),
    header: readHeaders(flags['--header'], issues),
    secret: flags['--secret'],
    region: readSyntax(
      'region',
      flags['--region'],
      value => AWS_REGION.test(value),
      'Use an AWS region code, like us-east-1.',
      issues
    ),
    'role-arn': readSyntax(
      'role-arn',
      flags['--role-arn'],
      isIamRoleArn,
      'Use an IAM role ARN, like arn:aws:iam::123456789012:role/vercel-drains.',
      issues
    ),
    compression: readChoice(
      'compression',
      flags['--compression'],
      S3_COMPRESSIONS,
      issues
    ),
    encryption: readChoice(
      'encryption',
      flags['--encryption'],
      S3_ENCRYPTIONS,
      issues
    ),
    'kms-key-arn': flags['--no-kms-key']
      ? readRemoval('kms-key-arn', flags['--kms-key-arn'], issues)
      : readSyntax(
          'kms-key-arn',
          flags['--kms-key-arn'],
          isKmsKeyArn,
          'Use a KMS key ARN, like arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab.',
          issues
        ),
    'object-acl': flags['--no-object-acl']
      ? readRemoval('object-acl', flags['--object-acl'], issues)
      : readChoice('object-acl', flags['--object-acl'], S3_OBJECT_ACLS, issues),
  };
}

/**
 * The delivery to send, or undefined when there is none to send: `update`
 * got no delivery option, or `issues` isn't empty when it returns.
 *
 * It holds every check that needs the drain type, the stored drain, or a
 * second option. `create` is `update` with no stored delivery, so a delivery
 * `update` produces is one `create` would accept.
 *
 * `--secret` is only checked here. Its value may still be on stdin, which is
 * read once every option is valid, so `withSecret` adds it afterwards.
 */
export function resolveDelivery(
  changes: DeliveryChanges,
  target: DeliveryTarget,
  issues: Issue[]
): WritableDelivery | undefined {
  const passed = DELIVERY_OPTIONS.filter(
    option => changes[option] !== undefined
  );
  const resolution =
    'update' in target
      ? resolveStored(target.update, changes, passed, issues)
      : resolveNew(target.create, changes, issues);
  if (!resolution) return undefined;

  for (const option of passed) {
    if (specOf(resolution.kind).options.includes(option)) continue;
    const name = passedName(option, changes);
    // Every option comes from a row of the table, so one takes it.
    const taker = KIND_SPECS.find(kind => kind.options.includes(option))!;
    issues.push({
      field: name,
      message: `Only drains to ${taker.name} take --${name}. Remove --${name}.`,
    });
  }

  const s3Compression =
    'create' in target
      ? DRAIN_TYPE_SPECS[target.create].s3Compression
      : undefined;
  const delivery = buildDelivery(resolution, changes, s3Compression, issues);
  return issues.length ? undefined : delivery;
}

/** The delivery signed with the secret read for `--secret`, if any. */
export function withSecret(
  delivery: WritableDelivery,
  secret: string | undefined
): WritableDelivery {
  if (secret === undefined) return delivery;
  switch (delivery.type) {
    case 'http':
    case 'otlphttp':
      return { ...delivery, secret };
    // `resolveDelivery` rejects `--secret` for a delivery that takes none.
    case 's3':
      return delivery;
  }
}

/**
 * How a drain's delivery reads. The list table, receipts, the delete
 * confirmation, and `inspect` all take the endpoint from here, and `inspect`
 * also prints `details`.
 */
export function describeDelivery(
  drain: Drain,
  { showFullUrl = false }: { showFullUrl?: boolean } = {}
): DeliveryDescription {
  const stored = resolutionOf(drain.delivery);
  switch (stored?.kind) {
    case 's3':
      return describeS3(stored.base, drain.ownerId);
    case 'http':
    case 'otlphttp':
    // A delivery the CLI only reads shows what it has of the same rows.
    case undefined:
      return describeRequests(drain.delivery, showFullUrl);
  }
}

function resolutionOf(
  delivery: DrainDelivery | undefined
): Required<Resolution> | undefined {
  if (!delivery) return undefined;
  if (isKind(delivery, 'http')) return { kind: 'http', base: delivery };
  if (isKind(delivery, 'otlphttp')) return { kind: 'otlphttp', base: delivery };
  if (isKind(delivery, 's3')) return { kind: 's3', base: delivery };
  return undefined;
}

function isKind<Kind extends DeliveryKind>(
  delivery: { type: string },
  kind: Kind
): delivery is Extract<WritableDelivery, { type: Kind }> {
  return delivery.type === kind;
}

/** The stored delivery to merge into, or undefined with the issue pushed. */
function resolveStored(
  drain: Drain,
  changes: DeliveryChanges,
  passed: readonly DeliveryOption[],
  issues: Issue[]
): Resolution | undefined {
  if (passed.length === 0) return undefined;
  const field = passedName(passed[0], changes);

  const resolution = resolutionOf(drain.delivery);
  if (!resolution) {
    issues.push({
      field,
      message:
        "This drain's destination isn't one the CLI can update. Update it in the dashboard.",
    });
    return undefined;
  }
  // The integration signs and authenticates its own deliveries, so a new
  // secret or headers would break them.
  if (drain.source?.kind === 'integration') {
    issues.push({
      field,
      message:
        "An integration manages this drain's destination. Update it in the integration's settings.",
    });
    return undefined;
  }
  const spec = specOf(resolution.kind);
  const protocol = changes.url && new URL(changes.url).protocol;
  if (protocol && !spec.protocols.includes(protocol)) {
    issues.push({
      field: 'url',
      message: `This drain delivers to ${spec.name}. To deliver to ${destinationFor(protocol)}, create a new drain.`,
    });
    return undefined;
  }
  return resolution;
}

/** The delivery a new drain's URL selects, or undefined with the issue pushed. */
function resolveNew(
  type: DrainType,
  changes: DeliveryChanges,
  issues: Issue[]
): Resolution | undefined {
  // `create` requires --url, so a missing one here is a URL that `readUrl`
  // rejected. It already has its issue, and the delivery the other options
  // belong to is unknown, so this run reports the URL alone rather than
  // naming options that the URL's destination would take.
  if (changes.url === undefined) return undefined;

  const { deliveries }: DrainTypeSpec = DRAIN_TYPE_SPECS[type];
  const protocol = new URL(changes.url).protocol;
  const kind = deliveries.find(kind =>
    specOf(kind).protocols.includes(protocol)
  );
  if (!kind) {
    const schemes = deliveries
      .flatMap(kind => specOf(kind).protocols)
      .map(protocol => protocol.slice(0, -1));
    issues.push({
      field: 'url',
      message: `${type} drains can't deliver to ${destinationFor(protocol)}. Use an ${orList(schemes)} URL.`,
    });
    return undefined;
  }
  return { kind };
}

function buildDelivery(
  resolution: Resolution,
  changes: DeliveryChanges,
  s3Compression: S3Compression | undefined,
  issues: Issue[]
): WritableDelivery | undefined {
  switch (resolution.kind) {
    case 'http': {
      const { base } = resolution;
      const endpoint = changes.url ?? base?.endpoint;
      const encoding = mergeEncoding(
        DELIVERY_KINDS.http,
        changes.encoding,
        base?.encoding,
        issues
      );
      if (endpoint === undefined || encoding === undefined) return undefined;
      return {
        type: 'http',
        endpoint,
        encoding,
        ...(base?.compression ? { compression: base.compression } : {}),
        ...mergeRequestSettings(changes, base),
      };
    }
    case 'otlphttp': {
      const { base } = resolution;
      const endpoint = changes.url ? { traces: changes.url } : base?.endpoint;
      const encoding = mergeEncoding(
        DELIVERY_KINDS.otlphttp,
        changes.encoding,
        base?.encoding,
        issues
      );
      if (endpoint === undefined || encoding === undefined) return undefined;
      return {
        type: 'otlphttp',
        endpoint,
        encoding,
        ...mergeRequestSettings(changes, base),
      };
    }
    case 's3':
      return buildS3(resolution.base, changes, s3Compression, issues);
    default:
      return resolution satisfies never;
  }
}

/** `--header` replaces all headers. The stored secret stays. */
function mergeRequestSettings(
  changes: DeliveryChanges,
  base: HttpDelivery | OtlpHttpDelivery | undefined
) {
  return {
    headers: changes.header ?? base?.headers ?? {},
    ...(base?.secret ? { secret: base.secret } : {}),
  };
}

function mergeEncoding<Encoding extends string>(
  kind: { readonly name: string; readonly encodings: readonly Encoding[] },
  requested: string | undefined,
  stored: Encoding | undefined,
  issues: Issue[]
): Encoding | undefined {
  if (requested === undefined) return stored ?? kind.encodings[0];
  const encoding = kind.encodings.find(encoding => encoding === requested);
  if (encoding === undefined) {
    issues.push({
      field: 'encoding',
      message: `Use ${orList(kind.encodings)} for ${kind.name}.`,
    });
  }
  return encoding;
}

/**
 * Overlays the changes on the stored delivery, or on the defaults, then
 * checks the result with the API's own rules. Nothing is removed unless the
 * user names it: `--encryption AES256` on a drain with a stored KMS key is an
 * issue, not a silent drop of the key.
 */
function buildS3(
  base: S3Delivery | undefined,
  changes: DeliveryChanges,
  defaultCompression: S3Compression | undefined,
  issues: Issue[]
): S3Delivery | undefined {
  // The stored delivery is spread into the result, so a setting that a later
  // API version adds is sent back instead of being reset.
  const {
    serverSideEncryption: storedEncryption,
    kmsKeyId: storedKey,
    objectAcl: storedAcl,
    ...stored
  }: Partial<S3Delivery> & Pick<S3Delivery, 'fileStructure'> = base ?? {
    ...S3_DEFAULTS,
    compression: defaultCompression,
  };

  const endpoint = changes.url ?? stored.endpoint;
  const encoding = mergeEncoding(
    DELIVERY_KINDS.s3,
    changes.encoding,
    stored.encoding,
    issues
  );
  const compression = changes.compression ?? stored.compression;
  const region = changes.region ?? stored.region;
  const roleArn = changes['role-arn'] ?? stored.roleArn;
  const encryption = changes.encryption ?? storedEncryption;
  const kmsKeyId = overlay(changes['kms-key-arn'], storedKey);
  const objectAcl = overlay(changes['object-acl'], storedAcl);

  if (region === undefined) {
    issues.push({
      field: 'region',
      message: "Amazon S3 needs the bucket's AWS region. Pass --region.",
    });
  }
  if (roleArn === undefined) {
    issues.push({
      field: 'role-arn',
      message:
        'Amazon S3 needs the IAM role Vercel assumes to write to the bucket. Pass --role-arn.',
    });
  }
  if (kmsKeyId !== undefined) {
    if (!encryption || !KMS_ENCRYPTIONS.includes(encryption)) {
      const fix = changes['kms-key-arn']
        ? 'remove --kms-key-arn'
        : 'pass --no-kms-key';
      issues.push({
        field: 'kms-key-arn',
        message: `A KMS key needs ${orList(KMS_ENCRYPTIONS)} encryption. Change --encryption, or ${fix}.`,
      });
    }
    const key = parseArn(kmsKeyId);
    const role = roleArn === undefined ? undefined : parseArn(roleArn);
    if (key && region !== undefined && key.region !== region) {
      issues.push({
        field: 'kms-key-arn',
        message: `The key is in ${key.region} and the bucket is in ${region}. Use a key in ${region}.`,
      });
    }
    if (key && role && key.partition !== role.partition) {
      issues.push({
        field: 'kms-key-arn',
        message: `The key is in the ${key.partition} partition and the role is in ${role.partition}. Use a key in the role's partition.`,
      });
    }
  }

  if (
    endpoint === undefined ||
    encoding === undefined ||
    compression === undefined ||
    region === undefined ||
    roleArn === undefined
  ) {
    return undefined;
  }
  return {
    ...stored,
    type: 's3',
    endpoint,
    encoding,
    compression,
    region,
    roleArn,
    ...(encryption ? { serverSideEncryption: encryption } : {}),
    ...(kmsKeyId ? { kmsKeyId } : {}),
    ...(objectAcl ? { objectAcl } : {}),
  };
}

function overlay<Value>(
  change: Value | null | undefined,
  stored: Value | undefined
): Value | undefined {
  return change === null ? undefined : (change ?? stored);
}

/** The external ID the role's trust policy must allow, for the drain's team. */
export function externalIdOf(ownerId: string): string {
  return `vercel-team:${ownerId}`;
}

function describeS3(
  delivery: S3Delivery,
  ownerId: string
): DeliveryDescription {
  const details: DeliveryDescription['details'] = [
    ['Region', delivery.region],
    ['Role ARN', delivery.roleArn],
    ['External ID', externalIdOf(ownerId)],
    ['Encoding', delivery.encoding],
    ['Compression', delivery.compression],
    [
      'Encryption',
      delivery.serverSideEncryption ?? S3_DEFAULTS.serverSideEncryption,
    ],
  ];
  if (delivery.kmsKeyId) details.push(['KMS Key ARN', delivery.kmsKeyId]);
  if (delivery.objectAcl) details.push(['Object ACL', delivery.objectAcl]);
  return { endpoint: delivery.endpoint, details };
}

function describeRequests(
  delivery:
    | Pick<OtherDelivery, 'endpoint' | 'encoding' | 'headers' | 'secret'>
    | undefined,
  showFullUrl: boolean
): DeliveryDescription {
  const details: DeliveryDescription['details'] = [];
  if (delivery?.encoding) details.push(['Encoding', delivery.encoding]);
  const headers = Object.keys(delivery?.headers ?? {});
  if (headers.length) details.push(['Headers', headers.join(', ')]);
  details.push(['Signed', delivery?.secret ? 'Yes' : 'No']);

  const url = requestUrl(delivery?.endpoint);
  return { endpoint: showFullUrl ? url : hostOf(url), details };
}

function requestUrl(endpoint: unknown): string | undefined {
  if (typeof endpoint === 'string') return endpoint;
  if (
    endpoint &&
    typeof endpoint === 'object' &&
    'traces' in endpoint &&
    typeof endpoint.traces === 'string'
  ) {
    return endpoint.traces;
  }
  return undefined;
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}

/** The option the user passed for a change: the one that sets or removes. */
function passedName(option: DeliveryOption, changes: DeliveryChanges): string {
  return changes[option] === null
    ? (REMOVAL_OPTIONS[option] ?? option)
    : option;
}

/**
 * How copy names the destination that a URL scheme selects. `readUrl` only
 * lets through a scheme that a delivery takes.
 */
function destinationFor(protocol: string): string {
  return KIND_SPECS.find(kind => kind.protocols.includes(protocol))!.name;
}

function orList(values: readonly string[]): string {
  return new Intl.ListFormat('en', { type: 'disjunction' }).format(values);
}

// The value syntax below mirrors vercel/api
// `packages/drains/src/delivery/s3/s3-utils.ts`. The API rejects one bad
// value per request; checking here reports every bad value in one run, before
// any request. Keep the two in step.

const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
const AWS_ACCOUNT = /^\d{12}$/;
const S3_BUCKET =
  /^(?!\d+\.\d+\.\d+\.\d+$)(?!.*\.\.)(?!.*\.-)(?!.*-\.)([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])$/;
const KMS_KEY_ID =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const IAM_ROLE_RESOURCE = 'role/';
const KMS_KEY_RESOURCE = 'key/';
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

interface Arn {
  partition: string;
  service: string;
  region: string;
  account: string;
  resource: string;
}

/** `arn:partition:service:region:account:resource`. The resource may hold colons. */
function parseArn(value: string): Arn | undefined {
  const [prefix, partition, service, region, account, ...resource] =
    value.split(':');
  if (prefix !== 'arn' || resource.length === 0) return undefined;
  return { partition, service, region, account, resource: resource.join(':') };
}

function isIamRoleArn(value: string): boolean {
  const arn = parseArn(value);
  return (
    arn !== undefined &&
    arn.service === 'iam' &&
    arn.region === '' &&
    arn.resource.startsWith(IAM_ROLE_RESOURCE) &&
    arn.resource.length > IAM_ROLE_RESOURCE.length &&
    AWS_ACCOUNT.test(arn.account)
  );
}

/** The key's region and partition depend on the delivery: see `buildS3`. */
function isKmsKeyArn(value: string): boolean {
  const arn = parseArn(value);
  return (
    arn !== undefined &&
    arn.service === 'kms' &&
    AWS_ACCOUNT.test(arn.account) &&
    arn.resource.startsWith(KMS_KEY_RESOURCE) &&
    KMS_KEY_ID.test(arn.resource.slice(KMS_KEY_RESOURCE.length))
  );
}

/**
 * The URL as given, or undefined when no delivery takes its scheme. Pushes at
 * most one issue.
 */
function readUrl(value: string | undefined, issues: Issue[]) {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    issues.push({
      field: 'url',
      message:
        'Use a full URL, like https://example.com/drain or s3://bucket/prefix.',
    });
    return undefined;
  }
  if (!KIND_SPECS.some(kind => kind.protocols.includes(url.protocol))) {
    issues.push({ field: 'url', message: 'Use an http, https, or s3 URL.' });
    return undefined;
  }
  const message = specOf('s3').protocols.includes(url.protocol)
    ? checkS3Url(url)
    : undefined;
  if (message) issues.push({ field: 'url', message });
  return value;
}

function checkS3Url(url: URL): string | undefined {
  if (url.username || url.password || url.port || url.search || url.hash) {
    return 'An S3 URL is s3://bucket/prefix, with no credentials, port, query, or fragment.';
  }
  if (!S3_BUCKET.test(url.hostname)) {
    return 'Bucket names use 3 to 63 lowercase letters, numbers, hyphens, and periods.';
  }
  if (url.pathname.replace(/^\/+|\/+$/g, '').includes('//')) {
    return "The prefix can't contain an empty segment (//).";
  }
  return undefined;
}

/**
 * Reads `--header "Name: value"` options. Values can hold credentials, so an
 * issue names the header, never its value.
 */
function readHeaders(values: string[] | undefined, issues: Issue[]) {
  if (values === undefined) return undefined;
  const headers: Record<string, string> = {};
  for (const [index, raw] of values.entries()) {
    const separator = raw.indexOf(':');
    const name = separator === -1 ? '' : raw.slice(0, separator).trim();
    const value = separator === -1 ? '' : raw.slice(separator + 1).trim();
    if (!HEADER_NAME.test(name) || CONTROL_CHARACTERS.test(value)) {
      issues.push({
        field: 'header',
        message: `Header ${index + 1} must look like "Name: value".`,
      });
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

function readChoice<Choice extends string>(
  field: DeliveryOption,
  value: string | undefined,
  choices: readonly Choice[],
  issues: Issue[]
): Choice | undefined {
  if (value === undefined) return undefined;
  const choice = choices.find(choice => choice === value);
  if (choice === undefined) {
    issues.push({ field, message: `Use ${orList(choices)}.` });
  }
  return choice;
}

function readSyntax(
  field: DeliveryOption,
  value: string | undefined,
  isValid: (value: string) => boolean,
  message: string,
  issues: Issue[]
): string | undefined {
  if (value === undefined || isValid(value)) return value;
  issues.push({ field, message });
  return undefined;
}

/** `null` for a removal option, which can't come with the value it removes. */
function readRemoval(
  field: DeliveryOption,
  value: string | undefined,
  issues: Issue[]
): null | undefined {
  if (value === undefined) return null;
  issues.push({
    field,
    message: `Can't use --${field} with --${REMOVAL_OPTIONS[field]}.`,
  });
  return undefined;
}
