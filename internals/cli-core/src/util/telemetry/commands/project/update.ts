import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import { NODE_VERSION_PATTERN } from '../../../../commands/project/update-setting-definitions';
import type { updateSubcommand } from '../../../../commands/project/command';

export class ProjectUpdateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof updateSubcommand>
{
  trackCliArgumentName(name: string | undefined) {
    if (name) {
      this.trackCliArgument({
        arg: 'name',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionFramework(framework: string | undefined) {
    if (framework) {
      this.trackCliOption({
        option: 'framework',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionBuildCommand(value: string | undefined) {
    this.trackSettingOption('build-command', value);
  }

  trackCliOptionDevCommand(value: string | undefined) {
    this.trackSettingOption('dev-command', value);
  }

  trackCliOptionInstallCommand(value: string | undefined) {
    this.trackSettingOption('install-command', value);
  }

  trackCliOptionOutputDirectory(value: string | undefined) {
    this.trackSettingOption('output-directory', value);
  }

  trackCliOptionRootDirectory(value: string | undefined) {
    this.trackSettingOption('root-directory', value);
  }

  trackCliOptionIgnoreCommand(value: string | undefined) {
    this.trackSettingOption('ignore-command', value);
  }

  trackCliOptionGitBranch(value: string | undefined) {
    this.trackSettingOption('git-branch', value);
  }

  trackCliFlagSourceFilesOutsideRootDirectory(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('source-files-outside-root-directory');
    }
  }

  trackCliFlagNoSourceFilesOutsideRootDirectory(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-source-files-outside-root-directory');
    }
  }

  trackCliOptionAutoDetect(value: [string] | undefined) {
    if (value?.length) {
      this.trackCliOption({
        option: 'auto-detect',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionSandboxRegion(value: string | undefined) {
    this.trackSandboxRegionOption('sandbox-region', value);
  }

  trackCliOptionSandboxFailoverRegions(value: string | undefined) {
    this.trackSandboxRegionOption('sandbox-failover-regions', value);
  }

  private trackSandboxRegionOption(option: string, value: string | undefined) {
    if (value === undefined) {
      return;
    }
    this.trackCliOption({
      option,
      value: this.redactedValue,
    });
  }

  private trackSettingOption(option: string, value: string | undefined) {
    if (value !== undefined) {
      this.trackCliOption({
        option,
        value: this.redactedValue,
      });
    }
  }

  /** The old `--fluid-compute on|off` form. */
  trackCliOptionFluidCompute(value: string | undefined) {
    this.trackChoiceOption('fluid-compute', value, ['on', 'off']);
  }

  trackCliFlagFluidCompute(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('fluid-compute');
    }
  }

  trackCliFlagNoFluidCompute(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-fluid-compute');
    }
  }

  trackCliOptionFunctionCpu(value: string | undefined) {
    this.trackChoiceOption('function-cpu', value, [
      'standard_legacy',
      'standard',
      'performance',
      'performance_xl',
    ]);
  }

  trackCliOptionBuildMachine(value: string | undefined) {
    this.trackChoiceOption('build-machine', value, [
      'basic',
      'standard',
      'enhanced',
      'turbo',
      'elastic',
    ]);
  }

  /** The old `--elastic-concurrency on|off` form. */
  trackCliOptionElasticConcurrency(value: string | undefined) {
    this.trackChoiceOption('elastic-concurrency', value, ['on', 'off']);
  }

  trackCliFlagElasticConcurrency(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('elastic-concurrency');
    }
  }

  trackCliFlagNoElasticConcurrency(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-elastic-concurrency');
    }
  }

  trackCliOptionNodeVersion(value: string | undefined) {
    if (value !== undefined) {
      this.trackCliOption({
        option: 'node-version',
        value: NODE_VERSION_PATTERN.test(value) ? value : this.redactedValue,
      });
    }
  }

  private trackChoiceOption(
    option: string,
    value: string | undefined,
    allowed: readonly string[]
  ) {
    if (value !== undefined) {
      this.trackCliOption({
        option,
        value: allowed.includes(value) ? value : this.redactedValue,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliFlagGitCommitStatus(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('git-commit-status');
    }
  }

  trackCliFlagNoGitCommitStatus(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-git-commit-status');
    }
  }

  trackCliFlagGitPrComments(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('git-pr-comments');
    }
  }

  trackCliFlagNoGitPrComments(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-git-pr-comments');
    }
  }

  trackCliFlagGithubDeploymentEvents(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('github-deployment-events');
    }
  }

  trackCliFlagNoGithubDeploymentEvents(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-github-deployment-events');
    }
  }

  trackCliFlagRequireVerifiedCommits(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('require-verified-commits');
    }
  }

  trackCliFlagNoRequireVerifiedCommits(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-require-verified-commits');
    }
  }

  trackCliFlagInheritVerifiedCommits(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('inherit-verified-commits');
    }
  }

  trackCliFlagRepositoryDispatchEvents(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('repository-dispatch-events');
    }
  }

  trackCliFlagNoRepositoryDispatchEvents(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-repository-dispatch-events');
    }
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }
}
