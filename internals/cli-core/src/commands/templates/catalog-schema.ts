import { z } from 'zod';

const text = z.string().max(100_000);
const path = z
  .string()
  .refine(
    value =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !value.split('/').includes('..'),
    'Expected a relative directory'
  );

export const templateManifestSchema = z
  .object({
    version: z.literal(1),
    source: z.object({ url: z.url(), ref: z.string().optional() }).nullable(),
    projects: z.array(
      z.object({
        name: z.string().min(1),
        rootDirectory: path,
        buildCommand: z.string().optional(),
        installCommand: z.string().optional(),
      })
    ),
    requiredEnv: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)),
    blobs: z
      .array(
        z.object({
          key: z.string(),
          access: z.enum(['public', 'private']),
          envVarPrefix: z.string().optional(),
          optional: z.boolean(),
        })
      )
      .optional(),
    connectors: z
      .array(
        z.object({
          key: z.string(),
          type: z.string().regex(/^[a-zA-Z0-9_-]+$/),
          service: z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .optional(),
          method: z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .optional(),
          env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
          triggers: z.boolean().optional(),
          triggerPath: z
            .string()
            .regex(/^\/(?!\/)[A-Za-z0-9/_-]*$/)
            .optional(),
        })
      )
      .optional(),
    resources: z.array(
      z.object({
        key: z.string(),
        integration: z.string().optional(),
        product: z.string().optional(),
        protocol: z.string().optional(),
        group: z.string().optional(),
        envVarPrefix: z.string().optional(),
        optional: z.boolean(),
        allowExisting: z.boolean(),
        protocolSettings: z
          .object({
            experimentation: z
              .object({ edgeConfigSyncingEnabled: z.boolean().optional() })
              .optional(),
          })
          .optional(),
      })
    ),
    microfrontends: z.boolean(),
  })
  .superRefine((manifest, context) => {
    const projects = new Set<string>();
    for (const [index, project] of manifest.projects.entries()) {
      if (projects.has(project.name))
        context.addIssue({
          code: 'custom',
          message: 'Project names must be unique',
          path: ['projects', index, 'name'],
        });
      projects.add(project.name);
    }
    // Marketplace resources and Blob stores share the resource journal namespace.
    const resourceKeys = new Set<string>();
    for (const category of ['resources', 'blobs'] as const) {
      for (const [index, resource] of (manifest[category] ?? []).entries()) {
        if (resourceKeys.has(resource.key))
          context.addIssue({
            code: 'custom',
            message: 'Resource and Blob keys must be unique',
            path: [category, index, 'key'],
          });
        resourceKeys.add(resource.key);
      }
    }
    const connectorKeys = new Set<string>();
    for (const [index, connector] of (manifest.connectors ?? []).entries()) {
      if (connectorKeys.has(connector.key))
        context.addIssue({
          code: 'custom',
          message: 'Connector keys must be unique',
          path: ['connectors', index, 'key'],
        });
      connectorKeys.add(connector.key);
    }
  });

export const templateCatalogSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  description: text,
  framework: z.array(z.string()),
  type: z.array(z.string()),
  thumbnailUrl: z.string(),
  demoUrl: z.string().optional(),
  overview: text.optional(),
  kind: z.string().min(1).max(100),
  deployment: z.object({ eligible: z.boolean(), reasons: z.array(z.string()) }),
  manifest: templateManifestSchema,
});

export type TemplateCatalogEntry = z.infer<typeof templateCatalogSchema>;
export type TemplateManifest = z.infer<typeof templateManifestSchema>;
