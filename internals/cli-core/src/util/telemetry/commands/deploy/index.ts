import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { deployCommand } from '../../../../commands/deploy/command';
import { deprecatedArchiveSplitTgz } from '../../../../commands/deploy/command';
import { VALID_ARCHIVE_FORMATS } from '@vercel/client/dist/types';
import { PROJECT_EXPIRATION_TIMEFRAMES } from '../../../projects/create-project';

export class DeployTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof deployCommand>
{
  trackCliArgumentProjectPath(projectPaths: string | undefined) {
    if (projectPaths) {
      this.trackCliArgument({
        arg: 'project-path',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionArchive(format: string | undefined) {
    if (format) {
      const allowedFormat = [
        ...VALID_ARCHIVE_FORMATS,
        deprecatedArchiveSplitTgz,
      ].includes(format)
        ? format
        : this.redactedValue;
      this.trackCliOption({
        option: 'archive',
        value: allowedFormat,
      });
    }
  }
  trackCliFlagTurbo(turbo: boolean | undefined) {
    if (turbo) {
      this.trackCliFlag('turbo');
    }
  }
  trackCliOptionBuildEnv(buildEnv: string[] | undefined) {
    if (buildEnv && buildEnv.length > 0) {
      this.trackCliOption({
        option: 'build-env',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionEnv(env: string[] | undefined) {
    if (env && env.length > 0) {
      this.trackCliOption({
        option: 'env',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionMeta(meta: string[] | undefined) {
    if (meta && meta.length > 0) {
      this.trackCliOption({
        option: 'meta',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionDeployment(deployment: string | undefined) {
    if (deployment) {
      this.trackCliOption({
        option: 'deployment',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionId(id: string | undefined) {
    if (id) {
      this.trackCliOption({
        option: 'id',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionName(name: string | undefined) {
    if (name) {
      this.trackCliOption({
        option: 'name',
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionRegions(regions: string | undefined) {
    if (regions) {
      this.trackCliOption({
        option: 'regions',
        // consider revisiting once we come up with a way to query the list of regions
        value: this.redactedValue,
      });
    }
  }
  trackCliOptionDeleteProjectAfter(duration: string | undefined) {
    if (duration) {
      this.trackCliOption({
        option: 'delete-project-after',
        value: Object.hasOwn(PROJECT_EXPIRATION_TIMEFRAMES, duration)
          ? duration
          : this.redactedValue,
      });
    }
  }
  trackCliOptionTarget(target: string | undefined) {
    if (target) {
      this.trackCliOption({
        option: 'target',
        value: this.redactedTargetName(target),
      });
    }
  }
  trackCliOptionEnvironment(environment: string | undefined) {
    if (environment) {
      this.trackCliOption({
        option: 'environment',
        value: this.redactedTargetName(environment),
      });
    }
  }
  trackCliFlagConfirm(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('confirm');
    }
  }
  trackCliFlagForce(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('force');
    }
  }
  trackCliFlagLogs(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('logs');
    }
  }
  trackCliFlagNoLogs(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('no-logs');
    }
  }
  trackCliFlagGuidance(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('guidance');
    }
  }
  trackCliFlagNoClipboard(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('no-clipboard');
    }
  }
  trackCliFlagNoWait(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('no-wait');
    }
  }
  trackCliFlagDry(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('dry');
    }
  }
  trackCliFlagCreateIfMissing(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('create-if-missing');
    }
  }
  trackCliFlagVerify(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('verify');
    }
  }
  trackCliOptionVerifyPath(paths: string[] | undefined) {
    if (paths && paths.length > 0) {
      this.trackCliOption({
        option: 'verify-path',
        value: this.redactedValue,
      });
    }
  }
  trackCliFlagPrebuilt(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('prebuilt');
    }
  }
  trackCliSubcommandInit(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'init',
      value: actual,
    });
  }
  trackCliSubcommandContinue(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'continue',
      value: actual,
    });
  }
  trackCliSubcommandDescribe(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'describe',
      value: actual,
    });
  }
  trackCliSubcommandWait(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'wait',
      value: actual,
    });
  }
  trackCliFlagProd(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('prod');
    }
  }
  trackCliFlagTemporary(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('temporary');
    }
  }

  trackTargetEnvironment(target: string | undefined) {
    super.trackTargetEnvironment(
      target === 'production' ? 'production' : 'preview'
    );
  }

  trackCliFlagPublic(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('public');
    }
  }
  trackCliFlagSkipDomain(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('skip-domain');
    }
  }
  trackCliFlagWithCache(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('with-cache');
    }
  }
  trackCliFlagYes(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('yes');
    }
  }
  trackCliFlagJson(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('json');
    }
  }
  trackCliOptionFormat(format: string | undefined) {
    if (format) {
      this.trackCliOption({
        option: 'format',
        value: format,
      });
    }
  }

  trackDeploymentId(id: string | undefined) {
    if (id) {
      this.trackCommandOutput({
        key: 'deployment-id',
        value: id,
      });
    }
  }

  trackPrebuiltFilePathMapWouldFailClosed() {
    this.trackCommandOutput({
      key: 'prebuilt-filepathmap-would-fail-closed',
      value: 'TRUE',
    });
  }
}
