import { FileBlob, type Files } from '@vercel/build-utils';
import { posix } from 'node:path';
import { readTemplate, resolveShimFormat } from '../shims.js';

const DISPATCHER_FILE = '__vc_schedule_dispatch.cjs';
const DISPATCHER = readTemplate('vc_schedule_dispatch.cjs');
const ENTRY_NAME = '__vc_schedule_entry';

/** The deepest directory that contains every one of `files`. */
function getCommonDirectory(files: string[]): string {
  const [first, ...rest] = files.map(file => posix.dirname(file).split('/'));
  let common = first;
  for (const parts of rest) {
    let i = 0;
    while (i < common.length && common[i] === parts[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/') || '.';
}

const SCHEDULE_HANDLER_DECLARATIONS = [
  'type ScheduleMetadata = {',
  '  scheduleId: string;',
  '  executionId: string;',
  '  name: string;',
  '  namespace: string;',
  '  scheduledAt: Date;',
  '  source: string;',
  '  expression: string;',
  '};',
  'type ScheduleHandler = (metadata: ScheduleMetadata) => unknown;',
].join('\n');

/**
 * The type of the entrypoint's default export: the dispatcher calls it with
 * one argument, the metadata it reads from a firing's headers. The shape
 * matches `ScheduleMetadata` in `@vercel/schedules`, which a schedule need
 * not install.
 */
export const SCHEDULE_HANDLER_TYPE = {
  declarations: SCHEDULE_HANDLER_DECLARATIONS,
  type: 'ScheduleHandler',
};

/**
 * Wrap a function's bundled schedule entrypoints with the dispatcher in
 * templates/vc_schedule_dispatch.cjs, which reads each firing's metadata from
 * its CloudEvent headers and calls the default export of the entrypoint of
 * the schedule the firing names.
 */
export async function applyScheduleDispatch(args: {
  files: Files;
  /** The bundled entrypoint of each schedule, by its deployed name. */
  handlers: Record<string, string>;
  workPath: string;
}): Promise<{ files: Files; handler: string }> {
  const handlers = Object.values(args.handlers);
  // The entrypoints share an extension, so they share a module format.
  const { format, extension } = await resolveShimFormat({
    handler: handlers[0],
    workPath: args.workPath,
  });
  // Lambda `files` keys are POSIX paths on every build host.
  const dir = getCommonDirectory(handlers);
  const inDir = (name: string) => (dir === '.' ? name : posix.join(dir, name));
  const specifier = (file: string) =>
    JSON.stringify(`./${posix.relative(dir, file)}`);
  const load = format === 'esm' ? 'import' : 'require';
  // Each entrypoint loads at its schedule's first firing, so an entrypoint
  // that throws while it loads fails only its own firings.
  const loaders = Object.entries(args.handlers)
    .map(
      ([name, handler]) =>
        `  ${JSON.stringify(name)}: () => ${load}(${specifier(handler)}),`
    )
    .join('\n');
  const dispatcher = JSON.stringify(`./${DISPATCHER_FILE}`);
  const source =
    format === 'esm'
      ? `import createScheduleDispatch from ${dispatcher};
export default createScheduleDispatch({
${loaders}
});
`
      : `const createScheduleDispatch = require(${dispatcher});
module.exports = createScheduleDispatch({
${loaders}
});
`;
  const entry = inDir(`${ENTRY_NAME}${extension}`);
  return {
    handler: entry,
    files: {
      ...args.files,
      [inDir(DISPATCHER_FILE)]: new FileBlob({
        data: DISPATCHER,
        mode: 0o644,
      }),
      [entry]: new FileBlob({ data: source, mode: 0o644 }),
    },
  };
}
