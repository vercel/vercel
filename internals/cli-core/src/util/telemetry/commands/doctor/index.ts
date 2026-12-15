import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { doctorCommand } from '../../../../commands/doctor/command';

export class DoctorTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof doctorCommand>
{
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  /** Each check's fixed id and status, such as `check:login` = `failed`. */
  trackCheckResults(checks: ReadonlyArray<{ id: string; status: string }>) {
    for (const { id, status } of checks) {
      this.trackCommandOutput({ key: `check:${id}`, value: status });
    }
  }

  /** How many installs are on PATH and where the installer's copy is. */
  trackPathInstalls(installs: ReadonlyArray<{ installer: boolean }>) {
    this.trackCommandOutput({
      key: 'installs_on_path',
      value: String(installs.length),
    });
    const index = installs.findIndex(install => install.installer);
    this.trackCommandOutput({
      key: 'installer_on_path',
      value: index === -1 ? 'none' : index === 0 ? 'first' : 'later',
    });
  }
}
