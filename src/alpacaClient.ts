import { getAlpacaJson } from './alpacaHttp';
import config from './config';

export interface AlpacaAsset {
  symbol: string;
  tradable: boolean;
  /** Venue code from Alpaca (e.g. NYSE, NASDAQ, ARCA). */
  exchange: string;
  /** Issuer / product name — ETFs are `us_equity` and this is how we exclude them. */
  name: string;
  attributes?: string[];
}

async function getList(resource: string, params: Record<string, string>): Promise<unknown[]> {
  const query = new URLSearchParams(params).toString();
  const body = await getAlpacaJson(`${config.alpaca.baseUrl}/v2/${resource}?${query}`);
  if (!Array.isArray(body)) throw new Error(`[ALPACA] Unreadable ${resource} response`);
  return body;
}

/** The two read-only trading-API calls the radar needs. No order endpoint. */
const alpaca = {
  async getAssets(params: { status: string; asset_class: string }): Promise<AlpacaAsset[]> {
    return await getList('assets', params) as AlpacaAsset[];
  },
  async getCalendar(params: { start: string; end: string }): Promise<{ date: string }[]> {
    return await getList('calendar', params) as { date: string }[];
  },
};

export default alpaca;
