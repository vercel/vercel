import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { withDirectoryLock } from '../../util/file-lock';
import { TemplateError } from './errors';
import { templateCatalogSchema } from './catalog-schema';

const journalSchema = z.object({
  version: z.literal(1),
  id: z.uuid(),
  teamId: z.string(),
  repo: z.string(),
  public: z.boolean(),
  production: z.boolean(),
  template: templateCatalogSchema,
  sourceUrl: z.string(),
  sourceSha: z.string(),
  configHash: z.string(),
  configHashVersion: z.union([z.literal(2), z.literal(3)]).optional(),
  projectNames: z.record(z.string(), z.string()).optional(),
  resourceSelections: z
    .record(
      z.string(),
      z.object({
        integration: z.string(),
        product: z.string(),
        installationId: z.string(),
        plan: z.string().optional(),
        projects: z.array(z.string()),
        enabled: z.boolean(),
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
          .optional(),
      })
    )
    .optional(),
  connectorSelections: z
    .record(z.string(), z.object({ id: z.string(), uid: z.string() }))
    .optional(),
  // Recorded before a connector creation starts, so a resume can look for a
  // connector that Connect created after the CLI stopped waiting. The
  // verifier reads that setup's result; it never leaves this 0600 file.
  connectorSetups: z
    .record(
      z.string(),
      z.object({
        verifier: z.string().optional(),
        startedAt: z.number(),
        name: z.string().optional(),
        // Read from the setup's own result on a resume, kept in case that
        // result expires before the connector is recorded.
        clientId: z.string().optional(),
      })
    )
    .optional(),
  receipts: z.record(z.string(), z.record(z.string(), z.unknown())),
  pending: z.string().optional(),
});
export type Journal = z.infer<typeof journalSchema>;

function wasRejected(error: unknown): boolean {
  if (
    error instanceof TemplateError &&
    error.reason === 'integration_setup_required'
  )
    return true;
  const status = (error as { status?: unknown } | null)?.status;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    ![408, 409, 429].includes(status)
  );
}

export class RunJournal {
  reconciliation?: {
    operation: string;
    receipt?: { id?: string; sha?: string };
    nothingCreated?: true;
    startedAt?: number;
  };
  constructor(
    private directory: string,
    public state: Journal
  ) {}
  static async create(
    directory: string,
    state: Omit<Journal, 'version' | 'id' | 'receipts'>
  ) {
    const journal = new RunJournal(directory, {
      ...state,
      version: 1,
      id: randomUUID(),
      receipts: {},
    });
    await journal.save();
    return journal;
  }
  static async load(directory: string, id: string) {
    if (!z.uuid().safeParse(id).success)
      throw new TemplateError(
        'invalid_arguments',
        'Provide a run ID from an earlier templates deploy with --resume.'
      );
    let contents: string;
    try {
      contents = await readFile(join(directory, `${id}.json`), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new TemplateError(
          'invalid_run',
          'No recorded deployment run has this ID. Check the run ID and use the machine and CLI configuration directory where the run started.',
          true,
          { runId: id }
        );
      throw error;
    }
    try {
      return new RunJournal(
        directory,
        journalSchema.parse(JSON.parse(contents))
      );
    } catch {
      throw new TemplateError(
        'invalid_run',
        'The recorded deployment run is invalid. Restore its journal before resuming; do not repeat uncertain resource creation.',
        true,
        { runId: id }
      );
    }
  }

  async save() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const target = join(this.directory, `${this.state.id}.json`);
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 });
    await rename(temporary, target);
  }
  async withLock<T>(action: () => Promise<T>): Promise<T> {
    const file = join(this.directory, `${this.state.id}.lock`);
    const locked = () =>
      new TemplateError(
        'run_locked',
        'Another process owns this run, or its lock owner cannot be verified. Check that process before removing the lock.',
        true,
        { runId: this.state.id, lockFile: file }
      );
    // PID files existed in earlier template builds. Windows rename can
    // replace them, so reject them before using the shared directory lock.
    try {
      if (!(await lstat(file)).isDirectory()) throw locked();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return withDirectoryLock(file, action, {
      waitMs: 0,
      abandonedAfterMs: 0,
      busyMessage: () => {
        throw locked();
      },
    });
  }

  async step(
    key: string,
    // Mark successful writes before follow-up reads can fail with their own 4xx.
    mutate: (markApplied: () => void) => Promise<Record<string, unknown>>,
    verify: (receipt: Record<string, unknown>) => Promise<void>,
    checkBeforeMutation?: () => Promise<void>
  ): Promise<Record<string, unknown>> {
    const receipt = this.state.receipts[key];
    if (receipt) {
      await verify(receipt);
      return receipt;
    }
    if (this.state.pending) {
      const receipt = this.reconciliation?.receipt;
      if (
        this.state.pending === key &&
        this.reconciliation?.operation === key &&
        receipt
      ) {
        await verify(receipt);
        this.state.receipts[key] = receipt;
        delete this.state.pending;
        await this.save();
        return receipt;
      }
      throw new TemplateError(
        'unknown_outcome',
        'A previous mutation has no receipt. Inspect it and supply a verified reconciliation receipt in the config before resuming.',
        true,
        { runId: this.state.id, operation: this.state.pending }
      );
    }
    // Preconditions cannot have written anything; only persist uncertainty once they pass.
    await checkBeforeMutation?.();
    this.state.pending = key;
    await this.save();
    let applied = false;
    let result: Record<string, unknown>;
    try {
      result = await mutate(() => {
        applied = true;
      });
    } catch (error) {
      if (!applied && wasRejected(error)) {
        delete this.state.pending;
        await this.save();
      }
      throw error;
    }
    this.state.receipts[key] = result;
    delete this.state.pending;
    await this.save();
    return result;
  }
}
