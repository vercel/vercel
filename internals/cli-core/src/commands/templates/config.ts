import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { TemplateError } from './errors';
import { isValidProjectName } from './names';

const envReference = z.union([
  z.object({ env: z.string().min(1) }).strict(),
  z.object({ file: z.string().min(1) }).strict(),
  z.object({ resource: z.string().min(1) }).strict(),
]);
export const deploymentConfigSchema = z
  .object({
    reconcile: z
      .object({
        operation: z.string(),
        receipt: z
          .object({
            id: z.string().optional(),
            sha: z
              .string()
              .regex(/^[a-f0-9]{40}$/)
              .optional(),
          })
          .strict()
          .optional(),
        // The user checked that the pending operation created nothing, so it
        // can be retried. Only connector creation accepts this.
        nothingCreated: z.literal(true).optional(),
        // The setup attempt the user checked, from the error's data.startedAt.
        startedAt: z.number().optional(),
      })
      .strict()
      .refine(
        reconcile =>
          Boolean(reconcile.receipt) !== Boolean(reconcile.nothingCreated),
        'Provide either a receipt or nothingCreated.'
      )
      .refine(
        reconcile =>
          !reconcile.nothingCreated ||
          reconcile.operation.startsWith('connect-create:'),
        'nothingCreated only applies to connector creation.'
      )
      .optional(),
    projects: z
      .record(
        z.string(),
        z.object({ name: z.string().refine(isValidProjectName) }).strict()
      )
      .default({}),
    env: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), envReference)
      .default({}),
    connectors: z
      .record(
        z.string(),
        z
          .object({
            id: z.string().min(1).optional(),
            name: z.string().min(1).optional(),
            method: z.string().min(1).optional(),
            target: z.string().min(1).optional(),
            params: z.record(z.string(), z.string()).optional(),
            credentials: z
              .union([
                z.object({ env: z.string().min(1) }).strict(),
                z.object({ file: z.string().min(1) }).strict(),
              ])
              .optional(),
          })
          .strict()
      )
      .default({}),
    blobs: z
      .record(
        z.string(),
        z
          .object({
            existingId: z.string().min(1).optional(),
            name: z.string().min(5).max(70).optional(),
            region: z
              .enum([
                'arn1',
                'bom1',
                'cdg1',
                'cle1',
                'cpt1',
                'dub1',
                'dxb1',
                'fra1',
                'gru1',
                'hkg1',
                'hnd1',
                'iad1',
                'icn1',
                'kix1',
                'lhr1',
                'pdx1',
                'sfo1',
                'sin1',
                'syd1',
                'yul1',
              ])
              .optional(),
            enabled: z.boolean().optional(),
            projects: z.array(z.string()).optional(),
          })
          .strict()
      )
      .default({}),
    resources: z
      .record(
        z.string(),
        z
          .object({
            integration: z.string().optional(),
            product: z.string().optional(),
            existingId: z.string().optional(),
            installationId: z.string().optional(),
            plan: z.string().optional(),
            enabled: z.boolean().optional(),
            metadata: z
              .record(
                z.string(),
                z.union([
                  z.string(),
                  z.number(),
                  z.boolean(),
                  z.array(z.string()),
                  z.array(z.number()),
                ])
              )
              .default({}),
            projects: z.array(z.string()).optional(),
          })
          .strict()
      )
      .default({}),
  })
  .strict();
export type DeploymentConfig = z.infer<typeof deploymentConfigSchema>;

export async function readConfig(
  cwd: string,
  file?: string,
  options: {
    skipEnvironment?: boolean;
    skipConnectorCredentials?: Set<string>;
    /** The run's pending operation, if any. */
    pendingOperation?: string;
  } = {}
) {
  const configPath = file ? resolve(cwd, file) : undefined;
  let config: DeploymentConfig;
  try {
    config = deploymentConfigSchema.parse(
      configPath ? JSON.parse(await readFile(configPath, 'utf8')) : {}
    );
  } catch (error) {
    // Reconcile entries are written by hand during recovery; say what's wrong.
    const reconcileIssue =
      error instanceof z.ZodError
        ? error.issues.find(
            issue => issue.path[0] === 'reconcile' && issue.code === 'custom'
          )
        : undefined;
    throw new TemplateError(
      'invalid_config',
      reconcileIssue
        ? `Fix the reconcile entry in the deployment config: ${reconcileIssue.message}`
        : 'Provide a valid deployment JSON config.'
    );
  }
  const env: Record<string, string> = {};
  for (const [key, reference] of Object.entries(config.env)) {
    if (options.skipEnvironment || 'resource' in reference) continue;
    const value =
      'env' in reference
        ? process.env[reference.env]
        : await readFile(
            resolve(configPath ? dirname(configPath) : cwd, reference.file),
            'utf8'
          ).then(
            // Like shell `$(cat file)`: drop the trailing newline editors and
            // `echo` add, but keep any other whitespace in the value.
            contents => contents.replace(/(\r?\n)+$/, ''),
            error => {
              throw new TemplateError(
                'invalid_config',
                error.code === 'ENOENT'
                  ? 'An environment value file was not found. Check the file reference in the deployment config.'
                  : 'An environment value file could not be read. Check the file reference and permissions.',
                false,
                { keys: [key] }
              );
            }
          );
    if (value === undefined || value === '')
      throw new TemplateError(
        'missing_environment',
        'An environment value is missing.',
        true,
        { keys: [key] }
      );
    env[key] = value;
  }
  const connectorCredentials: Record<string, Record<string, unknown>> = {};
  for (const [key, connector] of Object.entries(config.connectors)) {
    // A creation retried after `nothingCreated` needs its credentials again.
    const retried =
      config.reconcile?.nothingCreated &&
      config.reconcile.operation === `connect-create:${key}` &&
      options.pendingOperation === config.reconcile.operation;
    if (
      !connector.credentials ||
      (options.skipConnectorCredentials?.has(key) && !retried)
    )
      continue;
    try {
      const reference = connector.credentials;
      const raw =
        'env' in reference
          ? process.env[reference.env]
          : await readFile(
              resolve(configPath ? dirname(configPath) : cwd, reference.file),
              'utf8'
            );
      connectorCredentials[key] = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(raw ?? ''));
    } catch {
      throw new TemplateError(
        'invalid_config',
        'Connector credentials must reference a JSON object in a file or process environment variable.',
        false,
        { key }
      );
    }
  }
  return { config, env, connectorCredentials };
}
