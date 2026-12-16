import { describe, expect, it } from 'vitest';
import {
  createSubcommand,
  updateSubcommand,
} from '../../../../src/commands/drains/command';
import {
  DELIVERY_OPTIONS,
  type DeliveryChanges,
  type DeliveryFlags,
  type DeliveryTarget,
  describeDelivery,
  parseDeliveryOptions,
  resolveDelivery,
  withSecret,
} from '../../../../src/commands/drains/delivery';
import type { Issue } from '../../../../src/commands/drains/input';
import {
  capabilitiesOf,
  type Drain,
  type DrainType,
} from '../../../../src/util/drains/api';

const ROLE_ARN = 'arn:aws:iam::123456789012:role/vercel-drains';
const KMS_KEY_ARN =
  'arn:aws:kms:us-east-1:123456789012:key/f6e148ea-1111-2222-3333-444444444444';

function parse(flags: DeliveryFlags) {
  const issues: Issue[] = [];
  return { changes: parseDeliveryOptions(flags, issues), issues };
}

function resolve(changes: DeliveryChanges, target: DeliveryTarget) {
  const issues: Issue[] = [];
  return { delivery: resolveDelivery(changes, target, issues), issues };
}

function drain(delivery: Drain['delivery'], overrides: Partial<Drain> = {}) {
  return {
    id: 'drn_1',
    name: 'acme',
    ownerId: 'team_acme',
    createdAt: 0,
    updatedAt: 0,
    schemas: { log: { version: 'v1' } },
    delivery,
    source: { kind: 'self-served' },
    ...overrides,
  } satisfies Drain;
}

const storedHttp = {
  type: 'http',
  endpoint: 'https://example.com/drain',
  encoding: 'ndjson',
  compression: 'gzip',
  headers: { Authorization: 'Bearer token' },
  secret: 'stored-secret',
} as const;

const storedOtlp = {
  type: 'otlphttp',
  endpoint: { traces: 'https://example.com/v1/traces' },
  encoding: 'proto',
  headers: {},
} as const;

const storedS3 = {
  type: 's3',
  endpoint: 's3://acme-logs/vercel',
  encoding: 'ndjson',
  compression: 'gzip',
  fileStructure: 'hive',
  roleArn: ROLE_ARN,
  region: 'us-east-1',
  serverSideEncryption: 'aws:kms',
  kmsKeyId: KMS_KEY_ARN,
  objectAcl: 'bucket-owner-full-control',
} as const;

describe('DELIVERY_OPTIONS', () => {
  it.each([
    createSubcommand,
    updateSubcommand,
  ])('are all options of drains $name, in the same order', command => {
    const deliveryOptions = new Set<string>(DELIVERY_OPTIONS);
    expect(
      command.options
        .map(option => option.name)
        .filter(name => deliveryOptions.has(name))
    ).toEqual(DELIVERY_OPTIONS);
  });
});

describe('parseDeliveryOptions', () => {
  it('returns nothing for no options', () => {
    const { changes, issues } = parse({});
    expect(Object.values(changes).filter(v => v !== undefined)).toEqual([]);
    expect(issues).toEqual([]);
  });

  it('reads every well-formed option', () => {
    const { changes, issues } = parse({
      '--url': 's3://acme-logs/vercel',
      '--encoding': 'ndjson',
      '--header': ['Authorization: Bearer token', 'X-Team:acme'],
      '--secret': '-',
      '--region': 'eu-west-1',
      '--role-arn': ROLE_ARN,
      '--compression': 'gzip',
      '--encryption': 'aws:kms:dsse',
      '--kms-key-arn': KMS_KEY_ARN,
      '--object-acl': 'bucket-owner-read',
    });
    expect(issues).toEqual([]);
    expect(changes).toEqual({
      url: 's3://acme-logs/vercel',
      encoding: 'ndjson',
      header: { Authorization: 'Bearer token', 'X-Team': 'acme' },
      secret: '-',
      region: 'eu-west-1',
      'role-arn': ROLE_ARN,
      compression: 'gzip',
      encryption: 'aws:kms:dsse',
      'kms-key-arn': KMS_KEY_ARN,
      'object-acl': 'bucket-owner-read',
    });
  });

  it.each<[DeliveryFlags, string, string]>([
    [
      { '--url': 'example.com/drain' },
      'url',
      'Use a full URL, like https://example.com/drain or s3://bucket/prefix.',
    ],
    [{ '--url': 'ftp://example.com' }, 'url', 'Use an http, https, or s3 URL.'],
    [{ '--encoding': 'xml' }, 'encoding', 'Use json, ndjson, or proto.'],
    [{ '--compression': 'zstd' }, 'compression', 'Use gzip or none.'],
    [
      { '--region': 'lol' },
      'region',
      'Use an AWS region code, like us-east-1.',
    ],
    [
      { '--role-arn': 'vercel-drains' },
      'role-arn',
      'Use an IAM role ARN, like arn:aws:iam::123456789012:role/vercel-drains.',
    ],
    [
      { '--encryption': 'aws:kms:sse' },
      'encryption',
      'Use AES256, aws:kms, or aws:kms:dsse.',
    ],
    [
      { '--kms-key-arn': 'alias/logs' },
      'kms-key-arn',
      'Use a KMS key ARN, like arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab.',
    ],
    [
      { '--object-acl': 'public-read' },
      'object-acl',
      'Use private, bucket-owner-read, or bucket-owner-full-control.',
    ],
  ])('rejects %j', (flags, field, message) => {
    const { changes, issues } = parse(flags);
    expect(issues).toEqual([{ field, message }]);
    expect(changes[field as keyof DeliveryChanges]).toBeUndefined();
  });

  it('names a malformed header by its position, never by its value', () => {
    expect(
      parse({ '--header': ['Authorization: ok', 'Bearer secret-token'] }).issues
    ).toEqual([
      { field: 'header', message: 'Header 2 must look like "Name: value".' },
    ]);
  });

  it('reads the options that remove a setting as null', () => {
    const { changes, issues } = parse({
      '--no-kms-key': true,
      '--no-object-acl': true,
    });
    expect(issues).toEqual([]);
    expect(changes['kms-key-arn']).toBeNull();
    expect(changes['object-acl']).toBeNull();
  });

  it('rejects setting and removing the same setting', () => {
    const { changes, issues } = parse({
      '--kms-key-arn': KMS_KEY_ARN,
      '--no-kms-key': true,
      '--object-acl': 'private',
      '--no-object-acl': true,
    });
    expect(issues).toEqual([
      {
        field: 'kms-key-arn',
        message: "Can't use --kms-key-arn with --no-kms-key.",
      },
      {
        field: 'object-acl',
        message: "Can't use --object-acl with --no-object-acl.",
      },
    ]);
    expect(changes['kms-key-arn']).toBeUndefined();
    expect(changes['object-acl']).toBeUndefined();
  });

  it('leaves --secret - for the caller to read from stdin', () => {
    expect(parse({ '--secret': '-' }).changes.secret).toBe('-');
  });

  describe('S3 URLs, with the cases of the API', () => {
    it.each([
      's3://audit-log-bucket',
      's3://audit-log-bucket/drains/team_123',
      's3://audit-log-bucket/drains/team_123/',
      's3://audit-log-bucket/drains/a%20b',
      's3://my.bucket-1/vercel',
    ])('accepts %s as given', url => {
      const { changes, issues } = parse({ '--url': url });
      expect(issues).toEqual([]);
      expect(changes.url).toBe(url);
    });

    const bucket =
      'Bucket names use 3 to 63 lowercase letters, numbers, hyphens, and periods.';
    const extras =
      'An S3 URL is s3://bucket/prefix, with no credentials, port, query, or fragment.';
    it.each([
      ['s3://MyBucket/drains/team_123', bucket],
      ['s3://ab/drains/team_123', bucket],
      ['s3://audit-log-bucket..backup/drains/team_123', bucket],
      ['s3://audit-log-bucket.-backup/drains/team_123', bucket],
      ['s3://192.168.0.1/drains/team_123', bucket],
      ['s3:///drains/team_123', bucket],
      ['s3://user@audit-log-bucket/drains/team_123', extras],
      ['s3://user:pass@audit-log-bucket/drains/team_123', extras],
      ['s3://audit-log-bucket:443/drains/team_123', extras],
      ['s3://audit-log-bucket/drains/team_123?version=1', extras],
      ['s3://audit-log-bucket/drains/team_123#hash', extras],
      [
        's3://audit-log-bucket/drains//team_123',
        "The prefix can't contain an empty segment (//).",
      ],
    ])('rejects %s but keeps it to pick the destination', (url, message) => {
      const { changes, issues } = parse({ '--url': url });
      expect(issues).toEqual([{ field: 'url', message }]);
      expect(changes.url).toBe(url);
    });
  });

  describe('AWS values, with the cases of the API', () => {
    it.each([
      'us-east-1',
      'eu-west-1',
      'ap-southeast-2',
      'us-gov-west-1',
    ])('accepts region %s', region => {
      expect(parse({ '--region': region }).issues).toEqual([]);
    });

    it.each([
      'lol',
      'US-EAST-1',
      'us-east',
      'us-east-1a',
      'useast1',
      '',
    ])('rejects region %j', region => {
      expect(parse({ '--region': region }).issues).toHaveLength(1);
    });

    it.each([
      'arn:aws:iam::123456789012:role/vercel-audit-log-drain',
      'arn:aws:iam::123456789012:role/path/vercel-audit-log-drain',
      'arn:aws-us-gov:iam::123456789012:role/vercel-audit-log-drain',
      'arn:aws-cn:iam::123456789012:role/vercel-audit-log-drain',
    ])('accepts role ARN %s', arn => {
      expect(parse({ '--role-arn': arn }).issues).toEqual([]);
    });

    it.each([
      'arn:aws:iam::123456789012:user/vercel-drain-user',
      'arn:aws:s3:::audit-log-bucket',
      'arn:aws:iam::123456789012:role/',
      'arn:aws:iam:us-east-1:123456789012:role/vercel-drain',
      'arn:aws:iam::abc:role/vercel-drain',
      'arn:aws:iam::123456789012',
      ' arn:aws:iam::123456789012:role/vercel-drain',
    ])('rejects role ARN %j', arn => {
      expect(parse({ '--role-arn': arn }).issues).toHaveLength(1);
    });

    it.each([
      KMS_KEY_ARN,
      'arn:aws:kms:us-east-1:210987654321:key/f6e148ea-1111-2222-3333-444444444444',
      'arn:aws:kms:us-east-1:123456789012:key/mrk-1234abcd12ab34cd56ef1234567890ab',
      'arn:aws-us-gov:kms:us-gov-west-1:123456789012:key/f6e148ea-1111-2222-3333-444444444444',
    ])('accepts KMS key ARN %s', arn => {
      expect(parse({ '--kms-key-arn': arn }).issues).toEqual([]);
    });

    it.each([
      ['an alias ARN', 'arn:aws:kms:us-east-1:123456789012:alias/my-key'],
      ['a bare key id', 'f6e148ea-1111-2222-3333-444444444444'],
      ['a key wildcard', 'arn:aws:kms:us-east-1:123456789012:key/*'],
      ['a non-key id', 'arn:aws:kms:us-east-1:123456789012:key/abc'],
      ['a key id with a space', 'arn:aws:kms:us-east-1:123456789012:key/a b'],
      ['a nested key id', 'arn:aws:kms:us-east-1:123456789012:key/a/b'],
      [
        'an IAM policy variable',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal the API rejects
        'arn:aws:kms:us-east-1:123456789012:key/${aws:username}',
      ],
      ['a leading or trailing space', ` ${KMS_KEY_ARN} `],
      ['a malformed ARN', 'arn:aws:kms:us-east-1:123456789012'],
      [
        'another service',
        'arn:aws:iam:us-east-1:123456789012:key/f6e148ea-1111-2222-3333-444444444444',
      ],
      [
        'a short account',
        'arn:aws:kms:us-east-1:12345:key/f6e148ea-1111-2222-3333-444444444444',
      ],
    ])('rejects %s as a KMS key ARN', (_name, arn) => {
      expect(parse({ '--kms-key-arn': arn }).issues).toHaveLength(1);
    });
  });
});

describe('resolveDelivery for a new drain', () => {
  const s3 = {
    url: 's3://acme-logs/vercel',
    region: 'us-east-1',
    'role-arn': ROLE_ARN,
  };

  it.each<[DrainType, DeliveryChanges, string]>([
    ['logs', { url: 'https://example.com/drain' }, 'http'],
    ['logs', { url: 'http://example.com/drain' }, 'http'],
    ['logs', s3, 's3'],
    ['traces', { url: 'https://example.com/v1/traces' }, 'otlphttp'],
    ['traces', s3, 's3'],
    ['analytics', { url: 'https://example.com/drain' }, 'http'],
    ['analytics', s3, 's3'],
    ['speed-insights', { url: 'https://example.com/drain' }, 'http'],
    ['speed-insights', s3, 's3'],
    ['connect', { url: 'https://example.com/drain' }, 'http'],
    ['connect', s3, 's3'],
    ['audit-logs', { url: 'https://example.com/drain' }, 'http'],
    ['audit-logs', s3, 's3'],
  ])('sends %s to %j as %s', (type, changes, kind) => {
    const { delivery, issues } = resolve(changes, { create: type });
    expect(issues).toEqual([]);
    expect(delivery?.type).toBe(kind);
  });

  it('builds an HTTP delivery with the default encoding', () => {
    expect(
      resolve({ url: 'https://example.com/drain' }, { create: 'logs' })
    ).toEqual({
      delivery: {
        type: 'http',
        endpoint: 'https://example.com/drain',
        encoding: 'json',
        headers: {},
      },
      issues: [],
    });
  });

  it('builds an OTLP delivery for traces sent over HTTP', () => {
    expect(
      resolve(
        {
          url: 'https://example.com/v1/traces',
          encoding: 'proto',
          header: { Authorization: 'Bearer token' },
        },
        { create: 'traces' }
      )
    ).toEqual({
      delivery: {
        type: 'otlphttp',
        endpoint: { traces: 'https://example.com/v1/traces' },
        encoding: 'proto',
        headers: { Authorization: 'Bearer token' },
      },
      issues: [],
    });
  });

  it.each([
    ['logs', 'gzip'],
    ['traces', 'gzip'],
    ['analytics', 'gzip'],
    ['speed-insights', 'gzip'],
    ['connect', 'gzip'],
    ['audit-logs', 'none'],
  ] as const)("builds a %s S3 delivery with the dashboard's defaults", (type, compression) => {
    expect(resolve(s3, { create: type })).toEqual({
      delivery: {
        type: 's3',
        endpoint: 's3://acme-logs/vercel',
        encoding: 'json',
        compression,
        fileStructure: 'hive',
        roleArn: ROLE_ARN,
        region: 'us-east-1',
        serverSideEncryption: 'AES256',
      },
      issues: [],
    });
  });

  it('builds an S3 delivery with every setting', () => {
    expect(
      resolve(
        {
          ...s3,
          encoding: 'ndjson',
          compression: 'gzip',
          encryption: 'aws:kms',
          'kms-key-arn': KMS_KEY_ARN,
          'object-acl': 'private',
        },
        { create: 'audit-logs' }
      ).delivery
    ).toEqual({
      type: 's3',
      endpoint: 's3://acme-logs/vercel',
      encoding: 'ndjson',
      compression: 'gzip',
      fileStructure: 'hive',
      roleArn: ROLE_ARN,
      region: 'us-east-1',
      serverSideEncryption: 'aws:kms',
      kmsKeyId: KMS_KEY_ARN,
      objectAcl: 'private',
    });
  });

  it('needs --region and --role-arn for Amazon S3', () => {
    expect(resolve({ url: s3.url }, { create: 'logs' })).toEqual({
      delivery: undefined,
      issues: [
        {
          field: 'region',
          message: "Amazon S3 needs the bucket's AWS region. Pass --region.",
        },
        {
          field: 'role-arn',
          message:
            'Amazon S3 needs the IAM role Vercel assumes to write to the bucket. Pass --role-arn.',
        },
      ],
    });
  });

  it.each<[DeliveryChanges, string]>([
    [{ region: 'us-east-1' }, 'region'],
    [{ 'role-arn': ROLE_ARN }, 'role-arn'],
    [{ compression: 'gzip' }, 'compression'],
    [{ encryption: 'aws:kms' }, 'encryption'],
    [{ 'kms-key-arn': KMS_KEY_ARN }, 'kms-key-arn'],
    [{ 'object-acl': 'private' }, 'object-acl'],
  ])('rejects %j for an HTTP or OTLP endpoint', (changes, option) => {
    for (const type of ['logs', 'traces'] as const) {
      expect(
        resolve({ url: 'https://example.com', ...changes }, { create: type })
      ).toEqual({
        delivery: undefined,
        issues: [
          {
            field: option,
            message: `Only drains to Amazon S3 take --${option}. Remove --${option}.`,
          },
        ],
      });
    }
  });

  it.each<[DeliveryChanges, string]>([
    [{ header: { Authorization: 'Bearer token' } }, 'header'],
    [{ secret: '-' }, 'secret'],
  ])('rejects %j for Amazon S3', (changes, option) => {
    expect(resolve({ ...s3, ...changes }, { create: 'logs' })).toEqual({
      delivery: undefined,
      issues: [
        {
          field: option,
          message: `Only drains to an HTTP endpoint take --${option}. Remove --${option}.`,
        },
      ],
    });
  });

  it.each<[DrainType, DeliveryChanges, string]>([
    [
      'logs',
      { url: 'https://example.com', encoding: 'proto' },
      'Use json or ndjson for an HTTP endpoint.',
    ],
    [
      'traces',
      { url: 'https://example.com', encoding: 'ndjson' },
      'Use json or proto for an OTLP endpoint.',
    ],
    [
      'traces',
      { ...s3, encoding: 'proto' },
      'Use json or ndjson for Amazon S3.',
    ],
  ])('rejects an encoding the destination of %s %j does not take', (type, changes, message) => {
    expect(resolve(changes, { create: type }).issues).toEqual([
      { field: 'encoding', message },
    ]);
  });

  it.each<[string, string]>([
    [
      'acme-logs/vercel',
      'Use a full URL, like https://example.com/drain or s3://bucket/prefix.',
    ],
    ['ftp://example.com', 'Use an http, https, or s3 URL.'],
  ])('reports only the URL when %s is unusable', (url, message) => {
    const issues: Issue[] = [];
    const changes = parseDeliveryOptions(
      { '--url': url, '--region': 'us-east-1', '--role-arn': ROLE_ARN },
      issues
    );
    expect(
      resolveDelivery(changes, { create: 'logs' }, issues)
    ).toBeUndefined();
    expect(issues).toEqual([{ field: 'url', message }]);
  });

  it('checks the other options of a URL with a bad bucket and builds nothing', () => {
    const issues: Issue[] = [];
    const changes = parseDeliveryOptions(
      { '--url': 's3://Acme_Logs/vercel', '--header': ['X-Token: abc'] },
      issues
    );
    expect(
      resolveDelivery(changes, { create: 'logs' }, issues)
    ).toBeUndefined();
    expect(issues.map(issue => issue.field)).toEqual([
      'url',
      'header',
      'region',
      'role-arn',
    ]);
  });

  describe('KMS key', () => {
    it.each([
      'aws:kms',
      'aws:kms:dsse',
    ] as const)('takes a key with %s encryption', encryption => {
      expect(
        resolve(
          { ...s3, encryption, 'kms-key-arn': KMS_KEY_ARN },
          { create: 'logs' }
        ).delivery
      ).toMatchObject({
        serverSideEncryption: encryption,
        kmsKeyId: KMS_KEY_ARN,
      });
    });

    it.each([
      undefined,
      'AES256',
    ] as const)('rejects a key with %s encryption', encryption => {
      expect(
        resolve(
          { ...s3, encryption, 'kms-key-arn': KMS_KEY_ARN },
          { create: 'logs' }
        ).issues
      ).toEqual([
        {
          field: 'kms-key-arn',
          message:
            'A KMS key needs aws:kms or aws:kms:dsse encryption. Change --encryption, or remove --kms-key-arn.',
        },
      ]);
    });

    it("rejects a key outside the bucket's region", () => {
      expect(
        resolve(
          {
            ...s3,
            encryption: 'aws:kms',
            'kms-key-arn':
              'arn:aws:kms:us-west-2:123456789012:key/f6e148ea-1111-2222-3333-444444444444',
          },
          { create: 'logs' }
        ).issues
      ).toEqual([
        {
          field: 'kms-key-arn',
          message:
            'The key is in us-west-2 and the bucket is in us-east-1. Use a key in us-east-1.',
        },
      ]);
    });

    it("rejects a key outside the role's partition", () => {
      expect(
        resolve(
          {
            ...s3,
            encryption: 'aws:kms',
            'kms-key-arn':
              'arn:aws-us-gov:kms:us-east-1:123456789012:key/f6e148ea-1111-2222-3333-444444444444',
          },
          { create: 'logs' }
        ).issues
      ).toEqual([
        {
          field: 'kms-key-arn',
          message:
            "The key is in the aws-us-gov partition and the role is in aws. Use a key in the role's partition.",
        },
      ]);
    });
  });
});

describe('resolveDelivery for a stored drain', () => {
  it('sends nothing when no delivery option is passed', () => {
    expect(resolve({}, { update: drain(storedS3) })).toEqual({
      delivery: undefined,
      issues: [],
    });
  });

  it('keeps every S3 setting that no option names', () => {
    expect(
      resolve(
        { url: 's3://acme-logs/vercel/v2', compression: 'none' },
        { update: drain(storedS3) }
      )
    ).toEqual({
      delivery: {
        ...storedS3,
        endpoint: 's3://acme-logs/vercel/v2',
        compression: 'none',
      },
      issues: [],
    });
  });

  it('replaces each S3 setting an option names', () => {
    const key =
      'arn:aws:kms:eu-west-1:123456789012:key/mrk-1234abcd12ab34cd56ef1234567890ab';
    expect(
      resolve(
        {
          encoding: 'json',
          region: 'eu-west-1',
          'role-arn': 'arn:aws:iam::123456789012:role/other',
          encryption: 'aws:kms:dsse',
          'kms-key-arn': key,
          'object-acl': 'private',
        },
        { update: drain(storedS3) }
      ).delivery
    ).toEqual({
      ...storedS3,
      encoding: 'json',
      region: 'eu-west-1',
      roleArn: 'arn:aws:iam::123456789012:role/other',
      serverSideEncryption: 'aws:kms:dsse',
      kmsKeyId: key,
      objectAcl: 'private',
    });
  });

  it('removes the KMS key and the object ACL', () => {
    const { delivery, issues } = resolve(
      { 'kms-key-arn': null, 'object-acl': null },
      { update: drain(storedS3) }
    );
    expect(issues).toEqual([]);
    expect(delivery).toMatchObject({ serverSideEncryption: 'aws:kms' });
    expect(delivery).not.toHaveProperty('kmsKeyId');
    expect(delivery).not.toHaveProperty('objectAcl');
  });

  it('sends back a stored setting it does not know', () => {
    const stored = { ...storedS3, objectLock: { mode: 'GOVERNANCE' } };
    expect(
      resolve({ compression: 'none' }, { update: drain(stored) }).delivery
    ).toEqual({ ...stored, compression: 'none' });
  });

  it('never fills in a default the stored delivery lacks', () => {
    const { serverSideEncryption, kmsKeyId, objectAcl, ...minimal } = storedS3;
    expect(
      resolve({ encoding: 'json' }, { update: drain(minimal) }).delivery
    ).toEqual({ ...minimal, encoding: 'json' });
  });

  it('returns the same delivery for the same input', () => {
    const changes = { url: 's3://acme-logs/v2', 'kms-key-arn': null };
    const target = { update: drain(storedS3) };
    expect(resolve(changes, target)).toEqual(resolve(changes, target));
  });

  it('keeps the HTTP settings no option names, with the stored secret', () => {
    expect(
      resolve({ url: 'https://example.com/new' }, { update: drain(storedHttp) })
        .delivery
    ).toEqual({ ...storedHttp, endpoint: 'https://example.com/new' });
  });

  it('replaces all headers of an HTTP delivery', () => {
    expect(
      resolve(
        { header: { 'X-Team': 'acme' }, encoding: 'json' },
        { update: drain(storedHttp) }
      ).delivery
    ).toEqual({
      ...storedHttp,
      encoding: 'json',
      headers: { 'X-Team': 'acme' },
    });
  });

  it('keeps the OTLP endpoint shape', () => {
    expect(
      resolve(
        { url: 'https://example.com/v2/traces' },
        { update: drain(storedOtlp, { schemas: { trace: { version: 'v1' } } }) }
      ).delivery
    ).toEqual({
      ...storedOtlp,
      endpoint: { traces: 'https://example.com/v2/traces' },
    });
  });

  it.each<[Drain['delivery'], DeliveryChanges, string]>([
    [
      storedHttp,
      { url: 's3://acme-logs/vercel', region: 'us-east-1', secret: 'x' },
      'This drain delivers to an HTTP endpoint. To deliver to Amazon S3, create a new drain.',
    ],
    [
      storedOtlp,
      { url: 's3://acme-logs/vercel' },
      'This drain delivers to an OTLP endpoint. To deliver to Amazon S3, create a new drain.',
    ],
    [
      storedS3,
      { url: 'https://example.com/drain', header: { 'X-Team': 'acme' } },
      'This drain delivers to Amazon S3. To deliver to an HTTP endpoint, create a new drain.',
    ],
  ])('refuses to move %j to another destination, in one issue', (stored, changes, message) => {
    expect(resolve(changes, { update: drain(stored) })).toEqual({
      delivery: undefined,
      issues: [{ field: 'url', message }],
    });
  });

  it.each<[DeliveryChanges, string]>([
    [{ region: 'us-east-1' }, 'region'],
    [{ compression: 'gzip' }, 'compression'],
    [{ 'kms-key-arn': null }, 'no-kms-key'],
    [{ 'object-acl': null }, 'no-object-acl'],
  ])('rejects %j on an HTTP drain, naming the option passed', (changes, option) => {
    expect(resolve(changes, { update: drain(storedHttp) }).issues).toEqual([
      {
        field: option,
        message: `Only drains to Amazon S3 take --${option}. Remove --${option}.`,
      },
    ]);
  });

  it('rejects --header and --secret on an S3 drain', () => {
    expect(
      resolve(
        { header: { 'X-Team': 'acme' }, secret: '-' },
        { update: drain(storedS3) }
      ).issues.map(issue => issue.field)
    ).toEqual(['header', 'secret']);
  });

  it('refuses a drain an integration manages', () => {
    expect(
      resolve(
        { secret: 'mine', encoding: 'json' },
        {
          update: drain(storedHttp, {
            source: { kind: 'integration', integrationId: 'oac_1' },
          }),
        }
      )
    ).toEqual({
      delivery: undefined,
      issues: [
        {
          field: 'encoding',
          message:
            "An integration manages this drain's destination. Update it in the integration's settings.",
        },
      ],
    });
  });

  it.each<[Drain['delivery']]>([
    [{ type: 'clickhouse', endpoint: 'https://ch.example.com', table: 'logs' }],
    [undefined],
  ])('refuses a destination the CLI does not write: %j', stored => {
    expect(
      resolve({ url: 'https://example.com' }, { update: drain(stored) })
    ).toEqual({
      delivery: undefined,
      issues: [
        {
          field: 'url',
          message:
            "This drain's destination isn't one the CLI can update. Update it in the dashboard.",
        },
      ],
    });
  });

  describe('KMS key', () => {
    it('refuses to leave a stored key without KMS encryption', () => {
      expect(
        resolve({ encryption: 'AES256' }, { update: drain(storedS3) })
      ).toEqual({
        delivery: undefined,
        issues: [
          {
            field: 'kms-key-arn',
            message:
              'A KMS key needs aws:kms or aws:kms:dsse encryption. Change --encryption, or pass --no-kms-key.',
          },
        ],
      });
    });

    it('goes back to AES256 once the key is removed', () => {
      const { delivery, issues } = resolve(
        { encryption: 'AES256', 'kms-key-arn': null },
        { update: drain(storedS3) }
      );
      expect(issues).toEqual([]);
      expect(delivery).toMatchObject({ serverSideEncryption: 'AES256' });
      expect(delivery).not.toHaveProperty('kmsKeyId');
    });

    it('checks the stored key against a new region', () => {
      expect(
        resolve({ region: 'eu-west-1' }, { update: drain(storedS3) }).issues
      ).toEqual([
        {
          field: 'kms-key-arn',
          message:
            'The key is in us-east-1 and the bucket is in eu-west-1. Use a key in eu-west-1.',
        },
      ]);
    });

    it('checks the stored key against a new role', () => {
      expect(
        resolve(
          { 'role-arn': 'arn:aws-cn:iam::123456789012:role/vercel-drains' },
          { update: drain(storedS3) }
        ).issues
      ).toEqual([
        {
          field: 'kms-key-arn',
          message:
            "The key is in the aws partition and the role is in aws-cn. Use a key in the role's partition.",
        },
      ]);
    });
  });
});

describe('withSecret', () => {
  it('signs an HTTP or OTLP delivery with the secret', () => {
    expect(withSecret(storedHttp, 'new-secret')).toEqual({
      ...storedHttp,
      secret: 'new-secret',
    });
    expect(withSecret(storedOtlp, 'new-secret')).toEqual({
      ...storedOtlp,
      secret: 'new-secret',
    });
  });

  it('keeps the delivery as it is without a secret', () => {
    expect(withSecret(storedHttp, undefined)).toEqual(storedHttp);
    expect(withSecret(storedS3, undefined)).toEqual(storedS3);
  });
});

describe('describeDelivery', () => {
  it('shows only the host of an HTTP endpoint by default', () => {
    const stored = {
      ...storedHttp,
      endpoint: 'https://user:pass@logs.acme.io:8443/in/tok?key=abc',
    };
    expect(describeDelivery(drain(stored))).toEqual({
      endpoint: 'logs.acme.io:8443',
      details: [
        ['Encoding', 'ndjson'],
        ['Headers', 'Authorization'],
        ['Signed', 'Yes'],
      ],
    });
    expect(
      describeDelivery(drain(stored), { showFullUrl: true }).endpoint
    ).toBe(stored.endpoint);
  });

  it('reads the endpoint of an OTLP delivery', () => {
    expect(describeDelivery(drain(storedOtlp))).toEqual({
      endpoint: 'example.com',
      details: [
        ['Encoding', 'proto'],
        ['Signed', 'No'],
      ],
    });
  });

  it('shows an S3 URL in full, with the settings of the bucket', () => {
    const description = {
      endpoint: 's3://acme-logs/vercel',
      details: [
        ['Region', 'us-east-1'],
        ['Role ARN', ROLE_ARN],
        ['External ID', 'vercel-team:team_acme'],
        ['Encoding', 'ndjson'],
        ['Compression', 'gzip'],
        ['Encryption', 'aws:kms'],
        ['KMS Key ARN', KMS_KEY_ARN],
        ['Object ACL', 'bucket-owner-full-control'],
      ],
    };
    expect(describeDelivery(drain(storedS3))).toEqual(description);
    expect(describeDelivery(drain(storedS3), { showFullUrl: true })).toEqual(
      description
    );
  });

  it('shows the encryption S3 applies when none is stored', () => {
    const { serverSideEncryption, kmsKeyId, objectAcl, ...minimal } = storedS3;
    expect(describeDelivery(drain(minimal)).details).toEqual([
      ['Region', 'us-east-1'],
      ['Role ARN', ROLE_ARN],
      ['External ID', 'vercel-team:team_acme'],
      ['Encoding', 'ndjson'],
      ['Compression', 'gzip'],
      ['Encryption', 'AES256'],
    ]);
  });

  it('shows what it can of a delivery it does not know', () => {
    expect(
      describeDelivery(
        drain({
          type: 'clickhouse',
          endpoint: 'https://ch.example.com:8443/db',
          table: 'logs',
        })
      )
    ).toEqual({ endpoint: 'ch.example.com:8443', details: [['Signed', 'No']] });
    expect(describeDelivery(drain(undefined))).toEqual({
      endpoint: undefined,
      details: [['Signed', 'No']],
    });
  });
});

describe('capabilitiesOf', () => {
  it.each([
    [{ log: { version: 'v1' } }, true, true, true],
    [{ trace: { version: 'v1' } }, false, true, true],
    [{ analytics: { version: 'v2' } }, false, true, true],
    [{ speed_insights: { version: 'v1' } }, false, true, true],
    [{ audit_log: { version: 'v1' } }, false, false, false],
    [{ audit_log: { version: 'splunkhecv1' } }, false, false, false],
    [{ ai_gateway: { version: 'v1' } }, false, true, true],
    [{ connect: { version: 'v1' } }, false, true, true],
    [{}, false, true, true],
  ])('reads %j', (schemas, filters, projects, sampling) => {
    expect(capabilitiesOf(schemas)).toEqual({
      filters,
      projects,
      sampling,
    });
  });
});
