import { client } from './client';
import type {
  Flag,
  SdkKey,
  CreatedSdkKey,
  FlagSettings,
  FlagVersion,
  Segment,
  SegmentMembershipOperation,
  UpdateFlagRequest,
  StaleFlag,
  FlagsProjectConnection,
} from '../../src/util/flags/types';

type FlagWithMockEtag = Flag & {
  etag?: string;
  ifMatch?: string;
};

function getFlagEtag(flag: FlagWithMockEtag): string {
  return flag.etag ?? `"${flag.id}-${flag.revision}"`;
}

function getExpectedIfMatch(flag: FlagWithMockEtag): string {
  return flag.ifMatch ?? getFlagEtag(flag);
}

export const defaultFlagSettings: FlagSettings = {
  typeName: 'settings',
  projectId: 'vercel-flags-test',
  enabled: true,
  environments: ['production', 'preview', 'development'],
  entities: [
    {
      kind: 'user',
      label: 'User',
      attributes: [
        {
          key: 'plan',
          type: 'string',
          labels: [
            { value: 'pro', label: 'Pro Plan' },
            { value: 'enterprise', label: 'Enterprise Plan' },
          ],
        },
        {
          key: 'userId',
          type: 'string',
        },
        {
          key: 'signupAt',
          type: 'timestamp',
        },
      ],
    },
  ],
};

export const defaultFlags: Flag[] = [
  {
    id: 'flag_abc123',
    slug: 'my-feature',
    description: 'My awesome feature flag',
    kind: 'boolean',
    state: 'active',
    variants: [
      { id: 'off', value: false, label: 'Off' },
      { id: 'on', value: true, label: 'On' },
    ],
    environments: {
      production: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'off' },
        pausedOutcome: { type: 'variant', variantId: 'off' },
        rules: [
          {
            id: 'rule_1',
            conditions: [
              {
                lhs: { type: 'entity', kind: 'user', attribute: 'plan' },
                cmp: 'eq',
                rhs: 'pro',
              },
            ],
            outcome: { type: 'variant', variantId: 'on' },
          },
          {
            id: 'rule_2',
            conditions: [
              {
                lhs: { type: 'entity', kind: 'user', attribute: 'userId' },
                cmp: 'in',
                rhs: {
                  type: 'list',
                  items: [{ value: 'user_001' }, { value: 'user_002' }],
                },
              },
            ],
            outcome: { type: 'variant', variantId: 'on' },
          },
        ],
      },
      preview: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'on' },
        pausedOutcome: { type: 'variant', variantId: 'off' },
        rules: [],
      },
      development: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'on' },
        pausedOutcome: { type: 'variant', variantId: 'off' },
        rules: [],
      },
    },
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 3600000,
    createdBy: 'user_123',
    projectId: 'vercel-flags-test',
    ownerId: 'team_dummy',
    revision: 1,
    seed: 12345,
    typeName: 'flag',
  },
  {
    id: 'flag_def456',
    slug: 'another-feature',
    description: 'Another feature flag',
    kind: 'string',
    state: 'active',
    variants: [
      { id: 'default', value: 'control', label: 'Control' },
      { id: 'variant-a', value: 'variant-a', label: 'Variant A' },
    ],
    environments: {
      production: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'default' },
        pausedOutcome: { type: 'variant', variantId: 'default' },
        rules: [],
      },
      preview: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'default' },
        pausedOutcome: { type: 'variant', variantId: 'default' },
        rules: [],
      },
      development: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'default' },
        pausedOutcome: { type: 'variant', variantId: 'default' },
        rules: [],
      },
    },
    createdAt: Date.now() - 172800000,
    updatedAt: Date.now() - 7200000,
    createdBy: 'user_123',
    projectId: 'vercel-flags-test',
    ownerId: 'team_dummy',
    revision: 2,
    seed: 67890,
    typeName: 'flag',
  },
];

export const defaultStaleFlags: StaleFlag[] = [
  {
    slug: 'my-feature',
    reason: 'unused',
  },
  {
    slug: 'another-feature',
    reason: 'redundant',
  },
];

export const defaultSdkKeys: SdkKey[] = [
  {
    hashKey: 'sdk_key_abc123',
    projectId: 'vercel-flags-test',
    type: 'server',
    environment: 'production',
    createdBy: 'user_123',
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 86400000,
    label: 'Production Server',
    partialKeyValue: 'vf_server_abc********',
  },
  {
    hashKey: 'sdk_key_def456',
    projectId: 'vercel-flags-test',
    type: 'client',
    environment: 'preview',
    createdBy: 'user_123',
    createdAt: Date.now() - 172800000,
    updatedAt: Date.now() - 172800000,
    partialKeyValue: 'vf_client_def********',
  },
];

export const defaultFlagVersions: FlagVersion[] = [
  {
    id: 'flag_version_3',
    flagId: 'flag_abc123',
    revision: 3,
    createdAt: Date.now() - 3600000,
    createdBy: 'user_456',
    message: 'Enabled production rollout',
    changedEnvironments: ['production'],
    metadata: {
      creator: {
        id: 'user_456',
        name: 'Ada Lovelace',
      },
    },
    data: {
      description: defaultFlags[0].description,
      variants: defaultFlags[0].variants,
      environments: defaultFlags[0].environments,
      seed: defaultFlags[0].seed,
      state: defaultFlags[0].state,
    },
  },
  {
    id: 'flag_version_2',
    flagId: 'flag_abc123',
    revision: 2,
    createdAt: Date.now() - 7200000,
    createdBy: 'user_123',
    message: 'Updated preview defaults',
    changedEnvironments: ['preview'],
    metadata: {
      creator: {
        id: 'user_123',
        name: 'Grace Hopper',
      },
    },
    data: {
      description: defaultFlags[0].description,
      variants: defaultFlags[0].variants,
      environments: defaultFlags[0].environments,
      seed: defaultFlags[0].seed,
      state: defaultFlags[0].state,
    },
  },
  {
    id: 'flag_version_1',
    flagId: 'flag_abc123',
    revision: 1,
    createdAt: Date.now() - 86400000,
    createdBy: 'user_123',
    message: 'Created flag',
    changedEnvironments: ['production', 'preview', 'development'],
    metadata: {
      creator: {
        id: 'user_123',
        name: 'Grace Hopper',
      },
    },
    data: {
      description: defaultFlags[0].description,
      variants: defaultFlags[0].variants,
      environments: defaultFlags[0].environments,
      seed: defaultFlags[0].seed,
      state: defaultFlags[0].state,
    },
  },
  {
    id: 'flag_version_4',
    flagId: 'flag_def456',
    revision: 2,
    createdAt: Date.now() - 7200000,
    createdBy: 'user_123',
    message: 'Created string flag',
    changedEnvironments: ['production', 'preview', 'development'],
    metadata: {
      creator: {
        id: 'user_123',
        name: 'Grace Hopper',
      },
    },
    data: {
      description: defaultFlags[1].description,
      variants: defaultFlags[1].variants,
      environments: defaultFlags[1].environments,
      seed: defaultFlags[1].seed,
      state: defaultFlags[1].state,
    },
  },
];

export const defaultSegments: Segment[] = [
  {
    id: 'seg_beta123',
    slug: 'beta-users',
    label: 'Beta users',
    description: 'Users opted into the beta',
    usedByFlags: ['my-feature'],
    usedBySegments: [],
    data: {
      rules: [
        {
          id: 'rule_plan',
          conditions: [
            {
              lhs: { type: 'entity', kind: 'user', attribute: 'plan' },
              cmp: 'eq',
              rhs: 'pro',
            },
          ],
          outcome: { type: 'all' },
        },
      ],
      include: {
        user: {
          id: [{ value: 'user_123', note: 'founder' }],
        },
      },
      exclude: {},
    },
    hint: 'Users opted into the beta',
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 3600000,
    createdBy: 'user_123',
    projectId: 'vercel-flags-test',
    typeName: 'segment',
  },
  {
    id: 'seg_staff456',
    slug: 'staff',
    label: 'Staff',
    usedByFlags: [],
    usedBySegments: [],
    data: {
      rules: [],
      include: {
        user: {
          email: [{ value: 'me@company.com' }],
        },
      },
      exclude: {},
    },
    hint: 'Internal staff',
    createdAt: Date.now() - 172800000,
    updatedAt: Date.now() - 7200000,
    createdBy: 'user_123',
    projectId: 'vercel-flags-test',
    typeName: 'segment',
  },
];

/** An API error that the flag PATCH mock returns instead of applying the update. */
export interface MockFlagRejection {
  status: number;
  error: { code: string; message: string };
}

export function useFlags(
  flagsList: Flag[] = defaultFlags,
  sdkKeysList: SdkKey[] = defaultSdkKeys,
  settings: FlagSettings = defaultFlagSettings,
  segmentsList: Segment[] = defaultSegments,
  onUpdateFlag?: (request: UpdateFlagRequest) => MockFlagRejection | void,
  onGetSettings?: () => void,
  versionsList: FlagVersion[] = defaultFlagVersions,
  staleFlagCandidates: Array<StaleFlag | null> = defaultStaleFlags
) {
  // Get flag settings
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/settings',
    (_req, res) => {
      onGetSettings?.();
      res.json(settings);
    }
  );

  // Update flag settings (entities are replaced as a whole)
  client.scenario.patch(
    '/v1/projects/:projectId/feature-flags/settings',
    (req, res) => {
      if (req.body.entities) {
        settings.entities = req.body.entities;
      }
      if (req.body.enabled !== undefined) {
        settings.enabled = req.body.enabled;
      }
      if (req.body.environments) {
        settings.environments = req.body.environments;
      }
      res.status(201).json(settings);
    }
  );

  // Database-backed v1 and search-backed v2 listings share pagination here.
  client.scenario.get(
    '/:version(v1|v2)/projects/:projectId/feature-flags/flags',
    (req, res) => {
      const state = req.query.state || 'active';
      const search = req.query.search as string | undefined;
      const createdBy = req.query.createdBy as string | undefined;
      const tags = toArray(req.query.tags);
      const maintainerIds = toArray(req.query.maintainerIds);

      let filteredFlags = flagsList.filter(f => f.state === state);
      if (search) {
        const needle = search.toLowerCase();
        filteredFlags = filteredFlags.filter(
          f =>
            f.slug.toLowerCase().includes(needle) ||
            (f.description ?? '').toLowerCase().includes(needle)
        );
      }
      if (createdBy) {
        filteredFlags = filteredFlags.filter(f => f.createdBy === createdBy);
      }
      if (tags.length > 0) {
        filteredFlags = filteredFlags.filter(f =>
          tags.every(tag => (f.tags ?? []).includes(tag))
        );
      }
      if (maintainerIds.length > 0) {
        filteredFlags = filteredFlags.filter(f =>
          maintainerIds.some(id => (f.maintainerIds ?? []).includes(id))
        );
      }

      // The CLI always sends `limit`; fall back to a single full page otherwise.
      const limit = req.query.limit
        ? Number(req.query.limit)
        : filteredFlags.length;
      const offset = req.query.cursor ? Number(req.query.cursor) : 0;
      const page = filteredFlags.slice(offset, offset + limit);
      const nextOffset = offset + limit;
      const next =
        nextOffset < filteredFlags.length ? String(nextOffset) : null;

      res.json({ data: page, pagination: { next } });
    }
  );

  // List flag versions
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/flags/:flagIdOrSlug/versions',
    (req, res) => {
      const { flagIdOrSlug } = req.params;
      const flag = flagsList.find(
        f => f.id === flagIdOrSlug || f.slug === flagIdOrSlug
      );
      if (!flag) {
        res.status(404).json({ error: { message: 'Flag not found' } });
        return;
      }

      const environment = req.query.environment as string | undefined;
      let filteredVersions = versionsList.filter(
        version => version.flagId === flag.id
      );
      if (environment) {
        filteredVersions = filteredVersions.filter(version =>
          version.changedEnvironments.includes(environment)
        );
      }

      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const offset = req.query.cursor ? Number(req.query.cursor) : 0;
      const page = filteredVersions.slice(offset, offset + limit);
      const nextOffset = offset + limit;
      const next =
        nextOffset < filteredVersions.length ? String(nextOffset) : null;

      res.json({
        versions: page,
        pagination: {
          cursor: next,
          hasNext: next !== null,
        },
      });
    }
  );

  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/stale-flags',
    (req, res) => {
      const limit = req.query.limit
        ? Number(req.query.limit)
        : staleFlagCandidates.length;
      const offset = req.query.cursor ? Number(req.query.cursor) : 0;
      const candidatePage = staleFlagCandidates.slice(offset, offset + limit);
      const page = candidatePage.filter(
        (flag): flag is StaleFlag => flag !== null
      );
      const nextOffset = offset + limit;
      const next =
        nextOffset < staleFlagCandidates.length ? String(nextOffset) : null;

      res.json({ data: page, pagination: { next } });
    }
  );

  // Get single flag
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/flags/:flagIdOrSlug',
    (req, res) => {
      const { flagIdOrSlug } = req.params;
      const flag = flagsList.find(
        f => f.id === flagIdOrSlug || f.slug === flagIdOrSlug
      );
      if (flag) {
        const etag = getFlagEtag(flag as FlagWithMockEtag);
        if (etag) {
          res.setHeader('ETag', etag);
          res.json(flag);
        } else {
          // Express auto-generates a weak ETag inside res.json() whenever the
          // header is unset, so write the body directly to simulate a server
          // that omits the ETag header (a flag with `etag: ''` opts in).
          res.status(200);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(flag));
        }
      } else {
        res.status(404).json({ error: { message: 'Flag not found' } });
      }
    }
  );

  // Create flag
  client.scenario.put(
    '/v1/projects/:projectId/feature-flags/flags',
    (req, res) => {
      const newFlag: Flag = {
        id: `flag_${Date.now()}`,
        slug: req.body.slug,
        description: req.body.description,
        kind: req.body.kind || 'boolean',
        state: 'active',
        variants: req.body.variants || [
          { id: 'off', value: false, label: 'Off' },
          { id: 'on', value: true, label: 'On' },
        ],
        environments: req.body.environments,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        createdBy: 'user_123',
        projectId: req.params.projectId,
        ownerId: 'team_dummy',
        revision: 1,
        seed: Math.floor(Math.random() * 100000),
        typeName: 'flag',
      };
      flagsList.push(newFlag);
      res.status(201).json(newFlag);
    }
  );

  // Update flag
  client.scenario.patch(
    '/v1/projects/:projectId/feature-flags/flags/:flagIdOrSlug',
    (req, res) => {
      const { flagIdOrSlug } = req.params;
      const flagIndex = flagsList.findIndex(
        f => f.id === flagIdOrSlug || f.slug === flagIdOrSlug
      );
      if (flagIndex !== -1) {
        const rejection = onUpdateFlag?.(req.body as UpdateFlagRequest);
        if (rejection) {
          res.status(rejection.status).json({ error: rejection.error });
          return;
        }
        const flag = flagsList[flagIndex];
        const ifMatch = req.headers['if-match'];
        const expectedIfMatch = getExpectedIfMatch(flag as FlagWithMockEtag);

        if (
          ifMatch &&
          (Array.isArray(ifMatch) ? ifMatch[0] : ifMatch) !== expectedIfMatch
        ) {
          res.status(412).json({
            error: {
              message: 'Precondition Failed',
            },
          });
          return;
        }

        const updatedFlag = {
          ...flag,
          ...req.body,
          updatedAt: Date.now(),
          revision: flag.revision + 1,
        };
        // Merge environments if provided
        if (req.body.environments) {
          updatedFlag.environments = {
            ...flag.environments,
            ...req.body.environments,
          };
          // Merge individual environment configs
          for (const [env, config] of Object.entries(req.body.environments)) {
            if (flag.environments[env]) {
              updatedFlag.environments[env] = {
                ...flag.environments[env],
                ...(config as object),
              };
            }
          }
        }
        flagsList[flagIndex] = updatedFlag;
        res.setHeader('ETag', getFlagEtag(updatedFlag as FlagWithMockEtag));
        res.json(updatedFlag);
      } else {
        res.status(404).json({ error: { message: 'Flag not found' } });
      }
    }
  );

  // Delete flag
  client.scenario.delete(
    '/v1/projects/:projectId/feature-flags/flags/:flagIdOrSlug',
    (req, res) => {
      const { flagIdOrSlug } = req.params;
      const flagIndex = flagsList.findIndex(
        f => f.id === flagIdOrSlug || f.slug === flagIdOrSlug
      );
      if (flagIndex !== -1) {
        flagsList.splice(flagIndex, 1);
        res.status(204).send();
      } else {
        res.status(404).json({ error: { message: 'Flag not found' } });
      }
    }
  );

  // List segments
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/segments',
    (_req, res) => {
      res.json({ data: segmentsList });
    }
  );

  // Get single segment
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/segments/:segmentIdOrSlug',
    (req, res) => {
      const { segmentIdOrSlug } = req.params;
      const segment = segmentsList.find(
        s => s.id === segmentIdOrSlug || s.slug === segmentIdOrSlug
      );
      if (segment) {
        res.json(segment);
      } else {
        res.status(404).json({ error: { message: 'Segment not found' } });
      }
    }
  );

  // Create segment
  client.scenario.put(
    '/v1/projects/:projectId/feature-flags/segments',
    (req, res) => {
      const newSegment: Segment = {
        id: `seg_${Date.now()}`,
        slug: req.body.slug,
        label: req.body.label,
        description: req.body.description,
        usedByFlags: [],
        usedBySegments: [],
        data: req.body.data,
        hint: req.body.hint,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        createdBy: 'user_123',
        projectId: req.params.projectId,
        typeName: 'segment',
      };
      segmentsList.push(newSegment);
      res.status(201).json(newSegment);
    }
  );

  // Update segment
  client.scenario.patch(
    '/v1/projects/:projectId/feature-flags/segments/:segmentIdOrSlug',
    (req, res) => {
      const { segmentIdOrSlug } = req.params;
      const segmentIndex = segmentsList.findIndex(
        s => s.id === segmentIdOrSlug || s.slug === segmentIdOrSlug
      );
      if (segmentIndex === -1) {
        res.status(404).json({ error: { message: 'Segment not found' } });
        return;
      }

      const segment = segmentsList[segmentIndex];
      const updatedSegment: Segment = {
        ...segment,
        ...req.body,
        data: req.body.data || segment.data,
        updatedAt: Date.now(),
      };

      if (req.body.operations) {
        updatedSegment.data = applySegmentOperationsForMock(
          updatedSegment.data,
          req.body.operations
        );
      }

      segmentsList[segmentIndex] = updatedSegment;
      res.json(updatedSegment);
    }
  );

  // Delete segment
  client.scenario.delete(
    '/v1/projects/:projectId/feature-flags/segments/:segmentIdOrSlug',
    (req, res) => {
      const { segmentIdOrSlug } = req.params;
      const segmentIndex = segmentsList.findIndex(
        s => s.id === segmentIdOrSlug || s.slug === segmentIdOrSlug
      );
      if (segmentIndex !== -1) {
        const segment = segmentsList[segmentIndex];
        if (
          (segment.usedByFlags?.length ?? 0) > 0 ||
          (segment.usedBySegments?.length ?? 0) > 0
        ) {
          const flags = (segment.usedByFlags ?? []).map(reference => {
            const flag = flagsList.find(
              item => item.id === reference || item.slug === reference
            );
            return flag
              ? { id: flag.id, name: flag.slug, slug: flag.slug }
              : { id: reference };
          });
          const segments = (segment.usedBySegments ?? []).map(reference => {
            const usedBySegment = segmentsList.find(
              item => item.id === reference || item.slug === reference
            );
            return usedBySegment
              ? {
                  id: usedBySegment.id,
                  label: usedBySegment.label,
                  name: usedBySegment.label,
                  slug: usedBySegment.slug,
                }
              : { id: reference };
          });
          const message =
            flags.length > 0 && segments.length > 0
              ? 'Segment is still in use by flags and segments'
              : flags.length > 0
                ? 'Segment is still in use by flags'
                : 'Segment is still in use by segments';

          res.status(400).json({
            error: {
              code: 'SEGMENT_IN_USE',
              message,
              usedBy: { flags, segments },
            },
          });
          return;
        }

        segmentsList.splice(segmentIndex, 1);
        res.status(204).send();
      } else {
        res.status(404).json({ error: { message: 'Segment not found' } });
      }
    }
  );

  // List SDK keys
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/sdk-keys',
    (_req, res) => {
      res.json({ data: sdkKeysList });
    }
  );

  // Create SDK key
  client.scenario.put(
    '/v1/projects/:projectId/feature-flags/sdk-keys',
    (req, res) => {
      if (req.body.sdkKeyType !== 'server') {
        res.status(400).json({
          error: {
            code: 'bad_request',
            message:
              'Invalid request: `sdkKeyType` should be equal to one of the allowed values "server".',
          },
        });
        return;
      }
      const newKey: CreatedSdkKey = {
        hashKey: `sdk_key_${Date.now()}`,
        projectId: req.params.projectId,
        type: req.body.sdkKeyType,
        environment: req.body.environment,
        createdBy: 'user_123',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        label: req.body.label,
        keyValue: `vercel_flags_${Date.now()}_secret`,
        connectionString: `https://flags.vercel.com/v1/flags/${req.params.projectId}`,
      };
      // Only the non-secret subset is persisted in the in-memory list, so
      // subsequent LIST calls never replay the cleartext fields the API
      // returned on creation.
      const listRow: SdkKey = {
        hashKey: newKey.hashKey,
        projectId: newKey.projectId,
        type: newKey.type,
        environment: newKey.environment,
        createdBy: newKey.createdBy,
        createdAt: newKey.createdAt,
        updatedAt: newKey.updatedAt,
        label: newKey.label,
        partialKeyValue: newKey.partialKeyValue,
      };
      sdkKeysList.push(listRow);
      res.json(newKey);
    }
  );

  // Delete SDK key
  client.scenario.delete(
    '/v1/projects/:projectId/feature-flags/sdk-keys/:hashKey',
    (req, res) => {
      const { hashKey } = req.params;
      const keyIndex = sdkKeysList.findIndex(k => k.hashKey === hashKey);
      if (keyIndex !== -1) {
        sdkKeysList.splice(keyIndex, 1);
        res.status(204).send();
      } else {
        res.status(404).json({ error: { message: 'SDK key not found' } });
      }
    }
  );

  return { flags: flagsList, sdkKeys: sdkKeysList, segments: segmentsList };
}

export const defaultFlagsConnections: FlagsProjectConnection[] = [
  {
    sourceProjectId: 'vercel-flags-test',
    consumerProjectId: 'storefront',
    createdBy: 'user_123',
    createdAt: Date.now() - 86400000,
  },
];

export function useFlagsConnections(
  connectionsList: FlagsProjectConnection[] = [...defaultFlagsConnections]
) {
  client.scenario.get(
    '/v1/projects/:projectId/feature-flags/connections',
    (req, res) => {
      const { projectId } = req.params;
      const data =
        req.query.role === 'consumer'
          ? connectionsList.filter(c => c.consumerProjectId === projectId)
          : connectionsList.filter(c => c.sourceProjectId === projectId);
      res.json({ data });
    }
  );

  client.scenario.put(
    '/v1/projects/:projectId/feature-flags/connections',
    (req, res) => {
      const { projectId } = req.params;
      const { consumerProjectId } = req.body;
      if (
        connectionsList.some(
          c =>
            c.sourceProjectId === projectId &&
            c.consumerProjectId === consumerProjectId
        )
      ) {
        res.status(409).json({
          error: {
            code: 'flags_project_connection_exists',
            message:
              'A flags project connection between these projects already exists.',
          },
        });
        return;
      }
      const connection: FlagsProjectConnection = {
        sourceProjectId: projectId,
        consumerProjectId,
        createdBy: 'user_123',
        createdAt: Date.now(),
      };
      connectionsList.push(connection);
      res.json(connection);
    }
  );

  client.scenario.delete(
    '/v1/projects/:projectId/feature-flags/connections/:consumerProjectId',
    (req, res) => {
      const { projectId, consumerProjectId } = req.params;
      const index = connectionsList.findIndex(
        c =>
          c.sourceProjectId === projectId &&
          c.consumerProjectId === consumerProjectId
      );
      if (index === -1) {
        res.status(404).json({
          error: {
            code: 'flags_project_connection_not_found',
            message: 'The requested flags project connection was not found.',
          },
        });
        return;
      }
      connectionsList.splice(index, 1);
      res.status(204).send();
    }
  );

  return connectionsList;
}

function toArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  if (typeof value === 'string') {
    return [value];
  }
  return [];
}

function applySegmentOperationsForMock(
  data: Segment['data'],
  operations: SegmentMembershipOperation[]
): Segment['data'] {
  const next: Segment['data'] = {
    rules: structuredClone(data.rules ?? []),
    include: structuredClone(data.include ?? {}),
    exclude: structuredClone(data.exclude ?? {}),
  };

  for (const operation of operations) {
    const map = next[operation.field] ?? {};
    const entityValues = map[operation.entity] ?? {};
    const values = entityValues[operation.attribute] ?? [];
    if (operation.action === 'add') {
      entityValues[operation.attribute] = values.concat(operation.value);
    } else {
      entityValues[operation.attribute] = values.filter(
        value => value.value !== operation.value.value
      );
    }
    map[operation.entity] = entityValues;
    next[operation.field] = map;
  }

  return next;
}
