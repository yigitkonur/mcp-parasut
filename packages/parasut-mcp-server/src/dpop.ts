/**
 * Picks the DPoP key for token requests.
 *
 * Public clients of the new Paraşüt identity server (no client secret) must
 * sign every token request with a key the app holds (DPoP, RFC 9449). The
 * `login` command and the server must use the same key: the refresh token is
 * bound to it.
 *
 *   PARASUT_DPOP=tpm   non-exportable key in the Windows TPM (default on Windows)
 *   PARASUT_DPOP=file  software key in PARASUT_DPOP_KEY_FILE (default elsewhere)
 *   PARASUT_DPOP=off   no DPoP (confidential clients, old api.parasut.com clients)
 *
 * Without PARASUT_DPOP, DPoP is used only when there is no client secret.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  createDpopProof,
  dpopKeyThumbprint,
  FileDpopKey,
  WindowsTpmDpopKey,
  type DpopKey,
} from '@yigitkonur/parasut-node-sdk';
import { createPublicKey, verify } from 'node:crypto';

export const DEFAULT_DPOP_KEY_FILE = join(homedir(), '.parasut-mcp', 'dpop-key.pem');
export const DEFAULT_DPOP_KEY_NAME = 'parasut-mcp-dpop';

export function resolveDpopKey(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): DpopKey | undefined {
  const mode = (env['PARASUT_DPOP'] ?? '').trim().toLowerCase();
  const hasSecret = Boolean(env['PARASUT_CLIENT_SECRET']);

  const choice = mode || (hasSecret ? 'off' : platform === 'win32' ? 'tpm' : 'file');
  switch (choice) {
    case 'off':
      return undefined;
    case 'tpm':
      return new WindowsTpmDpopKey(env['PARASUT_DPOP_KEY_NAME'] || DEFAULT_DPOP_KEY_NAME);
    case 'file':
      return new FileDpopKey(env['PARASUT_DPOP_KEY_FILE'] || DEFAULT_DPOP_KEY_FILE);
    default:
      throw new Error(`PARASUT_DPOP must be tpm, file or off (got "${mode}")`);
  }
}

/**
 * Opens (or creates) the configured key, signs a test proof and verifies it.
 * Run it before `login` to see that the TPM (or key file) works.
 */
export async function checkDpopKey(): Promise<void> {
  const key = resolveDpopKey();
  if (!key) {
    console.log('DPoP is off (PARASUT_DPOP=off or a client secret is set).');
    return;
  }
  const proof = await createDpopProof(key, 'POST', 'https://id.parasut.com/realms/parasut/protocol/openid-connect/token');
  const [header, payload, signature] = proof.split('.');
  const jwk = JSON.parse(Buffer.from(header!, 'base64url').toString()).jwk;
  const ok = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature!, 'base64url')
  );
  if (!ok) throw new Error('the test signature did not verify');
  console.log(`DPoP key OK: ${key.kind}, thumbprint ${await dpopKeyThumbprint(key)}`);
}
