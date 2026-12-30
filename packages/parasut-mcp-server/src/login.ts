/**
 * `parasut-mcp login`
 *
 * One-time interactive sign-in for clients registered on the new Paraşüt
 * developer portal. These clients use the Authorization Code flow with PKCE
 * and, when registered as "public", have no client secret.
 *
 * Steps:
 * 1. Generate a PKCE verifier/challenge and a random `state`.
 * 2. Open the Paraşüt sign-in page in the browser.
 * 3. Catch the redirect on the loopback address (http://127.0.0.1/...).
 *    If the port cannot be opened, fall back to pasting the redirected URL.
 * 4. Exchange the code (+ verifier) for tokens and save them to the token file.
 *
 * Afterwards the MCP server reads the token file and refreshes it on its own.
 */

import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  AuthCodeManager,
  dpopKeyThumbprint,
  FileTokenStorage,
  type DpopKey,
  generatePkcePair,
  PARASUT_ID_AUTHORIZE_URL,
  PARASUT_ID_TOKEN_URL,
} from '@yigitkonur/parasut-node-sdk';

import { resolveDpopKey } from './dpop.js';

const DEFAULT_REDIRECT_URI = 'http://127.0.0.1/oauth/callback';
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface LoginOptions {
  clientId: string;
  clientSecret?: string | undefined;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  tokenFile: string;
  scope?: string | undefined;
  manual: boolean;
  /** Key for DPoP proofs; public clients need one (see dpop.ts) */
  dpopKey?: DpopKey | undefined;
  /** Overrides how the sign-in URL is opened (used by tests) */
  openBrowser?: ((url: string) => void) | undefined;
}

export function loadLoginOptions(argv: string[] = process.argv.slice(3)): LoginOptions {
  const clientId = process.env['PARASUT_CLIENT_ID'];
  if (!clientId) {
    throw new Error('PARASUT_CLIENT_ID is required for login');
  }

  return {
    clientId,
    clientSecret: process.env['PARASUT_CLIENT_SECRET'] || undefined,
    redirectUri: process.env['PARASUT_REDIRECT_URI'] || DEFAULT_REDIRECT_URI,
    authorizeUrl: process.env['PARASUT_AUTHORIZE_URL'] || PARASUT_ID_AUTHORIZE_URL,
    tokenUrl: process.env['PARASUT_TOKEN_URL'] || PARASUT_ID_TOKEN_URL,
    tokenFile:
      process.env['PARASUT_TOKEN_FILE'] || join(homedir(), '.parasut-mcp', 'token.json'),
    scope: process.env['PARASUT_SCOPE'] || undefined,
    manual: argv.includes('--manual'),
    dpopKey: resolveDpopKey(),
  };
}

export interface CallbackResult {
  code: string;
  state: string | null;
}

/**
 * Reads `code` and `state` from a redirect URL, or throws the OAuth error it carries.
 */
export function parseCallbackUrl(rawUrl: string, base = 'http://127.0.0.1'): CallbackResult {
  const url = new URL(rawUrl.trim(), base);
  const error = url.searchParams.get('error');
  if (error) {
    const description = url.searchParams.get('error_description');
    throw new Error(`Authorization failed: ${error}${description ? ` - ${description}` : ''}`);
  }
  const code = url.searchParams.get('code');
  if (!code) {
    throw new Error('No authorization code found in the redirect URL');
  }
  return { code, state: url.searchParams.get('state') };
}

function openBrowser(url: string): void {
  try {
    // Arguments are passed without a shell, so '&' in the URL is safe
    const [cmd, args] =
      process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : process.platform === 'darwin'
          ? ['open', [url]]
          : ['xdg-open', [url]];
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Opening the browser is a convenience; the URL is printed anyway
  }
}

function waitForCallback(redirectUri: string): Promise<{ server: Server; result: Promise<CallbackResult> }> {
  const redirect = new URL(redirectUri);
  const port = redirect.port ? Number(redirect.port) : 80;

  return new Promise((resolveListen, rejectListen) => {
    let settle: { resolve: (r: CallbackResult) => void; reject: (e: Error) => void };
    const result = new Promise<CallbackResult>((resolve, reject) => {
      settle = { resolve, reject };
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', redirect.origin);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      try {
        const parsed = parseCallbackUrl(url.toString());
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>Paraşüt sign-in complete</h1><p>You can close this window.</p>');
        settle.resolve(parsed);
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end((error as Error).message);
        settle.reject(error as Error);
      }
    });

    server.once('error', rejectListen);
    server.listen(port, redirect.hostname, () => resolveListen({ server, result }));
  });
}

async function askForRedirectUrl(): Promise<CallbackResult> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      '\nAfter signing in, the browser is sent to a page that may fail to load.\n' +
        'Copy the full address from the address bar and paste it here:\n> '
    );
    return parseCallbackUrl(answer);
  } finally {
    rl.close();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for sign-in')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export async function runLogin(options: LoginOptions = loadLoginOptions()): Promise<void> {
  const pkce = generatePkcePair();
  const state = randomBytes(16).toString('base64url');
  const storage = new FileTokenStorage(options.tokenFile);

  const manager = new AuthCodeManager({
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: options.authorizeUrl,
    tokenUrl: options.tokenUrl,
    scope: options.scope,
    storage,
    dpopKey: options.dpopKey,
  });

  const authUrl = manager.getAuthorizationUrl(state, pkce.codeChallenge);

  let server: Server | undefined;
  let pending: Promise<CallbackResult>;

  if (options.manual) {
    pending = Promise.resolve().then(askForRedirectUrl);
  } else {
    try {
      const listening = await waitForCallback(options.redirectUri);
      server = listening.server;
      pending = withTimeout(listening.result, LOGIN_TIMEOUT_MS);
    } catch (error) {
      console.log(
        `Could not listen on ${options.redirectUri} (${(error as Error).message}). Switching to manual mode.`
      );
      pending = Promise.resolve().then(askForRedirectUrl);
    }
  }

  console.log('Open this URL to sign in to Paraşüt (a browser window should open):\n');
  console.log(authUrl);
  (options.openBrowser ?? openBrowser)(authUrl);

  let callback: CallbackResult;
  try {
    callback = await pending;
  } finally {
    server?.close();
  }

  // `state` protects against a redirect that was not started by this login
  if (callback.state !== state) {
    throw new Error('State mismatch: the redirect did not come from this login attempt');
  }

  await manager.exchangeCode(callback.code, pkce.codeVerifier);
  if (options.dpopKey) {
    console.log(`\nRefresh token is bound to the ${options.dpopKey.kind} DPoP key (thumbprint ${await dpopKeyThumbprint(options.dpopKey)}).`);
    console.log('Keep this key: without it the refresh token cannot be used and you must sign in again.');
  }

  console.log(`\nSigned in. Tokens saved to: ${options.tokenFile}`);
  console.log('\nAdd these to your MCP server environment:');
  console.log(`  PARASUT_CLIENT_ID=${options.clientId}`);
  console.log(`  PARASUT_TOKEN_URL=${options.tokenUrl}`);
  console.log(`  PARASUT_TOKEN_FILE=${options.tokenFile}`);
  console.log('  PARASUT_COMPANY_ID=<your company id>');
}
