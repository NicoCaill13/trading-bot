import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../utils';

export const TOKEN_EXPIRY_BUFFER_MS = 60_000;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TradingViewOAuthCredentials {
  issuer: string;
  mcpUrl: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpoint?: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope?: string;
  updatedAt: string;
}

export async function writeSecretJsonAtomic(
  filePath: string,
  payload: unknown,
): Promise<void> {
  const resolved = path.resolve(filePath);
  const tempPath = `${resolved}.${process.pid}.tmp`;
  try {
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.chmod(tempPath, 0o600);
    await fs.rename(tempPath, resolved);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function parseOAuthCredentials(raw: unknown): TradingViewOAuthCredentials | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.issuer !== 'string' ||
    typeof raw.mcpUrl !== 'string' ||
    typeof raw.clientId !== 'string' ||
    typeof raw.accessToken !== 'string' ||
    typeof raw.refreshToken !== 'string' ||
    typeof raw.expiresAtMs !== 'number'
  ) {
    return null;
  }
  return {
    issuer: raw.issuer,
    mcpUrl: raw.mcpUrl,
    clientId: raw.clientId,
    clientSecret: typeof raw.clientSecret === 'string' ? raw.clientSecret : undefined,
    tokenEndpoint: typeof raw.tokenEndpoint === 'string' ? raw.tokenEndpoint : undefined,
    accessToken: raw.accessToken,
    refreshToken: raw.refreshToken,
    expiresAtMs: raw.expiresAtMs,
    scope: typeof raw.scope === 'string' ? raw.scope : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
  };
}

export async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshOAuthCredentials(
  creds: TradingViewOAuthCredentials,
  oauthPath: string,
  fetchFn: FetchLike,
  nowMs: () => number,
  timeoutMs: number,
): Promise<TradingViewOAuthCredentials> {
  const tokenEndpoint =
    creds.tokenEndpoint ?? `${creds.issuer.replace(/\/+$/, '')}/mcp/oauth/token`;
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: creds.refreshToken,
    client_id: creds.clientId,
    resource: creds.mcpUrl,
  });
  if (creds.clientSecret !== undefined && creds.clientSecret !== '') {
    form.set('client_secret', creds.clientSecret);
  }

  const res = await fetchWithTimeout(
    fetchFn,
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    timeoutMs,
  );

  const rawBody = await res.text();
  if (!res.ok) {
    throw new Error(
      `OAuth token refresh failed (HTTP ${res.status}): ${rawBody.slice(0, 240)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    throw new Error('OAuth token refresh returned invalid JSON');
  }
  if (!isRecord(parsed) || typeof parsed.access_token !== 'string') {
    throw new Error('OAuth token refresh missing access_token');
  }

  const expiresInSec =
    typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in)
      ? parsed.expires_in
      : 3600;
  const now = nowMs();
  const nextCreds: TradingViewOAuthCredentials = {
    ...creds,
    accessToken: parsed.access_token,
    refreshToken:
      typeof parsed.refresh_token === 'string' && parsed.refresh_token !== ''
        ? parsed.refresh_token
        : creds.refreshToken,
    expiresAtMs: now + expiresInSec * 1000,
    scope: typeof parsed.scope === 'string' ? parsed.scope : creds.scope,
    updatedAt: new Date(now).toISOString(),
  };

  await writeSecretJsonAtomic(oauthPath, nextCreds);
  return nextCreds;
}
