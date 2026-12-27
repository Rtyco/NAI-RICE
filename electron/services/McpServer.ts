import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { buildMcpConfigSnippet, mcpEndpointUrl } from '../../src/core/ai/mcpConfig';
import type {
  McpClientKind,
  McpConfigSnippet,
  McpServerStatus,
  McpSettings,
} from '../../src/core/ai/types';
import type { AiKeyVault } from './AiKeyVault';
import type { AiTools } from './AiTools';

const MCP_HOST = '127.0.0.1';
const SUPPORTED_PROTOCOLS = ['2025-03-26', '2024-11-05'] as const;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
};

type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

export type McpServerDeps = {
  tools: AiTools;
  vault: Pick<AiKeyVault, 'getStatus' | 'ensureMcpToken' | 'readMcpToken' | 'regenerateMcpToken'>;
  getSettings: () => McpSettings;
  version: string;
  onStatusChanged?: (status: McpServerStatus) => void;
};

function safeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    request.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('요청 본문이 너무 큽니다.'), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(payload);
}

export class McpServer {
  private server?: Server;
  private boundPort?: number;
  private startedAt?: string;
  private lastRequestAt?: string;
  private requestCount = 0;
  private lastError?: string;
  private sessionId = randomUUID();

  constructor(private readonly deps: McpServerDeps) {}

  get running(): boolean {
    return Boolean(this.server?.listening);
  }

  get activePort(): number {
    return this.boundPort ?? this.deps.getSettings().port;
  }

  readToken(): Promise<string | undefined> {
    return this.deps.vault.readMcpToken();
  }

  ensureToken(): Promise<string> {
    return this.deps.vault.ensureMcpToken();
  }

  async status(): Promise<McpServerStatus> {
    const vault = await this.deps.vault.getStatus();
    const port = this.activePort;
    return {
      running: this.running,
      host: MCP_HOST,
      port,
      url: mcpEndpointUrl(port, MCP_HOST),
      tokenStored: vault.tokenStored,
      tokenUnreadable: vault.tokenUnreadable,
      tokenPreview: vault.tokenPreview,
      secureStorageAvailable: vault.secureStorageAvailable,
      ...(this.startedAt ? { startedAt: this.startedAt } : {}),
      ...(this.lastRequestAt ? { lastRequestAt: this.lastRequestAt } : {}),
      requestCount: this.requestCount,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  private async emitStatus(): Promise<McpServerStatus> {
    const current = await this.status();
    this.deps.onStatusChanged?.(current);
    return current;
  }

  async start(portOverride?: number): Promise<McpServerStatus> {
    const port = portOverride ?? this.deps.getSettings().port;
    if (this.running && this.boundPort === port) return this.status();
    if (this.running) await this.stop();

    await this.deps.vault.ensureMcpToken();
    this.lastError = undefined;
    this.sessionId = randomUUID();

    const server = createServer((request, response) => {
      void this.handleHttp(request, response);
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, MCP_HOST);
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const message =
        code === 'EADDRINUSE'
          ? `포트 ${port}이(가) 이미 사용 중입니다. 다른 포트를 지정하십시오.`
          : error instanceof Error
            ? error.message
            : String(error);
      this.lastError = message;
      await this.emitStatus();
      throw new Error(message);
    }

    const address = server.address();
    this.server = server;
    this.boundPort = typeof address === 'object' && address ? address.port : port;
    this.startedAt = new Date().toISOString();
    return this.emitStatus();
  }

  async stop(): Promise<McpServerStatus> {
    const server = this.server;
    this.server = undefined;
    this.boundPort = undefined;
    this.startedAt = undefined;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    return this.emitStatus();
  }

  async regenerateToken(): Promise<McpServerStatus> {
    await this.deps.vault.regenerateMcpToken();
    return this.emitStatus();
  }

  async configPreview(client: McpClientKind): Promise<McpConfigSnippet> {
    const vault = await this.deps.vault.getStatus();
    const masked = vault.tokenStored ? vault.tokenPreview : '<토큰_자동_생성>';
    return buildMcpConfigSnippet(client, this.activePort, masked, MCP_HOST);
  }

  async buildClientConfig(client: McpClientKind): Promise<McpConfigSnippet> {
    const token = await this.deps.vault.ensureMcpToken();
    return buildMcpConfigSnippet(client, this.activePort, token, MCP_HOST);
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin;
    if (typeof origin === 'string' && origin.trim().length > 0) {
      sendJson(response, 403, { error: '브라우저 교차 출처 요청은 허용되지 않습니다.' });
      return;
    }

    const pathname = new URL(request.url ?? '/', `http://${MCP_HOST}`).pathname;
    if (pathname !== '/mcp' && pathname !== '/mcp/') {
      sendJson(response, 404, { error: '경로를 찾을 수 없습니다. /mcp를 사용하십시오.' });
      return;
    }

    const expectedToken = await this.deps.vault.readMcpToken();
    const authHeader = request.headers.authorization;
    const match = typeof authHeader === 'string' ? /^Bearer\s+(.+)$/i.exec(authHeader) : null;
    if (!expectedToken || !match || !safeTokenMatch(match[1].trim(), expectedToken)) {
      sendJson(
        response,
        401,
        { error: '인증 토큰이 없거나 올바르지 않습니다.' },
        { 'WWW-Authenticate': 'Bearer' },
      );
      return;
    }

    if (request.method === 'DELETE') {
      response.writeHead(200, { 'Mcp-Session-Id': this.sessionId });
      response.end();
      return;
    }

    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'POST /mcp 요청만 지원합니다.' }, { Allow: 'POST, DELETE' });
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readBody(request);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 400;
      sendJson(response, status, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: error instanceof Error ? error.message : '요청을 읽지 못했습니다.',
        },
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(response, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'JSON 형식이 올바르지 않습니다.' },
      });
      return;
    }

    this.requestCount += 1;
    this.lastRequestAt = new Date().toISOString();
    void this.emitStatus();

    const batch = Array.isArray(parsed);
    const messages = (batch ? parsed : [parsed]) as JsonRpcRequest[];
    if (!messages.length) {
      sendJson(response, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: '빈 요청입니다.' },
      });
      return;
    }

    const responses: JsonRpcResponse[] = [];
    for (const message of messages) {
      const reply = await this.handleRpc(message);
      if (reply) responses.push(reply);
    }

    if (!responses.length) {
      response.writeHead(202, { 'Mcp-Session-Id': this.sessionId });
      response.end();
      return;
    }

    sendJson(response, 200, batch ? responses : responses[0], {
      'Mcp-Session-Id': this.sessionId,
    });
  }

  private async handleRpc(message: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: '올바른 JSON-RPC 2.0 요청이 아닙니다.' },
      };
    }

    const hasId = 'id' in message && message.id !== undefined;
    const id = hasId ? (message.id as string | number | null) : null;
    const method = typeof message.method === 'string' ? message.method : '';

    if (!hasId) return null;

    if (method === 'initialize') {
      const params = (message.params ?? {}) as { protocolVersion?: unknown };
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = (SUPPORTED_PROTOCOLS as readonly string[]).includes(requested)
        ? requested
        : SUPPORTED_PROTOCOLS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'nai-rice', version: this.deps.version },
          instructions:
            'NAI RICE local MCP server. Projects combine a Preset, Characters, and an EmotionSet (scenes). Respect Opus free limits (<=1024x1024, <=28 steps) unless disabled in settings.',
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: this.deps.tools.definitions() },
      };
    }

    if (method === 'tools/call') {
      const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof params.name !== 'string' || !params.name) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: '도구 이름(name)이 필요합니다.' },
        };
      }
      const output = await this.deps.tools.callTool(params.name, params.arguments);
      const content: Array<
        { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
      > = [{ type: 'text', text: JSON.stringify(output.data, null, 2) }];
      if (output.images?.length) {
        for (const image of output.images) {
          content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
        }
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content,
          ...(output.isError ? { isError: true } : {}),
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `지원하지 않는 메서드입니다: ${method}` },
    };
  }
}
