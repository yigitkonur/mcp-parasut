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
import { type DpopKey } from '@yigitkonur/parasut-node-sdk';
export declare const DEFAULT_DPOP_KEY_FILE: string;
export declare const DEFAULT_DPOP_KEY_NAME = "parasut-mcp-dpop";
export declare function resolveDpopKey(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): DpopKey | undefined;
/**
 * Opens (or creates) the configured key, signs a test proof and verifies it.
 * Run it before `login` to see that the TPM (or key file) works.
 */
export declare function checkDpopKey(): Promise<void>;
//# sourceMappingURL=dpop.d.ts.map