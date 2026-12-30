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
import { createHash, generateKeyPairSync, createPrivateKey, randomUUID, sign } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
// ============================================================================
// Proof
// ============================================================================
const b64url = (data) => Buffer.from(data).toString('base64url');
/**
 * Builds a DPoP proof JWT for one HTTP request.
 * `htu` is the request URL without query and fragment (RFC 9449, 4.2).
 */
export async function createDpopProof(key, method, url, nonce) {
    const target = new URL(url);
    const htu = `${target.origin}${target.pathname}`;
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: await key.publicJwk() };
    const payload = {
        jti: randomUUID(),
        htm: method.toUpperCase(),
        htu,
        iat: Math.floor(Date.now() / 1000),
        ...(nonce !== undefined && { nonce }),
    };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const signature = await key.sign(Buffer.from(signingInput));
    if (signature.length !== 64) {
        throw new Error(`DPoP signature must be 64 bytes (r||s), got ${signature.length}`);
    }
    return `${signingInput}.${b64url(signature)}`;
}
/** RFC 7638 thumbprint of the key, useful for checking which key a token is bound to. */
export async function dpopKeyThumbprint(key) {
    const { crv, kty, x, y } = await key.publicJwk();
    // Members in lexicographic order, no whitespace
    const canonical = JSON.stringify({ crv, kty, x, y });
    return createHash('sha256').update(canonical).digest('base64url');
}
// ============================================================================
// Software key in a file
// ============================================================================
function jwkFromKeyObject(privateKey) {
    const jwk = privateKey.export({ format: 'jwk' });
    if (!jwk.x || !jwk.y)
        throw new Error('DPoP key is not an EC key');
    return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}
/**
 * EC P-256 key kept in a PEM file (created on first use, mode 0600).
 *
 * This is a software key: anyone who can read the file can use the refresh
 * token. Paraşüt asks public clients to keep the key in hardware (TPM, Secure
 * Enclave, Android Keystore); prefer WindowsTpmDpopKey on Windows. This class
 * is meant for systems without such storage and for tests.
 */
export class FileDpopKey {
    path;
    kind = 'file';
    keyPromise;
    constructor(path) {
        this.path = path;
        if (!path)
            throw new Error('FileDpopKey requires a file path');
    }
    load() {
        this.keyPromise ??= (async () => {
            try {
                return createPrivateKey(await fs.readFile(this.path, 'utf8'));
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
            await fs.mkdir(dirname(this.path), { recursive: true });
            // 'wx' fails if another process created the file in the meantime
            await fs.writeFile(this.path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' }).catch(async (error) => {
                if (error.code !== 'EEXIST')
                    throw error;
            });
            return createPrivateKey(await fs.readFile(this.path, 'utf8'));
        })();
        return this.keyPromise;
    }
    async publicJwk() {
        return jwkFromKeyObject(await this.load());
    }
    async sign(data) {
        // ieee-p1363 gives the raw r||s form that JWS needs
        return sign('sha256', data, { key: await this.load(), dsaEncoding: 'ieee-p1363' });
    }
}
// ============================================================================
// Windows TPM key (through PowerShell and CNG)
// ============================================================================
/**
 * PowerShell script that opens (or creates) a non-exportable ECDSA P-256 key
 * in the TPM through the "Microsoft Platform Crypto Provider", then prints the
 * public key or a signature as base64. Input comes in environment variables so
 * nothing has to be escaped on the command line.
 */
const TPM_SCRIPT = `
$ErrorActionPreference = 'Stop'
$name = $env:PARASUT_DPOP_KEY_NAME
$provider = New-Object System.Security.Cryptography.CngProvider('Microsoft Platform Crypto Provider')
if ([System.Security.Cryptography.CngKey]::Exists($name, $provider)) {
  $key = [System.Security.Cryptography.CngKey]::Open($name, $provider)
} else {
  $params = New-Object System.Security.Cryptography.CngKeyCreationParameters
  $params.Provider = $provider
  $params.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::None
  $key = [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::ECDsaP256, $name, $params)
}
if ($env:PARASUT_DPOP_OP -eq 'public') {
  [Convert]::ToBase64String($key.Export([System.Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob))
} else {
  $ecdsa = New-Object System.Security.Cryptography.ECDsaCng($key)
  $data = [Convert]::FromBase64String($env:PARASUT_DPOP_DATA)
  [Convert]::ToBase64String($ecdsa.SignData($data, [System.Security.Cryptography.HashAlgorithmName]::SHA256))
}
`;
const runPowerShell = (env) => new Promise((resolve, reject) => {
    execFile('powershell.exe', 
    // -EncodedCommand takes the script as base64 UTF-16LE, so its newlines and quotes survive
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(TPM_SCRIPT, 'utf16le').toString('base64')], { env: { ...process.env, ...env }, windowsHide: true, timeout: 30_000 }, (error, stdout, stderr) => {
        if (error) {
            reject(new Error(`TPM key operation failed: ${(stderr || error.message).trim()}`));
            return;
        }
        resolve(stdout.trim());
    });
});
/**
 * Non-exportable EC P-256 key stored in the Windows TPM. The private key never
 * leaves the TPM; signing happens inside it. Needs Windows with a TPM 2.0.
 */
export class WindowsTpmDpopKey {
    keyName;
    run;
    kind = 'tpm';
    jwk;
    constructor(keyName = 'parasut-mcp-dpop', run = runPowerShell) {
        this.keyName = keyName;
        this.run = run;
    }
    async publicJwk() {
        if (this.jwk)
            return this.jwk;
        const blob = Buffer.from(await this.run({ PARASUT_DPOP_KEY_NAME: this.keyName, PARASUT_DPOP_OP: 'public' }), 'base64');
        // BCRYPT_ECCKEY_BLOB: magic (4 bytes), key length (4 bytes, little endian), X, Y
        const size = blob.readUInt32LE(4);
        if (size !== 32 || blob.length < 8 + 2 * size) {
            throw new Error('Unexpected public key format from the TPM');
        }
        this.jwk = {
            kty: 'EC',
            crv: 'P-256',
            x: blob.subarray(8, 8 + size).toString('base64url'),
            y: blob.subarray(8 + size, 8 + 2 * size).toString('base64url'),
        };
        return this.jwk;
    }
    async sign(data) {
        // CNG returns ECDSA signatures as r||s already
        return Buffer.from(await this.run({
            PARASUT_DPOP_KEY_NAME: this.keyName,
            PARASUT_DPOP_OP: 'sign',
            PARASUT_DPOP_DATA: data.toString('base64'),
        }), 'base64');
    }
}
//# sourceMappingURL=DPoP.js.map