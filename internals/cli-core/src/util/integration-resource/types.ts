import type { BillingPlan } from '../integration/types';
import type {
  CredentialType,
  CredentialTypesTransition,
} from './credential-types';

export interface Resource {
  id: string;
  externalResourceId: string;
  type: string;
  name: string;
  status?: string | null;
  /** Unix time in milliseconds. */
  createdAt?: number;
  /**
   * Unix time in milliseconds. The API sets it when the store record changes.
   * It is not the time of the last access.
   */
  updatedAt?: number | null;
  product?: {
    name?: string;
    slug?: string;
    integrationConfigurationId?: string;
  };
  projectsMetadata?: ResourceConnection[];
  billingPlan?: BillingPlan;
  ownership?: 'sandbox' | 'owned' | 'linked';
  /** The credential types the resource accepts. */
  credentialTypes?: CredentialType[];
  /** The latest requested change of `credentialTypes`. */
  credentialTypesTransition?: CredentialTypesTransition;
  /** When the latest secrets rotation was requested (Unix time in ms). */
  secretRotationRequestedAt?: number;
  /** When the latest secrets rotation completed (Unix time in ms). */
  secretRotationCompletedAt?: number;
  capabilities?: {
    /** `false` when the resource's secrets can't be rotated. */
    secretRotation?:
      | false
      | {
          maxDelayHours: number;
          /** The provider's own warning about rotating, in its words. */
          customRotationWarning?: string;
        };
    /** The credential types a secrets rotation may change the resource to. */
    credentialTypesTransitions?: CredentialType[][];
  };
}

export interface ResourceConnection {
  id: string;
  projectId: string;
  name: string;
  environments: string[];
  /** The names of the environment variables that the connection owns. */
  environmentVariables?: string[];
}

export class CancelledError extends Error {}
export class FailedError extends Error {}
