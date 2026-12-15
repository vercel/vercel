import { type PluginOfferOutcome, TelemetryClient } from '.';
import type { PluginSetupStatus } from '../agent/auto-install-agentic';

export class PluginOfferTelemetryClient extends TelemetryClient {
  trackPluginOffer(outcome: PluginOfferOutcome) {
    super.trackPluginOffer(outcome);
  }

  trackPluginInstall(agent: string, status: PluginSetupStatus) {
    super.trackPluginInstall(agent, status);
  }
}
