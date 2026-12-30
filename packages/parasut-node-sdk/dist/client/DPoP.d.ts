/**
 * DPoP (RFC 9449) for public clients.
 *
 * Paraşüt binds the refresh tokens of public clients (no client secret) to a
 * key held by the app. Every token request (code exchange, refresh, revoke)
 * must carry a fresh `DPoP` header: a small JWT signed with that key. API calls
 * keep using the access token as a normal Bearer token.
 *
 * The key must stay the same for the whole life of the refresh token: if it is
 * lost, the user has to sign in again.
 */
/** Public part of an EC P-256 key, as it goes into the proof header. */
export interface EcPublicJwk {
    kty: 'EC';
    crv: 'P-256';
    x: string;
    y: string;
}
/**
 * A key that can sign DPoP proofs. `sign` must return the raw 64-byte r||s
 * signature that JWS (ES256) expects, not a DER-encoded one.
 */
export interface DpopKey {
    /** Short label for logs, e.g. "tpm" or "file". */
    readonly kind: string;
    publicJwk(): Promise<EcPublicJwk>;
    sign(data: Buffer): Promise<Buffer>;
}
/**
 * Builds a DPoP proof JWT for one HTTP request.
 * `htu` is the request URL without query and fragment (RFC 9449, 4.2).
 */
export declare function createDpopProof(key: DpopKey, method: string, url: string, nonce?: string): Promise<string>;
/** RFC 7638 thumbprint of the key, useful for checking which key a token is bound to. */
export declare function dpopKeyThumbprint(key: DpopKey): Promise<string>;
/**
 * EC P-256 key kept in a PEM file (created on first use, mode 0600).
 *
 * This is a software key: anyone who can read the file can use the refresh
 * token. Paraşüt asks public clients to keep the key in hardware (TPM, Secure
 * Enclave, Android Keystore); prefer WindowsTpmDpopKey on Windows. This class
 * is meant for systems without such storage and for tests.
 */
export declare class FileDpopKey implements DpopKey {
    private readonly path;
    readonly kind = "file";
    private keyPromise?;
    constructor(path: string);
    private load;
    publicJwk(): Promise<EcPublicJwk>;
    sign(data: Buffer): Promise<Buffer>;
}
type PowerShellRunner = (env: Record<string, string>) => Promise<string>;
/**
 * Non-exportable EC P-256 key stored in the Windows TPM. The private key never
 * leaves the TPM; signing happens inside it. Needs Windows with a TPM 2.0.
 */
export declare class WindowsTpmDpopKey implements DpopKey {
    private readonly keyName;
    private readonly run;
    readonly kind = "tpm";
    private jwk?;
    constructor(keyName?: string, run?: PowerShellRunner);
    publicJwk(): Promise<EcPublicJwk>;
    sign(data: Buffer): Promise<Buffer>;
}
export {};
//# sourceMappingURL=DPoP.d.ts.map