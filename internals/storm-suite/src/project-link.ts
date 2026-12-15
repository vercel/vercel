import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// `.vercel/project.json`, the file that marks a directory as linked.

export interface ProjectLinkFile {
  projectId: string;
  orgId: string;
  projectName?: string;
}

// Loose, so a link with fields this type doesn't name reads back whole.
const ProjectLinkFileSchema = z.looseObject({
  projectId: z.string(),
  orgId: z.string(),
  projectName: z.string().optional(),
});

/** Parse `.vercel/project.json`, or `undefined` when there is none. */
export function readLink(dir: string): ProjectLinkFile | undefined {
  const file = join(dir, '.vercel', 'project.json');
  if (!existsSync(file)) return undefined;
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const parsed = ProjectLinkFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `${file} is not a project link: ${z.prettifyError(parsed.error)}`
    );
  }
  const { projectName, ...link } = parsed.data;
  return projectName === undefined ? link : { ...link, projectName };
}

/** Write `.vercel/project.json` directly, as a previous link would have. */
export function writeLink(dir: string, link: ProjectLinkFile): void {
  mkdirSync(join(dir, '.vercel'), { recursive: true });
  writeFileSync(join(dir, '.vercel', 'project.json'), JSON.stringify(link));
}

/**
 * `.vercel/project.json` as a JSON object, whatever it holds, such as the
 * `settings` `vercel pull` adds. Throws when it isn't an object.
 */
export function readProjectJson(dir: string): Record<string, unknown> {
  const file = join(dir, '.vercel', 'project.json');
  const parsed = z
    .record(z.string(), z.unknown())
    .safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) {
    throw new Error(
      `${file} is not a JSON object: ${z.prettifyError(parsed.error)}`
    );
  }
  return parsed.data;
}
