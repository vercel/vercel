import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BuildParams,
  ContainerEngine,
  PublishImageParams,
} from './engines/types';

export interface SchedulesCommand {
  command: [string, ...string[]];
}

/**
 * The dispatcher reads the command from the function's environment rather
 * than the image, so schedules can share an image.
 */
export const SCHEDULES_COMMAND_ENV = 'VERCEL_SCHEDULE_RUN_COMMAND';

const DISPATCHER = 'schedules-command-dispatcher';

async function deriveSchedulesCommandImage(
  engine: ContainerEngine,
  params: PublishImageParams,
  baseImage: string,
  baseImageIsLocal: boolean,
  dispatcher: string
): Promise<void> {
  const contextDir = await mkdtemp(join(tmpdir(), 'vercel-schedules-image-'));
  try {
    await copyFile(dispatcher, join(contextDir, DISPATCHER));
    const dockerfilePath = join(contextDir, 'Dockerfile');
    await writeFile(
      dockerfilePath,
      [
        `FROM ${baseImage}`,
        `COPY --chmod=0555 ${DISPATCHER} /__vercel_runtime/${DISPATCHER}`,
        `ENTRYPOINT ["/__vercel_runtime/${DISPATCHER}"]`,
      ].join('\n')
    );
    // Reuses the schedule image's target tag, so this is the image that ships.
    await engine.build({
      ...params,
      contextDir,
      dockerfilePath,
      buildArgs: undefined,
      buildTarget: undefined,
      baseImageIsLocal,
    });
  } finally {
    await rm(contextDir, { recursive: true, force: true });
  }
}

/** Build the schedule's Dockerfile, then derive an image that runs the dispatcher. */
export async function buildSchedulesCommandImage(
  engine: ContainerEngine,
  params: BuildParams,
  dispatcher = join(__dirname, DISPATCHER)
): Promise<void> {
  const baseImage = await engine.build(params);
  // Docker keeps ONBUILD triggers, so deriving the image would run them against
  // the dispatcher's build context, and `vc deploy --prebuilt` would ship that
  // image. Buildah writes OCI images, which drop the triggers with a warning.
  if ((await engine.onBuildTriggers?.(baseImage))?.length) {
    throw new Error(
      `"${params.dockerfilePath}" declares ONBUILD instructions, which only run when another image is built from it. Remove them from the schedule's Dockerfile.`
    );
  }
  await deriveSchedulesCommandImage(
    engine,
    params,
    baseImage,
    true,
    dispatcher
  );
}

/** Pull a prebuilt base image, check ONBUILD triggers, then derive an image that runs the dispatcher. */
export async function buildPrebuiltSchedulesCommandImage(
  engine: ContainerEngine,
  params: PublishImageParams,
  baseImage: string,
  dispatcher = join(__dirname, DISPATCHER)
): Promise<void> {
  // Pull first so a moved tag is refreshed and ONBUILD triggers are checked on
  // the same immutable image that `FROM` derives from.
  const pulledImage = (await engine.pull?.(baseImage)) ?? baseImage;
  if ((await engine.onBuildTriggers?.(pulledImage))?.length) {
    throw new Error(
      `"${baseImage}" declares ONBUILD instructions, which only run when another image is built from it. Remove them from the schedule's base image.`
    );
  }
  await deriveSchedulesCommandImage(
    engine,
    params,
    pulledImage,
    Boolean(engine.pull),
    dispatcher
  );
}
