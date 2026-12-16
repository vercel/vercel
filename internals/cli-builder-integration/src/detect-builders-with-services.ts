import type {
  BuilderFunctions,
  ExperimentalServices,
  ExperimentalServicesV2,
  PackageJson,
  ProjectSettings,
  Service,
  Services,
} from '@vercel/build-utils';
import {
  detectBuilders,
  resolveProxy,
  validateProxy,
  validateResolvedProxy,
  type DetectBuildersOptions,
} from '@vercel/fs-detectors';
import type { Rewrite, Route } from '@vercel/routing-utils';
import {
  getServicesBuilders,
  warnIgnoredDirectories,
} from './get-services-builders';

export interface DetectBuildersWithServicesOptions
  extends DetectBuildersOptions {
  experimentalServices?: ExperimentalServices;
  services?: Services;
  experimentalServicesV2?: ExperimentalServicesV2;
  projectSettings?: ProjectSettings;
  functions?: BuilderFunctions;
}

type DetectBuildersWithServicesResult = Awaited<
  ReturnType<typeof detectBuilders>
> & {
  hostRewriteRoutes?: Route[] | null;
  fallbackRoutes?: Route[] | null;
  serviceRewrites?: Rewrite[];
  experimentalServicesV2?: Services;
  services?: Service[];
  useImplicitEnvInjection?: boolean;
};

export async function detectBuildersWithServices(
  files: string[],
  pkg?: PackageJson | undefined | null,
  options: DetectBuildersWithServicesOptions = {}
): Promise<DetectBuildersWithServicesResult> {
  const {
    experimentalServices: experimentalServicesV1,
    services,
    experimentalServicesV2,
    projectSettings = {},
  } = options;

  if (services != null && experimentalServicesV2 != null) {
    return errorResult({
      code: 'SERVICES_AND_EXPERIMENTAL_SERVICES_V2',
      message:
        'The `services` option cannot be used in conjunction with its deprecated alias `experimentalServicesV2`. Please use only `services`.',
    });
  }

  const { framework } = projectSettings;

  const servicesConfig = services ?? experimentalServicesV2;
  const configuredServices = servicesConfig ?? experimentalServicesV1;
  const configuredServicesType = servicesConfig
    ? services
      ? 'services'
      : 'experimentalServicesV2'
    : 'experimentalServices';
  const hasServicesConfig =
    configuredServices != null && typeof configuredServices === 'object';

  if (!hasServicesConfig && framework !== 'services') {
    return detectBuilders(files, pkg, options);
  }

  const proxyValidationOptions = {
    field: 'proxy',
    level: 'project',
  } as const;
  const proxyConfigError = validateProxy(
    options,
    files,
    framework,
    proxyValidationOptions
  );
  if (proxyConfigError) {
    return errorResult(proxyConfigError);
  }

  const proxy = options.proxy ? resolveProxy(files, options) : null;
  const proxyError =
    proxy && validateResolvedProxy(proxy, framework, proxyValidationOptions);
  if (proxyError) {
    return errorResult(proxyError);
  }

  const result = await getServicesBuilders({
    workPath: options.workPath,
    configuredServices,
    configuredServicesType,
    projectFramework: framework,
  });

  if (configuredServices != null) {
    result.warnings.push(...warnIgnoredDirectories(files, configuredServices));
  }

  if (!result.errors && proxy) {
    result.builders = [proxy.builder, ...(result.builders ?? [])];
  }

  return result;
}

function errorResult(
  error: NonNullable<DetectBuildersWithServicesResult['errors']>[number]
): DetectBuildersWithServicesResult {
  return {
    builders: null,
    errors: [error],
    warnings: [],
    defaultRoutes: null,
    redirectRoutes: null,
    rewriteRoutes: null,
    errorRoutes: null,
  };
}
