import type { Logger } from '../types';
import { isRecord } from '../utils';
import {
  fetchWithTimeout,
  refreshOAuthCredentials,
  type FetchLike,
  type TradingViewOAuthCredentials,
} from './oauth';

const MCP_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface McpContentItem {
  type?: string;
  text?: string;
}

interface McpCallToolResult {
  content?: McpContentItem[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function parseMcpHttpBody(
  rawText: string,
  contentType: string | null,
  expectedId: number,
): JsonRpcResponse {
  const isSse = (contentType ?? '').toLowerCase().includes('text/event-stream');
  const candidates: JsonRpcResponse[] = [];

  if (isSse) {
    const lines = rawText.split(/\r?\n/);
    let dataBuffer: string[] = [];
    const flush = (): void => {
      if (dataBuffer.length === 0) return;
      const joined = dataBuffer.join('\n').trim();
      dataBuffer = [];
      if (joined === '' || joined === '[DONE]') return;
      try {
        const parsed = JSON.parse(joined) as unknown;
        if (isRecord(parsed)) candidates.push(parsed as JsonRpcResponse);
      } catch {
        // Ignore non-JSON keepalive comments or partial diagnostics.
      }
    };
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataBuffer.push(line.slice(5).trimStart());
      } else if (line.trim() === '') {
        flush();
      }
    }
    flush();
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      throw new Error(`Invalid JSON-RPC response from MCP server: ${rawText.slice(0, 200)}`);
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (isRecord(item)) candidates.push(item as JsonRpcResponse);
      }
    } else if (isRecord(parsed)) {
      candidates.push(parsed as JsonRpcResponse);
    }
  }

  const exact = candidates.find(msg => msg.id === expectedId);
  if (exact !== undefined) return exact;
  const fallback = candidates.find(msg => msg.result !== undefined || msg.error !== undefined);
  if (fallback !== undefined) return fallback;
  throw new Error(`No JSON-RPC response matched request id=${expectedId}`);
}

function assertToolResultSucceeded(
  toolName: string,
  rawResult: unknown,
  log: Logger,
): string {
  if (!isRecord(rawResult)) return '';
  const toolResult = rawResult as McpCallToolResult;

  const textBlocks: string[] = [];
  if (Array.isArray(toolResult.content)) {
    for (const block of toolResult.content) {
      if (isRecord(block) && typeof block.text === 'string') {
        textBlocks.push(block.text);
      }
    }
  }
  const combinedText = textBlocks.join('\n').trim();

  for (const line of combinedText.split(/\r?\n/)) {
    if (line.startsWith('Note:')) {
      log.info(line);
    }
  }

  if (toolResult.isError === true) {
    throw new Error(`${toolName} failed: ${combinedText || 'MCP tool returned isError=true'}`);
  }

  const inspectObject = (obj: Record<string, unknown>): void => {
    if (obj.success === false || obj.compile_failed === true) {
      throw new Error(`${toolName} rejected payload: ${JSON.stringify(obj).slice(0, 300)}`);
    }
    if (typeof obj.error === 'string' && obj.error !== '') {
      throw new Error(`${toolName} error: ${obj.error}`);
    }
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      throw new Error(`${toolName} compile errors: ${JSON.stringify(obj.errors).slice(0, 300)}`);
    }
  };

  if (isRecord(toolResult.structuredContent)) {
    inspectObject(toolResult.structuredContent);
  }

  if (combinedText !== '') {
    const firstLine = combinedText.split(/\r?\n/)[0].trim();
    if (/^(watchlists api:|pine api:|alerts api:|error:)/i.test(firstLine)) {
      throw new Error(`${toolName} API error: ${firstLine}`);
    }
    if (firstLine.startsWith('{')) {
      try {
        const parsedFirst = JSON.parse(firstLine) as unknown;
        if (isRecord(parsedFirst)) inspectObject(parsedFirst);
      } catch {
        // Multi-line JSON block; try full text before any trailing Note line.
        const withoutNote = combinedText.split(/\r?\nNote:/)[0].trim();
        try {
          const parsedBody = JSON.parse(withoutNote) as unknown;
          if (isRecord(parsedBody)) inspectObject(parsedBody);
        } catch {
          // Plain-text informational message.
        }
      }
    }
  }

  return combinedText;
}

export class McpStreamableHttpSession {
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(
    private readonly mcpUrl: string,
    private creds: TradingViewOAuthCredentials,
    private readonly oauthPath: string,
    private readonly fetchFn: FetchLike,
    private readonly nowMs: () => number,
    private readonly timeoutMs: number,
    private readonly log: Logger,
  ) {}

  private async postRaw(payload: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.creds.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.sessionId !== null) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return fetchWithTimeout(
      this.fetchFn,
      this.mcpUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      this.timeoutMs,
    );
  }

  private async sendWithAuthRetry(payload: Record<string, unknown>): Promise<Response> {
    let res = await this.postRaw(payload);
    if (res.status === 401) {
      this.log.info('MCP returned 401 — refreshing TradingView OAuth token');
      this.creds = await refreshOAuthCredentials(
        this.creds,
        this.oauthPath,
        this.fetchFn,
        this.nowMs,
        this.timeoutMs,
      );
      res = await this.postRaw(payload);
    }
    return res;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    const initId = this.nextId++;
    const initRes = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      id: initId,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: 'trading-bot-study-radar',
          version: '1.0.0',
        },
      },
    });

    const initText = await initRes.text();
    if (!initRes.ok) {
      throw new Error(`MCP initialize failed (HTTP ${initRes.status}): ${initText.slice(0, 240)}`);
    }

    const returnedSession = initRes.headers.get('mcp-session-id');
    if (returnedSession !== null && returnedSession.trim() !== '') {
      this.sessionId = returnedSession.trim();
    }

    const rpcInit = parseMcpHttpBody(
      initText,
      initRes.headers.get('content-type'),
      initId,
    );
    if (rpcInit.error !== undefined) {
      throw new Error(`MCP initialize error: ${rpcInit.error.message ?? 'unknown'}`);
    }

    const notifRes = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    if (!notifRes.ok) {
      const notifBody = await notifRes.text();
      throw new Error(
        `MCP initialized notification failed (HTTP ${notifRes.status}): ${notifBody.slice(0, 200)}`,
      );
    }

    this.initialized = true;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureInitialized();
    const id = this.nextId++;
    const res = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
      },
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(
        `MCP tool ${name} failed (HTTP ${res.status}): ${rawText.slice(0, 240)}`,
      );
    }

    const rpc = parseMcpHttpBody(rawText, res.headers.get('content-type'), id);
    if (rpc.error !== undefined) {
      throw new Error(`MCP tool ${name} RPC error: ${rpc.error.message ?? 'unknown'}`);
    }

    return assertToolResultSucceeded(name, rpc.result, this.log);
  }
}
