import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { parseIntEnv, parseStringEnv } from '../src/env';
import { createLogger } from '../src/logger';
import {
  writeSecretJsonAtomic,
  type TradingViewOAuthCredentials,
} from '../src/tradingViewSync';
import { escapeHtml, toErrorMessage } from '../src/utils';

const log = createLogger('TV_AUTH');
const AUTH_TIMEOUT_MS = 5 * 60_000;

interface OAuthMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
}

interface DynamicClientRegistration {
  clientId: string;
  clientSecret?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function base64Url(buffer: Buffer): string {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(
    crypto.createHash('sha256').update(verifier, 'ascii').digest(),
  );
  return { verifier, challenge };
}

function parseCliArgs(argv: readonly string[]): { port: number; openBrowser: boolean } {
  let port = parseIntEnv('TV_AUTH_PORT', 8788);
  let openBrowser = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-browser') {
      openBrowser = false;
    } else if (arg === '--port') {
      const rawPort = argv[i + 1];
      const parsed = rawPort !== undefined ? parseInt(rawPort, 10) : NaN;
      if (!Number.isFinite(parsed) || parsed < 1024 || parsed > 65535) {
        throw new Error('[TV_AUTH] --port must be an integer between 1024 and 65535');
      }
      port = parsed;
      i++;
    }
  }

  return { port, openBrowser };
}

async function discoverOAuthMetadata(issuer: string): Promise<OAuthMetadata> {
  const base = issuer.replace(/\/+$/, '');
  const fallback: OAuthMetadata = {
    authorizationEndpoint: `${base}/mcp/oauth/authorize`,
    tokenEndpoint: `${base}/mcp/oauth/token`,
    registrationEndpoint: `${base}/mcp/oauth/register`,
  };

  try {
    const res = await fetch(`${base}/.well-known/oauth-authorization-server`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return fallback;
    const raw = (await res.json()) as unknown;
    if (!isRecord(raw)) return fallback;
    return {
      authorizationEndpoint:
        typeof raw.authorization_endpoint === 'string'
          ? raw.authorization_endpoint
          : fallback.authorizationEndpoint,
      tokenEndpoint:
        typeof raw.token_endpoint === 'string'
          ? raw.token_endpoint
          : fallback.tokenEndpoint,
      registrationEndpoint:
        typeof raw.registration_endpoint === 'string'
          ? raw.registration_endpoint
          : fallback.registrationEndpoint,
    };
  } catch {
    return fallback;
  }
}

async function registerClient(
  registrationEndpoint: string,
  redirectUri: string,
): Promise<DynamicClientRegistration> {
  const res = await fetch(registrationEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_name: 'Trading Bot Study Radar',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });

  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(
      `Dynamic client registration failed (HTTP ${res.status}): ${bodyText.slice(0, 240)}`,
    );
  }

  const parsed = JSON.parse(bodyText) as unknown;
  if (!isRecord(parsed) || typeof parsed.client_id !== 'string') {
    throw new Error('Dynamic client registration response missing client_id');
  }

  return {
    clientId: parsed.client_id,
    clientSecret:
      typeof parsed.client_secret === 'string' && parsed.client_secret !== ''
        ? parsed.client_secret
        : undefined,
  };
}

function tryOpenBrowser(targetUrl: string): void {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'linux'
        ? 'xdg-open'
        : null;
  if (cmd === null) return;

  execFile(cmd, [targetUrl], err => {
    if (err !== null) {
      log.info('Could not open default browser automatically — copy the URL printed above');
    }
  });
}

function waitForAuthorizationCode(
  port: number,
  expectedState: string,
  onReady: () => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      server.close();
      reject(new Error('Timed out waiting for TradingView OAuth callback (5 min)'));
    }, AUTH_TIMEOUT_MS);

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const oauthError = reqUrl.searchParams.get('error');
      const oauthErrorDesc = reqUrl.searchParams.get('error_description');
      const code = reqUrl.searchParams.get('code');
      const returnedState = reqUrl.searchParams.get('state');

      const finishWithError = (message: string): void => {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html><body style="font-family:sans-serif;padding:2rem"><h2>TradingView OAuth failed</h2><p>${escapeHtml(message)}</p></body></html>`,
        );
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        server.close();
        reject(new Error(message));
      };

      if (returnedState !== expectedState) {
        finishWithError('OAuth state mismatch');
        return;
      }
      if (oauthError !== null) {
        finishWithError(`OAuth error: ${oauthError} ${oauthErrorDesc ?? ''}`.trim());
        return;
      }
      if (code === null || code.trim() === '') {
        finishWithError('Missing authorization code in callback');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><body style="font-family:sans-serif;padding:2rem"><h2>TradingView OAuth connected</h2><p>Credentials saved locally. You can close this window.</p></body></html>',
      );

      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      resolve(code.trim());
    });

    server.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    server.listen(port, '127.0.0.1', onReady);
  });
}

async function exchangeCodeForTokens(params: {
  tokenEndpoint: string;
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
  codeVerifier: string;
  mcpUrl: string;
  issuer: string;
}): Promise<TradingViewOAuthCredentials> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
    resource: params.mcpUrl,
  });
  if (params.clientSecret !== undefined) {
    form.set('client_secret', params.clientSecret);
  }

  const res = await fetch(params.tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
  });

  const rawBody = await res.text();
  if (!res.ok) {
    throw new Error(
      `Token exchange failed (HTTP ${res.status}): ${rawBody.slice(0, 240)}`,
    );
  }

  const parsed = JSON.parse(rawBody) as unknown;
  if (
    !isRecord(parsed) ||
    typeof parsed.access_token !== 'string' ||
    typeof parsed.refresh_token !== 'string'
  ) {
    throw new Error('Token response missing access_token or refresh_token');
  }

  const expiresInSec =
    typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in)
      ? parsed.expires_in
      : 3600;
  const now = Date.now();

  return {
    issuer: params.issuer,
    mcpUrl: params.mcpUrl,
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    tokenEndpoint: params.tokenEndpoint,
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAtMs: now + expiresInSec * 1000,
    scope: typeof parsed.scope === 'string' ? parsed.scope : undefined,
    updatedAt: new Date(now).toISOString(),
  };
}

async function main(): Promise<void> {
  const { port, openBrowser } = parseCliArgs(process.argv.slice(2));
  const issuer = parseStringEnv('TV_OAUTH_ISSUER', 'https://www.tradingview.com');
  const mcpUrl = parseStringEnv('TV_MCP_URL', 'https://mcp.tradingview.com/mcp');
  const oauthPath = parseStringEnv('TV_OAUTH_PATH', './data/tv-oauth.json');
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  log.info(`Discovering OAuth metadata from ${issuer}...`);
  const metadata = await discoverOAuthMetadata(issuer);
  const client = await registerClient(metadata.registrationEndpoint, redirectUri);

  const { verifier, challenge } = createPkcePair();
  const state = base64Url(crypto.randomBytes(24));

  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:read mcp:tools',
    resource: mcpUrl,
    state,
  });
  const authUrl = `${metadata.authorizationEndpoint}?${authParams.toString()}`;

  const code = await waitForAuthorizationCode(port, state, () => {
    log.info(`Listening on ${redirectUri}`);
    log.info(`Open this URL to authorize TradingView:\n${authUrl}`);
    if (openBrowser) {
      tryOpenBrowser(authUrl);
    }
  });

  log.info('Authorization code received — exchanging for OAuth tokens...');
  const creds = await exchangeCodeForTokens({
    tokenEndpoint: metadata.tokenEndpoint,
    code,
    redirectUri,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    codeVerifier: verifier,
    mcpUrl,
    issuer,
  });

  const resolvedPath = path.resolve(oauthPath);
  await writeSecretJsonAtomic(resolvedPath, creds);
  log.info(`Saved TradingView OAuth credentials (mode 0600) to ${resolvedPath}`);
}

main().catch(err => {
  log.error(toErrorMessage(err));
  process.exitCode = 1;
});
