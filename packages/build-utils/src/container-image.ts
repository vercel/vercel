import type { LambdaOptionsBase } from './lambda';
import { validateMaxConcurrency } from './max-concurrency';
import type { Env, Files } from './types';

export interface ContainerImageConfig
  extends Pick<
    LambdaOptionsBase,
    | 'handler'
    | 'architecture'
    | 'memory'
    | 'maxDuration'
    | 'affinity'
    | 'maxConcurrency'
    | 'environment'
    | 'regions'
    | 'functionFailoverRegions'
    | 'experimentalTriggers'
    | 'supportsCancellation'
    | 'perimeter'
  > {
  /**
   * The OCI image reference, for example
   * `vcr.vercel.com/team/project/svc@sha256:...`.
   * The build output contract carries this value in `handler`.
   */
  runtime: 'container';
  command?: string[];
  /** Where the image comes from when `handler` is not a registry reference. */
  image?: ContainerImageSource;
}

export type ContainerImageSource = ContainerImageOciLayout;

/** `handler` carries the layout's manifest digest. */
export interface ContainerImageOciLayout {
  type: 'oci-layout';
  /** A directory inside the function's directory. */
  path: string;
}

export class ContainerImage implements ContainerImageConfig {
  type: 'ContainerImage';
  /** For an `oci-layout` image, the layout's files keyed by path inside it. */
  files: Files;
  /** The OCI image reference, carried in `handler` (see ContainerImageConfig). */
  handler: string;
  runtime: 'container';
  command?: string[];
  image?: ContainerImageSource;
  environment: Env;
  architecture?: ContainerImageConfig['architecture'];
  memory?: ContainerImageConfig['memory'];
  maxDuration?: ContainerImageConfig['maxDuration'];
  affinity?: ContainerImageConfig['affinity'];
  maxConcurrency?: ContainerImageConfig['maxConcurrency'];
  regions?: ContainerImageConfig['regions'];
  functionFailoverRegions?: ContainerImageConfig['functionFailoverRegions'];
  experimentalTriggers?: ContainerImageConfig['experimentalTriggers'];
  supportsCancellation?: ContainerImageConfig['supportsCancellation'];
  perimeter?: ContainerImageConfig['perimeter'];

  constructor(params: ContainerImageConfig & { files: Files }) {
    validateMaxConcurrency(params.maxConcurrency);
    this.type = 'ContainerImage';
    this.files = params.files;
    this.handler = params.handler;
    this.runtime = params.runtime;
    this.command = params.command;
    this.image = params.image;
    this.environment = params.environment ?? {};
    this.architecture = params.architecture;
    this.memory = params.memory;
    this.maxDuration = params.maxDuration;
    this.affinity = params.affinity;
    this.maxConcurrency = params.maxConcurrency;
    this.regions = params.regions;
    this.functionFailoverRegions = params.functionFailoverRegions;
    this.experimentalTriggers = params.experimentalTriggers;
    this.supportsCancellation = params.supportsCancellation;
    this.perimeter = params.perimeter;
  }
}
