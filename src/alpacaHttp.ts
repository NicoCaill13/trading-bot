import config from './config';

export const ALPACA_TIMEOUT_MS = 30_000;

const MAX_ATTEMPTS = 8;
const MIN_REQUEST_INTERVAL_MS = 340;
const MAX_BACKOFF_MS = 30_000;

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

let nextRequestAt = 0;

async function throttle(): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, nextRequestAt - now);
  nextRequestAt = Math.max(now, nextRequestAt) + MIN_REQUEST_INTERVAL_MS;
  if (wait > 0) await sleep(wait);
}

export function alpacaAuthHeaders(): Record<string, string> {
  return {
    'APCA-API-KEY-ID': config.alpaca.keyId,
    'APCA-API-SECRET-KEY': config.alpaca.secretKey,
  };
}

/**
 * Throttled GET against Alpaca. Network errors, timeouts, 429 and 5xx are
 * retried; any other HTTP error throws at once.
 */
export async function getAlpacaJson(url: string): Promise<unknown> {
  let backoffMs = 1_000;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await throttle();
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        headers: alpacaAuthHeaders(),
        signal: AbortSignal.timeout(ALPACA_TIMEOUT_MS),
      });
      text = await res.text();
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) throw err;
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      continue;
    }

    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoffMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as unknown;
  }

  throw new Error(`gave up after ${MAX_ATTEMPTS} attempts: ${url}`);
}
