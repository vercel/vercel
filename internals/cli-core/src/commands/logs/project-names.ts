import type Client from '../../util/client';
import output from '../../output-manager';
import { ProjectNotFound } from '../../util/errors-ts';
import { remoteText } from '../../util/output/remote-text';
import getProjectByIdOrName from '../../util/projects/get-project-by-id-or-name';
import type { LogEvent } from './query';

/**
 * Projects looked up in one run. Records of further projects show the project
 * ID, so a query across a large team can't start hundreds of lookups.
 */
export const MAX_PROJECT_LOOKUPS = 100;
const LOOKUP_CONCURRENCY = 10;
/** Names only add information, so the lookups of a page share one deadline. */
const LOOKUPS_TIMEOUT_MS = 10_000;

export interface ProjectNames {
  /** Looks up the projects of `events` that weren't looked up before. */
  load(events: ReadonlyArray<LogEvent>): Promise<void>;
  /** The name of the event's project, or its ID when the name is unknown. */
  label(event: LogEvent): string;
  /** Resolved project names by ID, sanitized for single-line table output. */
  readonly names: ReadonlyMap<string, string>;
}

function projectIdOf(event: LogEvent): string {
  return typeof event.projectId === 'string' ? event.projectId : '';
}

/**
 * Names the projects of a team-wide query for text output. Events carry only
 * `projectId`, so each project is looked up once, not once per record. A
 * lookup that fails or doesn't run leaves the ID.
 */
export function createProjectNames(
  client: Client,
  teamId: string
): ProjectNames {
  const names = new Map<string, string>();
  const lookedUp = new Set<string>();

  return {
    names,
    async load(events) {
      const queue: string[] = [];
      for (const event of events) {
        const id = projectIdOf(event);
        if (!id || lookedUp.has(id)) continue;
        if (lookedUp.size >= MAX_PROJECT_LOOKUPS) break;
        lookedUp.add(id);
        queue.push(id);
      }
      if (queue.length === 0) return;
      const signal = AbortSignal.timeout(LOOKUPS_TIMEOUT_MS);

      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          try {
            const project = await getProjectByIdOrName(
              client,
              id,
              teamId,
              false,
              { signal, retry: { retries: 0 }, bailOn429: true }
            );
            if (!(project instanceof ProjectNotFound)) {
              const name = remoteText(project.name);
              if (name) {
                names.set(id, name);
              }
            }
          } catch (err) {
            output.debug(`Could not fetch project ${id}: ${err}`);
          }
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(LOOKUP_CONCURRENCY, queue.length) },
          worker
        )
      );
    },
    label(event) {
      const id = projectIdOf(event);
      if (!id) return '';
      return names.get(id) ?? remoteText(id);
    },
  };
}
