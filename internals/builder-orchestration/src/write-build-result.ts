import fs, { existsSync } from 'fs-extra';
import mimeTypes from 'mime-types';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  posix,
  sep,
} from 'path';
import {
  type Builder,
  type BuildResultVX,
  type BuildResultV2,
  type BuildResultV3,
  type File,
  type Files,
  FileFsRef,
  type BuilderVX,
  type BuilderV2,
  type BuilderV3,
  type Lambda,
  type PackageJson,
  type Prerender,
  download,
  downloadFile,
  type EdgeFunction,
  type ContainerImage,
  type ContainerImageOciLayout,
  type BuildResultBuildOutput,
  type Span,
  getLambdaOptionsFromFunction,
  normalizePath,
  type TriggerEvent,
  isBackendBuilder,
  isExperimentalBackendsEnabled,
  type ExperimentalService,
  type Service,
  isExperimentalService,
  isExperimentalServiceV2,
  isSymbolicLink,
  getInternalServiceFunctionPath,
} from '@vercel/build-utils';
import pipe from 'promisepipe';
import { merge } from './merge';
import { CONTAINER_IGNORE_FILES } from './static-builder';
import { unzip } from './unzip';
import {
  fileNameSymbol,
  type VercelConfig,
  getVercelIgnore,
} from '@vercel/client';

const { normalize } = posix;
export const OUTPUT_DIR = join('.vercel', 'output');

export interface WriteBuildResultOutput {
  debug(message: string): void;
  error(message: string): void;
}

export function createWriteBuildResult(output: WriteBuildResultOutput) {
  return {
    writeBuildResult: (args: WriteBuildResultArgs) =>
      writeBuildResult(args, output),
    relocateRootBuildOutputToService,
    filesWithoutFsRefs,
  };
}
const BUILD_OUTPUT_API_ENTRIES = [
  'config.json',
  'functions',
  'routes',
  'static',
];

/**
 * An entry in the "functions" object in `vercel.json`.
 */
interface FunctionConfiguration {
  architecture?: string;
  memory?: number;
  maxDuration?: number | 'max';
  affinity?: Lambda['affinity'];
  maxConcurrency?: number;
  regions?: Lambda['regions'];
  functionFailoverRegions?: Lambda['functionFailoverRegions'];
  experimentalTriggers?: TriggerEvent[];
  supportsCancellation?: boolean;
  perimeter?: string;
}

export interface WriteBuildResultArgs {
  repoRootPath: string;
  outputDir: string;
  buildResult: BuildResultVX | BuildResultV2 | BuildResultV3;
  build: Builder;
  builder: BuilderVX | BuilderV2 | BuilderV3;
  builderPkg: PackageJson;
  vercelConfig: VercelConfig | null;
  standalone: boolean;
  workPath: string;
  service?: Service;
  nestServiceOutput?: boolean;
  stripServiceRoutePrefix?: boolean;
  span?: Span;
}

async function writeBuildResult(
  args: WriteBuildResultArgs,
  outputManager: WriteBuildResultOutput
) {
  const {
    repoRootPath,
    outputDir,
    buildResult,
    build,
    builder,
    builderPkg,
    vercelConfig,
    standalone,
    workPath,
    service,
    nestServiceOutput = false,
    stripServiceRoutePrefix = false,
    span,
  } = args;
  const writeOutputDir =
    service && nestServiceOutput
      ? getServiceOutputDir(outputDir, service)
      : outputDir;
  let version: number;
  let actualResult: BuildResultV2 | BuildResultV3;
  if (builder.version === -1) {
    const vx = buildResult as BuildResultVX;
    version = vx.resultVersion;
    actualResult = vx.result;
  } else {
    version = builder.version;
    actualResult = buildResult as BuildResultV2 | BuildResultV3;
  }

  if (typeof version !== 'number' || version === 2) {
    return writeBuildResultV2({
      repoRootPath,
      outputDir: writeOutputDir,
      buildResult: actualResult as BuildResultV2,
      build,
      vercelConfig,
      standalone,
      workPath,
      service,
      rootOutputDir: outputDir,
      stripServiceRoutePrefix,
      outputManager,
      span,
    });
  } else if (version === 3) {
    return writeBuildResultV3({
      repoRootPath,
      outputDir: writeOutputDir,
      buildResult: actualResult as BuildResultV3,
      build,
      vercelConfig,
      standalone,
      workPath,
      service,
      rootOutputDir: outputDir,
      stripServiceRoutePrefix,
      outputManager,
    });
  }
  throw new Error(
    `Unsupported Builder version \`${version}\` from "${builderPkg.name}"`
  );
}

export function isEdgeFunction(v: any): v is EdgeFunction {
  return v?.type === 'EdgeFunction';
}

function isContainerImage(value: unknown): value is ContainerImage {
  // Container image outputs use `runtime: 'container'`. Detect by runtime so
  // they are handled before the generic Lambda path.
  return (
    typeof value === 'object' &&
    value !== null &&
    'runtime' in value &&
    value.runtime === 'container'
  );
}

export function isLambda(v: any): v is Lambda {
  return v?.type === 'Lambda';
}

function isPrerender(v: any): v is Prerender {
  return v?.type === 'Prerender';
}

function isFile(v: any): v is File {
  const type = v?.type;
  return type === 'FileRef' || type === 'FileFsRef' || type === 'FileBlob';
}

export interface PathOverride {
  contentType?: string;
  path?: string;
}

function injectServiceEnvVars(
  fn: { environment?: Record<string, string | undefined>; config?: any },
  service?: ExperimentalService,
  stripServiceRoutePrefix: boolean = false
): void {
  const target = fn.config ?? fn;
  target.environment ??= {};
  if (service?.name) {
    // Exposes the owning service so the API can resolve per-service envVars
    // at deploy time.
    target.environment.VERCEL_SERVICE_NAME = service.name;
  }
  if (service?.type) {
    target.environment.VERCEL_SERVICE_TYPE = service.type;
  }
  if (service?.trigger) {
    target.environment.VERCEL_SERVICE_TRIGGER = service.trigger;
  }
  if (service?.routePrefix && service.routePrefix !== '/') {
    target.environment.VERCEL_SERVICE_ROUTE_PREFIX = service.routePrefix;
  }
  if (stripServiceRoutePrefix) {
    target.environment.VERCEL_SERVICE_ROUTE_PREFIX_STRIP = '1';
  }
}

/**
 * Remove duplicate slashes as well as leading/trailing slashes.
 */
function stripDuplicateSlashes(path: string): string {
  return normalize(path).replace(/(^\/|\/$)/g, '');
}

/**
 * Output path of a v3 build result's scalar output.
 *
 * V2 services are already isolated under `services/<name>`, so scalar runtime
 * outputs can use the natural `index` path. V1 services still share one output
 * directory and require their internal namespace. Everything else uses the
 * source path, minus its extension under zero-config.
 */
export function getV3OutputPath(
  build: Pick<Builder, 'src' | 'config'>,
  service?: Service
): string {
  let src = build.src;
  if (service && isExperimentalServiceV2(service)) {
    // A service's own function is "index". Its proxy is named by its
    // entrypoint in the service root, like a project proxy.
    if (build.config?.middleware !== true) {
      return 'index';
    }
    if (typeof src === 'string') {
      src = posix.relative(service.root, src);
    }
  } else if (service && typeof service.runtime === 'string') {
    return stripDuplicateSlashes(getInternalServiceFunctionPath(service.name));
  }
  if (typeof src !== 'string') {
    throw new Error(`Expected "build.src" to be a string`);
  }
  const ext = extname(src);
  return stripDuplicateSlashes(
    build.config?.zeroConfig ? src.substring(0, src.length - ext.length) : src
  );
}

async function resolveFunctionConfiguration(
  src: string,
  vercelConfig: VercelConfig | null,
  service?: Service
): Promise<FunctionConfiguration> {
  if (service && isExperimentalServiceV2(service) && service.functions) {
    // `functions` keys are service-root-relative but `build.src` is
    // project-relative; strip the root so patterns match.
    let sourceFile = src;
    const serviceRoot = stripDuplicateSlashes(service.root);
    if (serviceRoot && serviceRoot !== '.') {
      const prefix = `${serviceRoot}/`;
      if (sourceFile.startsWith(prefix)) {
        sourceFile = sourceFile.slice(prefix.length);
      }
    }
    return getLambdaOptionsFromFunction({
      sourceFile,
      config: {
        ...vercelConfig,
        functions: service.functions,
        serviceName: service.name,
      },
    });
  }
  if (vercelConfig) {
    return getLambdaOptionsFromFunction({
      sourceFile: src,
      config: vercelConfig,
    });
  }
  return {};
}

function getServiceOutputDir(outputDir: string, service: Service): string {
  return join(outputDir, 'services', service.name);
}

export async function relocateRootBuildOutputToService(args: {
  outputDir: string;
  service: Service;
  workPath: string;
}) {
  const { outputDir, service, workPath } = args;
  await relocateBuildOutputApiEntries(
    outputDir,
    getServiceOutputDir(outputDir, service),
    workPath
  );
}

/**
 * Writes the output from the `build()` return value of a v2 Builder to
 * the filesystem.
 */
async function writeBuildResultV2(args: {
  repoRootPath: string;
  outputDir: string;
  buildResult: BuildResultV2;
  build: Builder;
  vercelConfig: VercelConfig | null;
  standalone: boolean;
  workPath: string;
  service?: Service;
  rootOutputDir: string;
  stripServiceRoutePrefix: boolean;
  outputManager: WriteBuildResultOutput;
  span?: Span;
}) {
  const {
    repoRootPath,
    outputDir,
    buildResult,
    build,
    vercelConfig,
    standalone,
    workPath,
    service,
    rootOutputDir,
    stripServiceRoutePrefix,
    outputManager,
    span,
  } = args;
  if ('buildOutputPath' in buildResult) {
    await mergeBuilderOutput(
      outputDir,
      buildResult,
      workPath,
      rootOutputDir,
      outputManager,
      span
    );
    return;
  }

  // Some very old `@now` scoped Builders return `output` at the top-level.
  // These Builders are no longer supported.
  if (!buildResult.output) {
    const configFile = vercelConfig?.[fileNameSymbol];
    const updateMessage = build.use.startsWith('@now/')
      ? ` Please update from "@now" to "@vercel" in your \`${configFile}\` file.`
      : '';
    throw new Error(
      `The build result from "${build.use}" is missing the "output" property.${updateMessage}`
    );
  }

  const existingFunctions: ExistingFunctions = new Map();
  const overrides: Record<string, PathOverride> = {};
  const functionConfiguration = build.src
    ? await resolveFunctionConfiguration(build.src, vercelConfig, service)
    : {};

  for (const [path, output] of Object.entries(buildResult.output)) {
    const normalizedPath = stripDuplicateSlashes(path);
    if (isContainerImage(output)) {
      injectServiceEnvVars(
        output,
        service && isExperimentalService(service) ? service : undefined,
        stripServiceRoutePrefix
      );
      await writeContainerImage(
        outputDir,
        output,
        normalizedPath,
        functionConfiguration,
        existingFunctions
      );
    } else if (isLambda(output)) {
      injectServiceEnvVars(
        output,
        service && isExperimentalService(service) ? service : undefined,
        stripServiceRoutePrefix
      );
      await writeLambda(
        repoRootPath,
        outputDir,
        output,
        normalizedPath,
        undefined,
        existingFunctions,
        standalone
      );
    } else if (isPrerender(output)) {
      if (!output.lambda) {
        throw new Error(
          `Invalid Prerender with no "lambda" property: ${normalizedPath}`
        );
      }

      await writeLambda(
        repoRootPath,
        outputDir,
        output.lambda,
        normalizedPath,
        undefined,
        existingFunctions,
        standalone
      );

      // Write the fallback file alongside the Lambda directory
      let fallback = output.fallback;
      if (fallback) {
        const ext = getFileExtension(fallback);
        const fallbackName = `${normalizedPath}.prerender-fallback${ext}`;
        const fallbackPath = join(outputDir, 'functions', fallbackName);

        // if file is already on the disk we can hard link
        // instead of creating a new copy
        let usedHardLink = false;
        if ('fsPath' in fallback) {
          try {
            await fs.link(fallback.fsPath, fallbackPath);
            usedHardLink = true;
          } catch (_) {
            // if link fails we continue attempting to copy
          }
        }

        if (!usedHardLink) {
          const stream = fallback.toStream();
          await pipe(
            stream,
            fs.createWriteStream(fallbackPath, { mode: fallback.mode })
          );
        }
        fallback = new FileFsRef({
          ...output.fallback,
          fsPath: basename(fallbackName),
        });
      }

      const prerenderConfigPath = join(
        outputDir,
        'functions',
        `${normalizedPath}.prerender-config.json`
      );
      const prerenderConfig = {
        ...output,
        lambda: undefined,
        fallback,
      };
      await fs.writeJSON(prerenderConfigPath, prerenderConfig, { spaces: 2 });
    } else if (isFile(output)) {
      await writeStaticFile(
        outputDir,
        output,
        normalizedPath,
        overrides,
        vercelConfig?.cleanUrls
      );
    } else if (isEdgeFunction(output)) {
      await writeEdgeFunction(
        repoRootPath,
        outputDir,
        output,
        normalizedPath,
        undefined,
        existingFunctions,
        standalone
      );
    } else {
      throw new Error(
        `Unsupported output type: "${
          (output as any).type
        }" for ${normalizedPath}`
      );
    }
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

/**
 * Writes the output from the `build()` return value of a v3 Builder to
 * the filesystem.
 */
async function writeBuildResultV3(args: {
  repoRootPath: string;
  outputDir: string;
  buildResult: BuildResultV3;
  build: Builder;
  vercelConfig: VercelConfig | null;
  standalone: boolean;
  workPath: string;
  service?: Service;
  rootOutputDir: string;
  stripServiceRoutePrefix: boolean;
  outputManager: WriteBuildResultOutput;
}) {
  const {
    repoRootPath,
    outputDir,
    buildResult,
    build,
    vercelConfig,
    standalone,
    workPath,
    service,
    rootOutputDir,
    stripServiceRoutePrefix,
    outputManager,
  } = args;
  const { output } = buildResult;
  const routesJsonPath = join(workPath, '.vercel', 'routes.json');

  if (
    (isBackendBuilder(build) || build.use === '@vercel/python') &&
    // Introspected routes describe an app, not its proxy.
    build.config?.middleware !== true
  ) {
    if (existsSync(routesJsonPath)) {
      try {
        const newOutput: Record<string, Lambda | EdgeFunction> = {
          index: output,
        };
        const routesJson = await fs.readJSON(routesJsonPath);
        if (
          routesJson &&
          typeof routesJson === 'object' &&
          'routes' in routesJson &&
          Array.isArray(routesJson.routes)
        ) {
          for (const route of routesJson.routes) {
            if (route.source === '/') {
              continue;
            }
            if (route.source) {
              newOutput[route.source] = output;
            }
          }
        }

        return writeBuildResultV2({
          repoRootPath,
          outputDir,
          buildResult: { output: newOutput, routes: buildResult.routes },
          build,
          vercelConfig,
          standalone,
          workPath,
          service,
          rootOutputDir,
          stripServiceRoutePrefix,
          outputManager,
        });
      } catch (error) {
        outputManager.error(`Failed to read routes.json: ${error}`);
      }
    }
    // This flag is being used to write a v2 build result,
    // earlier in the process, the `routes` check is just to double-check
    if (
      isBackendBuilder(build) &&
      isExperimentalBackendsEnabled() &&
      'routes' in buildResult
    ) {
      return writeBuildResultV2({
        repoRootPath,
        outputDir,
        buildResult: buildResult as unknown as BuildResultV2,
        build,
        vercelConfig,
        standalone,
        workPath,
        service,
        rootOutputDir,
        stripServiceRoutePrefix,
        outputManager,
      });
    }
  }
  const src = build.src;
  if (typeof src !== 'string') {
    throw new Error(`Expected "build.src" to be a string`);
  }

  const functionConfiguration = await resolveFunctionConfiguration(
    src,
    vercelConfig,
    service
  );

  const path = getV3OutputPath(build, service);
  if (isContainerImage(output)) {
    injectServiceEnvVars(
      output,
      service && isExperimentalService(service) ? service : undefined,
      stripServiceRoutePrefix
    );
    await writeContainerImage(outputDir, output, path, functionConfiguration);
  } else if (isLambda(output)) {
    injectServiceEnvVars(
      output,
      service && isExperimentalService(service) ? service : undefined,
      stripServiceRoutePrefix
    );
    await writeLambda(
      repoRootPath,
      outputDir,
      output,
      path,
      functionConfiguration,
      undefined,
      standalone
    );
  } else if (isEdgeFunction(output)) {
    await writeEdgeFunction(
      repoRootPath,
      outputDir,
      output,
      path,
      functionConfiguration,
      undefined,
      standalone
    );
  } else {
    throw new Error(
      `Unsupported output type: "${(output as any).type}" for ${build.src}`
    );
  }
}

/**
 * Writes a static `File` instance to the file system in the "static" directory.
 * If the filename does not have a file extension then one attempts to be inferred
 * from the extension of the `fsPath`.
 *
 * @param file The `File` instance to write
 * @param path The URL path where the `File` can be accessed from
 * @param overrides Record of override configuration when a File is renamed or has other metadata
 */
async function writeStaticFile(
  outputDir: string,
  file: File,
  path: string,
  overrides: Record<string, PathOverride>,
  cleanUrls = false
) {
  let fsPath = path;
  let override: PathOverride | null = null;

  // If the output path doesn't match the determined file extension of
  // the File then add the extension. This is to help avoid conflicts
  // where an output path matches a directory name of another output path
  // (i.e. `blog` -> `blog.html` and `blog/hello` -> `blog/hello.html`)
  const ext = getFileExtension(file);
  if (ext && extname(path) !== ext) {
    fsPath += ext;
    if (!override) override = {};
    override.path = path;
  }

  // If `cleanUrls` is true then remove the `.html` file extension
  // for HTML files.
  if (cleanUrls && path.endsWith('.html')) {
    if (!override) override = {};
    override.path = path.slice(0, -5);
  }

  // Ensure an explicit "content-type" on the `File` is returned in
  // the final output asset.
  if (file.contentType) {
    if (!override) override = {};
    override.contentType = file.contentType;
  }

  if (override) {
    overrides[fsPath] = override;
  }

  const dest = join(outputDir, 'static', fsPath);
  await fs.mkdirp(dirname(dest));

  // if already on disk hard link instead of copying
  if ('fsPath' in file) {
    // If source and destination resolve to the same path (e.g. local builds
    // where a builder writes static files directly into outputDir/static/ and
    // then returns FileFsRef objects pointing to those same paths), the file
    // is already in place — skip to avoid truncating it via downloadFile.
    if (resolve(file.fsPath) === resolve(dest)) {
      return;
    }
    try {
      return await fs.link(file.fsPath, dest);
    } catch (_) {
      // if link fails we continue attempting to copy
    }
  }
  await downloadFile(file, dest);
}

/** Function outputs already written, mapped to the output path they were written to. */
type ExistingFunctions = Map<Lambda | EdgeFunction | ContainerImage, string>;

/**
 * If the `fn` function has already been written to
 * the filesystem at a different location, then create a symlink
 * to the previous location instead of copying the files again.
 *
 * @param outputPath The path of the `.vercel/output` directory
 * @param dest The path of destination function's `.func` directory
 * @param fn The function instance to create the symlink for
 * @param existingFunctions Function instances that have previously been written
 */
async function writeFunctionSymlink(
  outputDir: string,
  dest: string,
  fn: Lambda | EdgeFunction | ContainerImage,
  existingFunctions: ExistingFunctions
) {
  const existingPath = existingFunctions.get(fn);

  // Function has not been written to the filesystem, so bail
  if (!existingPath) return false;

  const destDir = dirname(dest);
  const targetDest = join(outputDir, 'functions', `${existingPath}.func`);
  const target = relative(destDir, targetDest);
  await fs.mkdirp(destDir);
  await fs.symlink(target, dest);
  return true;
}

/**
 * Serializes a container image output (`runtime: 'container'`) to the file
 * system as a `.func` directory with a `.vc-config.json`.
 */
async function writeContainerImage(
  outputDir: string,
  containerImage: ContainerImage,
  path: string,
  functionConfiguration?: FunctionConfiguration,
  existingFunctions?: ExistingFunctions
) {
  const dest = join(outputDir, 'functions', `${path}.func`);
  // For `runtime: 'container'` the OCI image reference is carried in `handler`;
  // the platform uses it as the container image reference.
  const handler = containerImage.handler;
  if (typeof handler !== 'string' || handler.length === 0) {
    throw new Error(
      `Container image output for "${path}" is missing "handler".`
    );
  }

  if (existingFunctions) {
    // An OCI layout's files can only be moved once.
    if (
      await writeFunctionSymlink(
        outputDir,
        dest,
        containerImage,
        existingFunctions
      )
    ) {
      return;
    }
    existingFunctions.set(containerImage, path);
  }

  const architecture =
    functionConfiguration?.architecture ?? containerImage.architecture;
  const memory = functionConfiguration?.memory ?? containerImage.memory;
  const maxDuration =
    functionConfiguration?.maxDuration ?? containerImage.maxDuration;
  const affinity = functionConfiguration?.affinity ?? containerImage.affinity;
  const maxConcurrency =
    functionConfiguration?.maxConcurrency ?? containerImage.maxConcurrency;
  const regions = functionConfiguration?.regions ?? containerImage.regions;
  const functionFailoverRegions =
    functionConfiguration?.functionFailoverRegions ??
    containerImage.functionFailoverRegions;
  const triggers =
    functionConfiguration?.experimentalTriggers ??
    containerImage.experimentalTriggers;
  const supportsCancellation =
    functionConfiguration?.supportsCancellation ??
    containerImage.supportsCancellation;
  const perimeter =
    functionConfiguration?.perimeter ?? containerImage.perimeter;

  const { image } = containerImage;

  await fs.mkdirp(dest);
  if (image?.type === 'oci-layout') {
    await moveOciLayout(path, dest, image, containerImage.files);
  }
  await fs.writeJSON(
    join(dest, '.vc-config.json'),
    {
      handler,
      runtime: 'container',
      ...(image ? { image } : {}),
      environment: containerImage.environment ?? {},
      ...(containerImage.command ? { command: containerImage.command } : {}),
      ...(architecture !== undefined ? { architecture } : {}),
      ...(memory !== undefined ? { memory } : {}),
      ...(maxDuration !== undefined ? { maxDuration } : {}),
      ...(affinity !== undefined ? { affinity } : {}),
      ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
      ...(regions !== undefined ? { regions } : {}),
      ...(functionFailoverRegions !== undefined
        ? { functionFailoverRegions }
        : {}),
      ...(triggers !== undefined ? { triggers } : {}),
      ...(supportsCancellation !== undefined ? { supportsCancellation } : {}),
      ...(perimeter !== undefined ? { perimeter } : {}),
    },
    { spaces: 2 }
  );
}

/**
 * Moves rather than copies the layout, since image layers can be gigabytes.
 * Every file is checked before any moves, so a rejected layout stays intact.
 */
async function moveOciLayout(
  path: string,
  functionDir: string,
  layout: ContainerImageOciLayout,
  files: Files
): Promise<void> {
  const layoutDir = resolve(functionDir, layout.path);
  if (!isStrictlyInside(functionDir, layoutDir)) {
    throw new Error(
      `Container image output for "${path}" has layout path "${layout.path}", which must be a directory inside the function's directory.`
    );
  }
  const fsRefs: [string, FileFsRef][] = [];
  for (const [name, file] of Object.entries(files)) {
    if (file.type !== 'FileFsRef') {
      throw new Error(
        `Container image output for "${path}" has layout file "${name}" of type "${file.type}". Layout files must be FileFsRefs.`
      );
    }
    fsRefs.push([name, file]);
  }
  for (const [name, file] of fsRefs) {
    await fs.move(file.fsPath, join(layoutDir, name));
  }
}

function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

async function writeEdgeFunction(
  repoRootPath: string,
  outputDir: string,
  edgeFunction: EdgeFunction,
  path: string,
  functionConfiguration?: Pick<FunctionConfiguration, 'perimeter'>,
  existingFunctions?: ExistingFunctions,
  standalone: boolean = false
) {
  const dest = join(outputDir, 'functions', `${path}.func`);

  if (existingFunctions) {
    if (
      await writeFunctionSymlink(
        outputDir,
        dest,
        edgeFunction,
        existingFunctions
      )
    ) {
      return;
    }
    existingFunctions.set(edgeFunction, path);
  }

  await fs.mkdirp(dest);
  const ops: Promise<any>[] = [];
  const { files, filePathMap } = filesWithoutFsRefs(
    edgeFunction.files,
    repoRootPath,
    standalone
  );
  ops.push(download(files, dest));

  const config = {
    runtime: 'edge',
    ...edgeFunction,
    entrypoint: normalizePath(edgeFunction.entrypoint),
    perimeter: functionConfiguration?.perimeter ?? edgeFunction.perimeter,
    filePathMap,
    files: undefined,
    type: undefined,
  };
  const configPath = join(dest, '.vc-config.json');
  ops.push(
    fs.writeJSON(configPath, config, {
      spaces: 2,
    })
  );
  await Promise.all(ops);
}

/**
 * Writes the file references from the `Lambda` instance to the file system.
 *
 * @param outputPath The path of the `.vercel/output` directory
 * @param lambda The `Lambda` instance
 * @param path The URL path where the `Lambda` can be accessed from
 * @param functionConfiguration (optional) Extra configuration to apply to the function's `.vc-config.json` file
 * @param existingFunctions (optional) Function instances that have previously been written
 */
async function writeLambda(
  repoRootPath: string,
  outputDir: string,
  lambda: Lambda,
  path: string,
  functionConfiguration?: FunctionConfiguration,
  existingFunctions?: ExistingFunctions,
  standalone: boolean = false
) {
  const dest = join(outputDir, 'functions', `${path}.func`);

  if (existingFunctions) {
    if (
      await writeFunctionSymlink(outputDir, dest, lambda, existingFunctions)
    ) {
      return;
    }
    existingFunctions.set(lambda, path);
  }

  await fs.mkdirp(dest);
  const ops: Promise<any>[] = [];
  let filePathMap: Record<string, string> | undefined;
  if (lambda.files) {
    // `files` is defined
    const f = filesWithoutFsRefs(lambda.files, repoRootPath, standalone);
    filePathMap = f.filePathMap;
    ops.push(download(f.files, dest));
  } else if (lambda.zipBuffer) {
    // Builders that use the deprecated `createLambda()` might only have `zipBuffer`
    ops.push(unzip(lambda.zipBuffer, dest));
  } else {
    throw new Error('Malformed `Lambda` - no "files" present');
  }

  const architecture =
    functionConfiguration?.architecture ?? lambda.architecture;
  const memory = functionConfiguration?.memory ?? lambda.memory;
  const maxDuration = functionConfiguration?.maxDuration ?? lambda.maxDuration;
  const affinity = functionConfiguration?.affinity ?? lambda.affinity;
  const maxConcurrency =
    functionConfiguration?.maxConcurrency ?? lambda.maxConcurrency;
  const regions = functionConfiguration?.regions ?? lambda.regions;
  const functionFailoverRegions =
    functionConfiguration?.functionFailoverRegions ??
    lambda.functionFailoverRegions;
  const triggers =
    functionConfiguration?.experimentalTriggers ?? lambda.experimentalTriggers;
  const supportsCancellation =
    functionConfiguration?.supportsCancellation ?? lambda.supportsCancellation;
  const perimeter = functionConfiguration?.perimeter ?? lambda.perimeter;

  const config = {
    ...lambda,
    handler: normalizePath(lambda.handler),
    architecture,
    memory,
    maxDuration,
    affinity,
    maxConcurrency,
    regions,
    functionFailoverRegions,
    triggers,
    experimentalTriggers: undefined,
    supportsCancellation,
    perimeter,
    filePathMap,
    type: undefined,
    files: undefined,
    zipBuffer: undefined,
  };
  const configPath = join(dest, '.vc-config.json');
  ops.push(
    fs.writeJSON(configPath, config, {
      spaces: 2,
    })
  );
  await Promise.all(ops);

  // XXX: remove any `.vercel/builders` directories that were
  // extracted into the `dest` dir. This is a temporary band-aid
  // to make `vercel-php` work since it is inadvertently including
  // `.vercel/builders` into the Lambda files due to glob syntax.
  // See: https://github.com/juicyfx/vercel-php/pull/232
  for await (const dir of findDirs('.vercel', dest)) {
    const absDir = join(dest, dir);
    const entries = await fs.readdir(absDir);
    if (entries.includes('cache')) {
      // Delete everything except for "cache"
      await Promise.all(
        entries
          .filter(e => e !== 'cache')
          .map(entry => fs.remove(join(absDir, entry)))
      );
    } else {
      // Delete the entire `.vercel` directory
      await fs.remove(absDir);
    }
  }
}

/**
 * When the Root Directory setting is utilized, merge the contents of the
 * `.vercel/output` directory that was specified by the Builder into the
 * `vc build` output directory.
 */
async function mergeBuilderOutput(
  outputDir: string,
  buildResult: BuildResultBuildOutput,
  workPath: string,
  rootOutputDir: string,
  outputManager: WriteBuildResultOutput,
  span?: Span
) {
  const absOutputDir = resolve(outputDir);
  const absRootOutputDir = resolve(rootOutputDir);
  const { ig } = await traceStep(span, 'vc.builder.getVercelIgnore', () =>
    getVercelIgnore(workPath)
  );
  const filter = ig.add(CONTAINER_IGNORE_FILES).createFilter();

  if (absOutputDir === buildResult.buildOutputPath) {
    span?.setAttributes({ mergeMode: 'clean-ignored-files' });
    const staticDir = join(outputDir, 'static');
    await traceStep(span, 'vc.builder.cleanIgnoredFiles', async () => {
      try {
        await cleanIgnoredFiles(staticDir, staticDir, filter, outputManager);
      } catch (err: any) {
        if (err.code !== 'ENOENT') throw err;
      }
    });
    return;
  }

  if (resolve(buildResult.buildOutputPath) === absRootOutputDir) {
    span?.setAttributes({ mergeMode: 'relocate-output-entries' });
    await traceStep(span, 'vc.builder.relocateBuildOutputApiEntries', () =>
      relocateBuildOutputApiEntries(rootOutputDir, outputDir, workPath)
    );
    return;
  }

  span?.setAttributes({ mergeMode: 'merge' });
  const ignoreFilter = (path: string) => {
    const normalizedPath = path.replace(/\\/g, '/');
    if (normalizedPath.startsWith('static/')) {
      return filter(normalizedPath.substring('static/'.length));
    }
    return true;
  };

  await traceStep(span, 'vc.builder.mergeBuildOutput', () =>
    merge(buildResult.buildOutputPath, outputDir, ignoreFilter)
  );
}

function traceStep<T>(
  span: Span | undefined,
  name: string,
  fn: () => Promise<T>
): Promise<T> {
  return span ? span.child(name).trace(fn) : fn();
}

async function relocateBuildOutputApiEntries(
  rootOutputDir: string,
  outputDir: string,
  workPath: string
) {
  const { ig } = await getVercelIgnore(workPath);
  const filter = ig.add(CONTAINER_IGNORE_FILES).createFilter();

  await fs.mkdirp(outputDir);
  await Promise.all(
    BUILD_OUTPUT_API_ENTRIES.map(async entry => {
      const src = join(rootOutputDir, entry);
      if (!(await fs.pathExists(src))) return;

      const dest = join(outputDir, entry);
      if (entry === 'static') {
        await merge(src, dest, path => filter(path));
      } else {
        await merge(src, dest);
      }
    })
  );
}

async function cleanIgnoredFiles(
  dir: string,
  staticRoot: string,
  filter: (path: string) => boolean,
  outputManager: WriteBuildResultOutput
): Promise<void> {
  const entries = await fs.readdir(dir);

  await Promise.all(
    entries.map(async entry => {
      const entryPath = join(dir, entry);
      const stat = await fs.stat(entryPath);
      const relativePath = relative(staticRoot, entryPath);

      if (stat.isDirectory()) {
        await cleanIgnoredFiles(entryPath, staticRoot, filter, outputManager);
        const remaining = await fs.readdir(entryPath);
        if (remaining.length === 0) {
          await fs.rmdir(entryPath);
        }
      } else if (!filter(relativePath)) {
        outputManager.debug(`Removing ignored file: ${relativePath}`);
        await fs.remove(entryPath);
      }
    })
  );
}

/**
 * Attempts to return the file extension (i.e. `.html`) from the given
 * `File` instance, based on its actual filesystem path and/or the
 * "content-type" of the File.
 */
function getFileExtension(file: File): string {
  let ext = '';
  if (file.type === 'FileFsRef') {
    ext = extname(file.fsPath);
  }
  if (!ext && file.contentType) {
    const e = mimeTypes.extension(file.contentType);
    if (e) {
      ext = `.${e}`;
    }
  }
  return ext;
}

/**
 * Creates an async iterator that scans a directory
 * for sub-directories with the matching `name`.
 */
export async function* findDirs(
  name: string,
  dir: string,
  root = dir
): AsyncIterable<string> {
  let paths: string[];
  try {
    paths = await fs.readdir(dir);
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
    paths = [];
  }
  for (const path of paths) {
    const abs = join(dir, path);
    let stat: fs.Stats;
    try {
      stat = await fs.lstat(abs);
    } catch (err: any) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    if (stat.isDirectory()) {
      if (path === name) {
        yield relative(root, abs);
      } else {
        yield* findDirs(name, abs, root);
      }
    }
  }
}

/**
 * Removes the `FileFsRef` instances from the `Files` object
 * and returns them in a JSON serializable map of repo root
 * relative paths to Lambda destination paths.
 *
 * In standalone mode the build is anchored at the repo root, so traced keys
 * already sit inside the function; files (and package-manager symlinks) are
 * written directly instead of being recorded in `filePathMap`.
 */
export function filesWithoutFsRefs(
  files: Files,
  repoRootPath: string,
  standalone?: boolean
): { files: Files; filePathMap?: Record<string, string> } {
  // Directory symlinks whose descendants must not be materialized separately:
  // `download()` would write the descendants concurrently and could create a
  // real directory at the symlink's path before the symlink itself is written
  // (EEXIST -> readlink on a dir -> EINVAL). Only the symlink is kept; its
  // target still points at the real files elsewhere in the function.
  const symlinkDirs = standalone
    ? Object.entries(files)
        .filter(([, f]) => f.type === 'FileFsRef' && isSymbolicLink(f.mode))
        .map(([p]) => `${normalizePath(p)}/`)
    : [];
  let filePathMap: Record<string, string> | undefined;
  const out: Files = {};
  for (const [path, file] of Object.entries(files)) {
    if (file.type === 'FileFsRef') {
      if (standalone) {
        // Keep symlinks so bare imports resolve at runtime, but drop any entry
        // nested under a symlink (the symlink's target holds the real files).
        const normalized = normalizePath(path);
        if (symlinkDirs.some(prefix => normalized.startsWith(prefix))) {
          continue;
        }
        out[normalized] = file;
      } else {
        if (!filePathMap) filePathMap = {};
        filePathMap[normalizePath(path)] = normalizePath(
          relative(repoRootPath, file.fsPath)
        );
      }
    } else {
      out[path] = file;
    }
  }
  return { files: out, filePathMap };
}
