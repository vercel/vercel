import { posix as posixPath } from 'path';
import {
  DOCKERFILE_STAGE_HINT,
  getVcrImageProblem,
  isNodeBackendFramework,
  isValidDockerfileStage,
  normalizeVcrImageRef,
  SERVICE_IMAGE_BUILD_SETTINGS,
  SERVICE_NAME_PATTERN,
  splitDockerfileEntrypoint,
} from '@vercel/build-utils';
import { frameworkList } from '@vercel/frameworks';
import type {
  ExperimentalServiceV2,
  ExperimentalServiceV2Config,
  ExperimentalServicesV2,
  ServiceConfig,
  ServiceDetectionError,
  ServiceRuntime,
} from './types';
import {
  RUNTIME_BUILDERS,
  STATIC_BUILDERS,
  CONTAINER_ENTRYPOINT_CANDIDATES,
} from './runtimes/constants';
import {
  inferRuntimeFromFramework,
  isFrontendFramework,
} from './runtimes/framework';
import { getBuilderForRuntime, inferRuntime } from './runtimes/runtime';
import {
  isDockerfileEntrypoint,
  parsePyModuleAttrEntrypoint,
  stripTrailingSlash,
} from './runtimes/entrypoint';
import {
  getGoPackageName,
  hasBuildpackProjectMarker,
  toBuildpackRuntime,
} from '../buildpack-runtimes';
import {
  getServiceFs,
  resolveEntrypointPath,
  detectFrameworkFromWorkspace,
} from './resolve';
import { hasFile } from './utils';
import type { DetectorFilesystem } from '../detectors/filesystem';
import {
  escapeMinimatchPath,
  parseProxyEntrypoint,
  validateProxy,
  validateProxyConfig,
  validateResolvedProxy,
  VERCEL_PLATFORM_FILES,
  type ProxyValidationOptions,
} from '../detect-builders';

const frameworksBySlug = new Map(frameworkList.map(f => [f.slug, f]));

const MAX_SERVICE_NAME_LENGTH = 64;
const SERVICE_NAME_REGEX = new RegExp(SERVICE_NAME_PATTERN);

function isValidServiceName(name: string): boolean {
  return (
    name.length <= MAX_SERVICE_NAME_LENGTH && SERVICE_NAME_REGEX.test(name)
  );
}

function getInvalidServiceNameMessage(name: string): string {
  return `Service name "${name}" is invalid. Names must be 1-${MAX_SERVICE_NAME_LENGTH} characters, start with a lowercase letter, end with a lowercase letter or digit, and contain only lowercase letters, digits, hyphens, and underscores.`;
}

/**
 * Probe the service root for a blessed Dockerfile candidate. Returns the
 * service-root-relative path of the first one that exists, or undefined.
 */
async function detectContainerEntrypoint(
  serviceFs: DetectorFilesystem
): Promise<string | undefined> {
  for (const candidate of CONTAINER_ENTRYPOINT_CANDIDATES) {
    if (await serviceFs.hasPath(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Whether a service's Go entrypoint file declares `package main`. */
async function isGoMainPackage(
  serviceFs: DetectorFilesystem,
  entrypoint: string
): Promise<boolean> {
  try {
    const source = await serviceFs.readFile(entrypoint);
    return getGoPackageName(source.toString('utf8')) === 'main';
  } catch {
    return false;
  }
}

function normalizeContainerCommand(
  command: string | string[] | undefined
): string[] | undefined {
  if (command === undefined) {
    return undefined;
  }
  return Array.isArray(command) ? command : [command];
}

/**
 * Resolve a container (`runtime: "container"`) service. Containers don't go
 * through framework/entrypoint-extension detection: the entrypoint is a
 * Dockerfile/Containerfile to build & push. When no entrypoint is supplied we
 * probe the service root for a blessed Dockerfile candidate.
 */
async function resolveContainerServiceV2(
  name: string,
  config: ExperimentalServiceV2Config,
  normalizedRoot: string,
  serviceFs: DetectorFilesystem
): Promise<{ service?: ExperimentalServiceV2; error?: ServiceDetectionError }> {
  const isRoot = normalizedRoot === '.';

  const entrypoint = config.entrypoint;
  let dockerfile: string | undefined;
  let buildTarget: string | undefined;
  if (typeof entrypoint === 'string') {
    // `Dockerfile#worker` builds the `worker` stage of `Dockerfile`.
    const { path, buildTarget: stage } = splitDockerfileEntrypoint(entrypoint);
    // An explicit entrypoint must name a Dockerfile/Containerfile; there is no
    // longer any prebuilt-image-reference entrypoint.
    if (!isDockerfileEntrypoint(path)) {
      return {
        error: {
          code: 'INVALID_SERVICE_CONFIG',
          message: `Container service "${name}" has invalid "entrypoint" "${entrypoint}". It must name a Dockerfile or Containerfile.`,
          serviceName: name,
        },
      };
    }
    if (stage !== undefined && !isValidDockerfileStage(stage)) {
      return {
        error: {
          code: 'INVALID_SERVICE_CONFIG',
          message: `Container service "${name}" has invalid "entrypoint" "${entrypoint}". ${DOCKERFILE_STAGE_HINT}`,
          serviceName: name,
        },
      };
    }
    dockerfile = posixPath.normalize(path);
    buildTarget = stage;
  } else {
    // No entrypoint: auto-detect one of the blessed Dockerfile candidates in
    // the service root.
    dockerfile = await detectContainerEntrypoint(serviceFs);
    if (!dockerfile) {
      return {
        error: {
          code: 'MISSING_SERVICE_CONFIG',
          message: `Container service "${name}" has no "entrypoint" and no ${CONTAINER_ENTRYPOINT_CANDIDATES.join(
            ', '
          )} was found in "${normalizedRoot}".`,
          serviceName: name,
        },
      };
    }
  }

  // builder.src is project-root-relative.
  const builderSrc = isRoot
    ? dockerfile
    : posixPath.join(normalizedRoot, dockerfile);

  const proxyError = await validateServiceProxy(
    name,
    config,
    serviceFs,
    undefined
  );
  if (proxyError) {
    return { error: proxyError };
  }

  const builderConfig: Record<string, unknown> = { zeroConfig: true };
  if (!isRoot) {
    builderConfig.workspace = normalizedRoot;
  }
  const command = normalizeContainerCommand(config.command);
  if (command) {
    builderConfig.command = command;
  }
  if (buildTarget) {
    builderConfig.buildTarget = buildTarget;
  }
  if (typeof config.publishContainerImages === 'boolean') {
    builderConfig.publishContainerImages = config.publishContainerImages;
  }

  return {
    service: {
      schema: 'experimentalServicesV2',
      name,
      root: normalizedRoot,
      runtime: 'container',
      entrypoint: dockerfile,
      command,
      builder: {
        src: builderSrc,
        use: '@vercel/container',
        config: builderConfig,
      },
      bindings: config.bindings,
      functions: config.functions,
      proxy: config.proxy,
      headers: config.headers,
      redirects: config.redirects,
      rewrites: config.rewrites,
      routes: config.routes,
      cleanUrls: config.cleanUrls,
      trailingSlash: config.trailingSlash,
    },
  };
}

/**
 * Validate a service's `proxy` the way a project's top-level `proxy` is
 * validated, with the service root standing in for the project root and the
 * service's framework for the project's.
 */
async function validateServiceProxy(
  name: string,
  config: ServiceConfig,
  serviceFs: DetectorFilesystem,
  framework: string | undefined
): Promise<ServiceDetectionError | null> {
  const { proxy } = config;
  if (!proxy) {
    return null;
  }

  const validationOptions: ProxyValidationOptions = {
    field: `services.${name}.proxy`,
    level: 'service',
  };
  const toServiceError = (error: { code: string; message: string }) => ({
    code: error.code.toUpperCase(),
    message: error.message,
    serviceName: name,
  });
  // Check the entrypoint before looking it up in the service.
  const configError = validateProxyConfig(proxy, validationOptions);
  if (configError) {
    return toServiceError(configError);
  }
  const { file } = parseProxyEntrypoint(proxy.entrypoint);
  const files = (await hasFile(serviceFs, file)) ? [file] : [];
  const error =
    validateProxy({ proxy }, files, framework, validationOptions) ??
    validateResolvedProxy(
      { source: 'vercel-config', entrypoint: proxy.entrypoint, file },
      framework,
      validationOptions
    );
  return error ? toServiceError(error) : null;
}

export function validateServiceConfigV2(
  name: string,
  config: ExperimentalServiceV2Config
): ServiceDetectionError | null {
  if (!isValidServiceName(name)) {
    return {
      code: 'INVALID_SERVICE_NAME',
      message: getInvalidServiceNameMessage(name),
      serviceName: name,
    };
  }
  if (!config || typeof config !== 'object') {
    return {
      code: 'INVALID_SERVICE_CONFIG',
      message: `Service "${name}" has an invalid configuration. Expected an object.`,
      serviceName: name,
    };
  }
  if (config.image !== undefined) {
    const imageError = validateImageServiceConfigV2(name, config);
    if (imageError) return imageError;
  } else if (typeof config.root !== 'string' || config.root.length === 0) {
    return {
      code: 'MISSING_ROOT',
      message: `Service "${name}" must specify a "root" or an "image".`,
      serviceName: name,
    };
  }
  const root = config.root ?? '.';
  const normalizedRoot = posixPath.normalize(root);
  if (normalizedRoot.startsWith('/')) {
    return {
      code: 'INVALID_ROOT',
      message: `Service "${name}" has invalid "root" "${root}". Must be a relative path.`,
      serviceName: name,
    };
  }
  if (normalizedRoot === '..' || normalizedRoot.startsWith('../')) {
    return {
      code: 'INVALID_ROOT',
      message: `Service "${name}" has invalid "root" "${root}". Must not escape the project root.`,
      serviceName: name,
    };
  }
  if (config.runtime && !(config.runtime in RUNTIME_BUILDERS)) {
    return {
      code: 'INVALID_RUNTIME',
      message: `Service "${name}" has invalid runtime "${config.runtime}".`,
      serviceName: name,
    };
  }
  if (config.framework && !frameworksBySlug.has(config.framework)) {
    return {
      code: 'INVALID_FRAMEWORK',
      message: `Service "${name}" has invalid framework "${config.framework}".`,
      serviceName: name,
    };
  }
  if (config.runtime && config.framework) {
    const frameworkRuntime = inferRuntimeFromFramework(config.framework);
    if (frameworkRuntime && frameworkRuntime !== config.runtime) {
      return {
        code: 'RUNTIME_FRAMEWORK_MISMATCH',
        message:
          `Service "${name}" has conflicting runtime/framework: runtime "${config.runtime}" is incompatible ` +
          `with framework "${config.framework}" (runtime "${frameworkRuntime}").`,
        serviceName: name,
      };
    }
  }
  return null;
}

function validateImageServiceConfigV2(
  name: string,
  config: ExperimentalServiceV2Config
): ServiceDetectionError | null {
  const invalid = (message: string): ServiceDetectionError => ({
    code: 'INVALID_SERVICE_CONFIG',
    message,
    serviceName: name,
  });
  const imageProblem = getVcrImageProblem(config.image);
  if (imageProblem) {
    return invalid(`Service "${name}" has invalid "image": it ${imageProblem}`);
  }
  const conflicts = SERVICE_IMAGE_BUILD_SETTINGS.filter(
    field => config[field] !== undefined
  );
  if (conflicts.length > 0) {
    const fields = conflicts.map(field => `"${field}"`).join(', ');
    return invalid(
      `Service "${name}" sets "image", so it isn't built and can't set ${fields}.`
    );
  }
  if (config.runtime !== undefined && config.runtime !== 'container') {
    return invalid(
      `Service "${name}" sets "image", so its "runtime" can only be "container".`
    );
  }
  if (config.functions !== undefined) {
    return invalid(
      `Service "${name}" sets "image", so it can't set "functions". The functions configuration isn't supported for image services.`
    );
  }
  if (config.proxy !== undefined) {
    return invalid(
      `Service "${name}" sets "image", so it can't set "proxy". A proxy isn't supported for image services.`
    );
  }
  return null;
}

/**
 * Resolve a service that runs a prebuilt image. It builds through
 * `@vercel/container` like a Dockerfile service, which passes `config.handler`
 * through as the image instead of building one.
 */
function resolveImageServiceV2(
  name: string,
  config: ExperimentalServiceV2Config & { image: string },
  normalizedRoot: string
): { service: ExperimentalServiceV2 } {
  const isRoot = normalizedRoot === '.';
  const command = normalizeContainerCommand(config.command);
  // An untagged ref means `:latest`; Build Output carries it explicitly.
  const image = normalizeVcrImageRef(config.image);
  const builderConfig: Record<string, unknown> = {
    zeroConfig: true,
    handler: image,
  };
  if (!isRoot) {
    builderConfig.workspace = normalizedRoot;
  }
  if (command) {
    builderConfig.command = command;
  }

  return {
    service: {
      schema: 'experimentalServicesV2',
      name,
      root: normalizedRoot,
      runtime: 'container',
      image,
      command,
      builder: {
        // Names no file, but must be unique per build and must not look like a
        // Dockerfile.
        src: posixPath.join(normalizedRoot, `.vercel/images/${name}/<image>`),
        use: '@vercel/container',
        config: builderConfig,
      },
      bindings: config.bindings,
      headers: config.headers,
      redirects: config.redirects,
      rewrites: config.rewrites,
      routes: config.routes,
      cleanUrls: config.cleanUrls,
      trailingSlash: config.trailingSlash,
    },
  };
}

export async function resolveConfiguredServiceV2(
  name: string,
  config: ExperimentalServiceV2Config,
  fs: DetectorFilesystem
): Promise<{ service?: ExperimentalServiceV2; error?: ServiceDetectionError }> {
  // `posixPath.normalize` preserves trailing slashes ("frontend/" stays
  // "frontend/"), which double-prefixes builder paths downstream. Strip it so
  // "frontend/" and "frontend" resolve identically.
  const normalizedRoot = stripTrailingSlash(
    posixPath.normalize(config.root ?? '.')
  );

  if (config.image !== undefined) {
    return resolveImageServiceV2(
      name,
      { ...config, image: config.image },
      normalizedRoot
    );
  }

  // Scope the filesystem to the service root for entrypoint/framework detection
  // (and container Dockerfile auto-detection). A root of "." is the project root
  // itself, so there is nothing to chdir into.
  const serviceFsResult =
    normalizedRoot === '.'
      ? { fs }
      : await getServiceFs(fs, name, normalizedRoot);
  if (serviceFsResult.error) {
    return { error: serviceFsResult.error };
  }
  const serviceFs = serviceFsResult.fs;

  // Container services are resolved separately: they don't go through
  // framework/entrypoint-extension detection. Container intent is signalled by
  // an explicit `runtime: "container"`, or by an entrypoint that names a
  // Dockerfile/Containerfile.
  const isContainer =
    config.runtime === 'container' ||
    (typeof config.entrypoint === 'string' &&
      isDockerfileEntrypoint(
        splitDockerfileEntrypoint(config.entrypoint).path
      ));
  if (isContainer) {
    return resolveContainerServiceV2(name, config, normalizedRoot, serviceFs);
  }

  // Resolve the entrypoint, Python `module:attr` references
  // resolve against their underlying file.
  const rawEntrypoint = config.entrypoint;
  const moduleAttr =
    typeof rawEntrypoint === 'string'
      ? parsePyModuleAttrEntrypoint(rawEntrypoint)
      : null;
  let normalizedEntrypoint: string | undefined;
  let entrypointIsDirectory = false;
  if (typeof rawEntrypoint === 'string') {
    const entrypointToResolve = moduleAttr
      ? moduleAttr.filePath
      : rawEntrypoint;
    const resolved = await resolveEntrypointPath({
      fs: serviceFs,
      serviceName: name,
      entrypoint: entrypointToResolve,
    });
    if (resolved.error) {
      return { error: resolved.error };
    }
    normalizedEntrypoint = resolved.entrypoint?.normalized;
    entrypointIsDirectory = Boolean(resolved.entrypoint?.isDirectory);
  }

  const entrypointFile =
    entrypointIsDirectory || !normalizedEntrypoint
      ? undefined
      : normalizedEntrypoint;

  let inferredRuntime = inferRuntime({
    runtime: config.runtime,
    framework: config.framework,
    entrypoint: entrypointFile,
  });

  let framework = config.framework;
  let detectedFramework = false;
  if (!framework) {
    const workspace =
      entrypointIsDirectory && normalizedEntrypoint
        ? normalizedEntrypoint
        : '.';
    const detection = await detectFrameworkFromWorkspace({
      fs: serviceFs,
      workspace,
      serviceName: name,
      runtime: inferredRuntime,
    });
    if (detection.error) {
      return { error: detection.error };
    }
    framework = detection.framework;
    detectedFramework = Boolean(framework);
    inferredRuntime = inferRuntime({
      runtime: config.runtime,
      framework,
      entrypoint: entrypointFile,
    });
  }

  // A runtime whose buildpack flag is on. `command` is a container-only
  // setting: reject it for every such service, whether or not it ends up on
  // the buildpack below, rather than letting a legacy build drop it silently.
  const flaggedBuildpackRuntime = toBuildpackRuntime(
    inferredRuntime as ServiceRuntime | undefined
  );
  if (flaggedBuildpackRuntime && config.command !== undefined) {
    return {
      error: {
        code: 'INVALID_COMMAND',
        message: `Service "${name}" can only specify "command" when using runtime "container".`,
        serviceName: name,
      },
    };
  }

  // Build with the buildpack only when:
  // - the service names no entrypoint file, or one the buildpack claims. Any
  //   other file may be a handler rather than a server, so it keeps the
  //   legacy runtime;
  // - the service is not a frontend framework, which keeps its own builder;
  // - the buildpack's project marker is at the service root.
  const buildpackRuntime =
    flaggedBuildpackRuntime &&
    (!entrypointFile ||
      // The Ruby buildpack discovers config.ru at the service root itself.
      (flaggedBuildpackRuntime === 'ruby' && entrypointFile === 'config.ru') ||
      // A Go `package main` entrypoint is a standalone server the buildpack
      // builds from the entrypoint's package.
      (flaggedBuildpackRuntime === 'go' &&
        (await isGoMainPackage(serviceFs, entrypointFile)))) &&
    !isFrontendFramework(framework) &&
    (await hasBuildpackProjectMarker(flaggedBuildpackRuntime, marker =>
      hasFile(serviceFs, marker)
    ))
      ? flaggedBuildpackRuntime
      : undefined;

  if (entrypointIsDirectory && !framework && !buildpackRuntime) {
    return {
      error: {
        code: 'MISSING_SERVICE_FRAMEWORK',
        message:
          `Service "${name}" uses directory entrypoint "${config.entrypoint}" but no framework could be detected. ` +
          `Specify "framework" explicitly or use a file entrypoint.`,
        serviceName: name,
      },
    };
  }

  const frameworkRuntime = inferRuntimeFromFramework(framework);
  if (
    detectedFramework &&
    frameworkRuntime &&
    !entrypointFile &&
    !buildpackRuntime
  ) {
    return {
      error: {
        code: 'MISSING_SERVICE_CONFIG',
        message: `Service "${name}" detected framework "${framework}" in "${normalizedRoot}" and must specify an "entrypoint" for runtime "${frameworkRuntime}".`,
        serviceName: name,
      },
    };
  }

  const frameworkDefinition = framework
    ? frameworksBySlug.get(framework)
    : undefined;
  let builderUse: string;
  let builderSrc: string;
  if (buildpackRuntime) {
    builderUse = '@vercel/container';
    builderSrc = '<detect>';
  } else if (framework) {
    builderUse = isNodeBackendFramework(framework)
      ? '@vercel/backends'
      : frameworkDefinition?.useRuntime?.use || '@vercel/static-build';
    builderSrc =
      entrypointFile || frameworkDefinition?.useRuntime?.src || 'package.json';
  } else {
    if (!inferredRuntime) {
      if (config.buildCommand) {
        // Match zero-config static-build detection: use package.json as the
        // stable build source and let @vercel/static-build run buildCommand.
        builderUse = '@vercel/static-build';
        builderSrc = 'package.json';
      } else {
        // Match zero-config static detection: @vercel/static receives a glob
        // entrypoint and owns its excluded-file filtering.
        builderUse = '@vercel/static';
        builderSrc = config.outputDirectory
          ? posixPath.join(config.outputDirectory, '**')
          : '**';
      }
    } else {
      if (!entrypointFile) {
        return {
          error: {
            code: 'MISSING_SERVICE_CONFIG',
            message: `Service "${name}" must specify an "entrypoint" for runtime "${inferredRuntime}".`,
            serviceName: name,
          },
        };
      }
      builderUse =
        inferredRuntime === 'node'
          ? '@vercel/backends'
          : getBuilderForRuntime(inferredRuntime as ServiceRuntime);
      builderSrc = entrypointFile;
    }
  }

  // builder.src must be project-root-relative.
  const isRoot = normalizedRoot === '.';
  const projectRelativeSrc = isRoot
    ? builderSrc
    : posixPath.join(normalizedRoot, builderSrc);

  // Services are built via the zero-config pipeline (multiple builders, merged routes).
  // Ensure `zeroConfig` is set on the Builder spec so downstream steps (like
  // CLI `writeBuildResultV3()`) can compute correct extensionless function paths.
  const builderConfig: Record<string, unknown> = { zeroConfig: true };
  if (builderUse === '@vercel/backends') {
    builderConfig.serviceName = name;
  }
  const proxyError = await validateServiceProxy(
    name,
    config,
    serviceFs,
    framework
  );
  if (proxyError) {
    return { error: proxyError };
  }
  // Static builders publish the files in the service as static assets. A
  // proxy file is source code that is built into a function. Exclude it so
  // that its source can't be downloaded.
  const proxyFileExclusions = config.proxy
    ? [escapeMinimatchPath(parseProxyEntrypoint(config.proxy.entrypoint).file)]
    : [];
  if (builderUse === '@vercel/static') {
    // Also exclude platform files, the same as for static projects without
    // services.
    builderConfig.excludeFiles = [
      ...VERCEL_PLATFORM_FILES,
      ...proxyFileExclusions,
    ];
  } else if (
    builderUse === '@vercel/static-build' &&
    proxyFileExclusions.length > 0
  ) {
    builderConfig.excludeFiles = proxyFileExclusions;
  }
  if (framework) {
    builderConfig.framework = framework;
  }
  if (buildpackRuntime) {
    builderConfig.buildpack = buildpackRuntime;
    // The builder only receives the `<detect>` sentinel, so name the package
    // the Go buildpack builds: a `package main` entrypoint's package, or a
    // directory entrypoint below the service root. The service root itself
    // leaves discovery to the build, as when no entrypoint is set.
    const goEntrypoint =
      buildpackRuntime === 'go' && normalizedEntrypoint
        ? stripTrailingSlash(normalizedEntrypoint)
        : undefined;
    if (goEntrypoint && goEntrypoint !== '.') {
      builderConfig.buildpackEntrypoint = goEntrypoint;
    }
  }
  if (config.outputDirectory) {
    builderConfig.outputDirectory = config.outputDirectory;
  }
  if (!isRoot) {
    builderConfig.workspace = normalizedRoot;
  }
  if (moduleAttr) {
    builderConfig.handlerFunction = moduleAttr.attrName;
  }

  const runtime = STATIC_BUILDERS.has(builderUse) ? undefined : inferredRuntime;

  return {
    service: {
      schema: 'experimentalServicesV2',
      name,
      root: normalizedRoot,
      framework,
      runtime,
      entrypoint: entrypointFile,
      builder: {
        src: projectRelativeSrc,
        use: builderUse,
        config: builderConfig,
      },
      installCommand: config.installCommand,
      buildCommand: config.buildCommand,
      devCommand: config.devCommand,
      ignoreCommand: config.ignoreCommand,
      outputDirectory: config.outputDirectory,
      bindings: config.bindings,
      functions: config.functions,
      proxy: config.proxy,
      headers: config.headers,
      redirects: config.redirects,
      rewrites: config.rewrites,
      routes: config.routes,
      cleanUrls: config.cleanUrls,
      trailingSlash: config.trailingSlash,
    },
  };
}

export async function resolveAllConfiguredServicesV2(
  services: ExperimentalServicesV2,
  fs: DetectorFilesystem
): Promise<{
  services: ExperimentalServiceV2[];
  errors: ServiceDetectionError[];
}> {
  const resolved: ExperimentalServiceV2[] = [];
  const errors: ServiceDetectionError[] = [];

  for (const name of Object.keys(services)) {
    const config = services[name];

    const validationError = validateServiceConfigV2(name, config);
    if (validationError) {
      errors.push(validationError);
      continue;
    }

    const { service, error } = await resolveConfiguredServiceV2(
      name,
      config,
      fs
    );
    if (error) {
      errors.push(error);
      continue;
    }
    if (service) {
      resolved.push(service);
    }
  }

  // every binding must reference a declared service.
  const serviceNames = new Set(Object.keys(services));
  for (const service of resolved) {
    for (const binding of service.bindings ?? []) {
      if (!isValidServiceName(binding.service)) {
        errors.push({
          code: 'INVALID_SERVICE_BINDING_NAME',
          message: `Service "${service.name}" declares an invalid binding service name "${binding.service}". ${getInvalidServiceNameMessage(binding.service)}`,
          serviceName: service.name,
        });
        continue;
      }
      if (!serviceNames.has(binding.service)) {
        errors.push({
          code: 'UNKNOWN_SERVICE_BINDING',
          message: `Service "${service.name}" declares a binding to unknown service "${binding.service}".`,
          serviceName: service.name,
        });
      }
    }
  }

  return { services: resolved, errors };
}
