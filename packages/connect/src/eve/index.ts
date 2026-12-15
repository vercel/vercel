/**
 * Public surface of the `@vercel/connect/eve` subpath.
 *
 * Holds Eve-specific helpers that adapt the Vercel Connect SDK to
 * Eve's connection runtime. Each helper lives in its own module;
 * this barrel re-exports the public API so consumers import
 * everything from `@vercel/connect/eve`.
 */
export {
  connect,
  type EveAuthorizationInput,
  type EveAuthorizationOptions,
  type EveConnectAuthorizationDefinition,
  type EveConnectionAuthorizationContext,
  type ConnectAuthorizationPhase,
  type VercelConnectMetadata,
  type Experimental_EveEventsBackend,
} from './connection-authorization.js';

export {
  ConnectorProvisioningInProgressError,
  ConnectorSetupRequiredError,
} from './provision-oauth-connector.js';

export {
  CONNECT_OAUTH_ISSUER,
  connectOAuth,
  type ConnectOAuthAudienceEnvironment,
  type ConnectOAuthEnvironment,
  type ConnectOAuthOptions,
} from './connect-oauth.js';

export {
  connectDiscordCredentials,
  type ConnectDiscordCredentialsParams,
} from './discord-credentials.js';
export {
  connectGitHubCredentials,
  type ConnectGitHubCredentialsParams,
} from './github-credentials.js';
export {
  connectLinearCredentials,
  type ConnectLinearCredentialsParams,
} from './linear-credentials.js';
export {
  connectLinqCredentials,
  type ConnectLinqCredentials,
  type ConnectLinqCredentialsParams,
} from './linq-credentials.js';
export {
  connectTeamsCredentials,
  type ConnectTeamsCredentialsParams,
} from './microsoft-teams-credentials.js';
export {
  connectPhotonCredentials,
  type ConnectPhotonCredentialProvider,
  type PhotonCredentials,
  type ConnectPhotonCredentialsParams,
} from './photon-credentials.js';
export {
  connectResendCredentials,
  type ConnectResendCredentials,
  type ConnectResendCredentialsParams,
} from './resend-credentials.js';
export {
  connectSlackCredentials,
  type ConnectSlackCredentialsParams,
} from './slack-credentials.js';
export {
  connectSendblueCredentials,
  type ConnectSendblueCredentials,
  type ConnectSendblueCredentialsParams,
} from './sendblue-credentials.js';
export {
  connectTelegramCredentials,
  type ConnectTelegramCredentialsParams,
} from './telegram-credentials.js';
