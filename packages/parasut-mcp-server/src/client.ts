/**
 * Paraşüt SDK Client
 *
 * Singleton client for the Paraşüt API.
 * Initialized once at server startup and reused for all tool calls.
 */

import {
  FileTokenStorage,
  ParasutClient,
  type ParasutClientConfig,
} from '@yigitkonur/parasut-node-sdk';
import type { ParasutConfig } from './config.js';
import { resolveDpopKey } from './dpop.js';

let client: ParasutClient | null = null;

/**
 * Initializes the Paraşüt client singleton.
 * Must be called once at server startup with valid configuration.
 */
export function initializeClient(config: ParasutConfig): ParasutClient {
  if (client) {
    return client;
  }

  const clientOptions: ParasutClientConfig = {
    ...(config.companyId !== undefined && { companyId: config.companyId }),
    ...(config.baseUrl !== undefined && { baseUrl: config.baseUrl }),
    ...(config.tokenUrl !== undefined && { tokenUrl: config.tokenUrl }),
    ...(config.tokenFile !== undefined && { tokenStorage: new FileTokenStorage(config.tokenFile) }),
  };

  // Public clients sign token requests with a DPoP key (same key as `login`)
  const dpopKey = resolveDpopKey();
  if (dpopKey) clientOptions.dpopKey = dpopKey;

  // clientSecret is optional: public clients (PKCE) do not have one
  if (config.clientId) {
    clientOptions.credentials = {
      clientId: config.clientId,
      ...(config.clientSecret !== undefined && { clientSecret: config.clientSecret }),
      ...(config.username !== undefined && { username: config.username }),
      ...(config.password !== undefined && { password: config.password }),
      ...(config.refreshToken !== undefined && { refreshToken: config.refreshToken }),
    };
  }

  if (config.accessToken) {
    clientOptions.accessToken = config.accessToken;
  }

  if (config.refreshToken) {
    clientOptions.refreshToken = config.refreshToken;
  }

  client = new ParasutClient(clientOptions);

  return client;
}

/**
 * Gets the Paraşüt client singleton.
 * Throws if client has not been initialized.
 */
export function getClient(): ParasutClient {
  if (!client) {
    throw new Error(
      'Paraşüt client not initialized. Call initializeClient() first.'
    );
  }
  return client;
}

/**
 * Resets the client singleton.
 * Primarily used for testing.
 */
export function resetClient(): void {
  client = null;
}
