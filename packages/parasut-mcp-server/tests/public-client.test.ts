import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { loadConfig, validateConfig } from '../src/config.js';
import { initializeClient, resetClient } from '../src/client.js';
import { parseCallbackUrl, runLogin } from '../src/login.js';
import { FileDpopKey } from '@yigitkonur/parasut-node-sdk';

// The SDK routes token requests through HTTP(S)_PROXY when set and does not
// honour NO_PROXY, which would send requests for the local fake server to the proxy.
for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
  delete process.env[key];
}

const ENV_KEYS = [
  'PARASUT_COMPANY_ID',
  'PARASUT_CLIENT_ID',
  'PARASUT_CLIENT_SECRET',
  'PARASUT_USERNAME',
  'PARASUT_PASSWORD',
  'PARASUT_ACCESS_TOKEN',
  'PARASUT_REFRESH_TOKEN',
  'PARASUT_TOKEN_URL',
  'PARASUT_TOKEN_FILE',
];

describe('Public client configuration', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    resetClient();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetClient();
  });

  it('accepts PARASUT_TOKEN_FILE as the authentication method', () => {
    process.env['PARASUT_CLIENT_ID'] = 'public-id';
    process.env['PARASUT_TOKEN_FILE'] = '/tmp/token.json';
    process.env['PARASUT_TOKEN_URL'] = 'https://id.example.com/token';

    const config = loadConfig();
    validateConfig(config);
    assert.equal(config.parasut.tokenFile, '/tmp/token.json');
    assert.equal(config.parasut.tokenUrl, 'https://id.example.com/token');
  });

  it('requires PARASUT_CLIENT_ID together with PARASUT_TOKEN_FILE', () => {
    process.env['PARASUT_TOKEN_FILE'] = '/tmp/token.json';
    assert.throws(() => validateConfig(loadConfig()), /PARASUT_CLIENT_ID is required/);
  });

  it('builds an OAuth-enabled client without a client secret', () => {
    const client = initializeClient({
      companyId: 1,
      clientId: 'public-id',
      tokenFile: '/tmp/token.json',
    });
    assert.ok(client.oauthManager);
  });
});

describe('parseCallbackUrl', () => {
  it('reads code and state', () => {
    const result = parseCallbackUrl('http://127.0.0.1/oauth/callback?code=abc&state=xyz');
    assert.deepEqual(result, { code: 'abc', state: 'xyz' });
  });

  it('throws the OAuth error from the redirect', () => {
    assert.throws(
      () => parseCallbackUrl('http://127.0.0.1/cb?error=access_denied&error_description=nope'),
      /access_denied - nope/
    );
  });

  it('throws when there is no code', () => {
    assert.throws(() => parseCallbackUrl('http://127.0.0.1/cb?state=x'), /No authorization code/);
  });
});

describe('runLogin (end to end against a fake identity server)', () => {
  let tokenServer: Server;
  let tokenUrl: string;
  let lastTokenRequest: URLSearchParams | undefined;
  let lastDpopHeader: string | undefined;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'parasut-login-'));
    tokenServer = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        lastTokenRequest = new URLSearchParams(raw);
        lastDpopHeader = req.headers['dpop'] as string | undefined;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 7200,
            token_type: 'bearer',
          })
        );
      });
    });
    await new Promise<void>((resolve) => tokenServer.listen(0, '127.0.0.1', resolve));
    tokenUrl = `http://127.0.0.1:${(tokenServer.address() as AddressInfo).port}/token`;
  });

  afterEach(async () => {
    await new Promise((resolve) => tokenServer.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  it('completes the PKCE flow and saves the tokens', async () => {
    // Pick a free port for the loopback redirect
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    const tokenFile = join(dir, 'token.json');
    let challenge: string | null = null;

    await runLogin({
      clientId: 'public-id',
      redirectUri: `http://127.0.0.1:${port}/oauth/callback`,
      authorizeUrl: 'https://id.example.com/auth',
      tokenUrl,
      tokenFile,
      manual: false,
      dpopKey: new FileDpopKey(join(dir, 'dpop-key.pem')),
      // Plays the role of the browser + identity server: approve and redirect back
      openBrowser: (url) => {
        const auth = new URL(url);
        challenge = auth.searchParams.get('code_challenge');
        const redirect = new URL(auth.searchParams.get('redirect_uri')!);
        redirect.searchParams.set('code', 'the-code');
        redirect.searchParams.set('state', auth.searchParams.get('state')!);
        void fetch(redirect);
      },
    });

    assert.ok(lastTokenRequest);
    assert.equal(lastTokenRequest.get('grant_type'), 'authorization_code');
    assert.equal(lastTokenRequest.get('code'), 'the-code');
    assert.equal(lastTokenRequest.has('client_secret'), false);

    // The verifier sent to the token endpoint must hash to the challenge sent to the browser
    const verifier = lastTokenRequest.get('code_verifier')!;
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge);

    // The code exchange carries a DPoP proof for the token endpoint
    assert.ok(lastDpopHeader);
    const proof = JSON.parse(Buffer.from(lastDpopHeader.split('.')[1]!, 'base64url').toString());
    assert.equal(proof.htm, 'POST');
    assert.equal(proof.htu, tokenUrl);

    const saved = JSON.parse(await readFile(tokenFile, 'utf8'));
    assert.equal(saved.accessToken, 'access-1');
    assert.equal(saved.refreshToken, 'refresh-1');
  });
});
