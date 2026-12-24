import { MCP_CLIENTS, type McpClientKind, type McpConfigSnippet } from './types';

export const MCP_SERVER_ID = 'nai-rice';

export function mcpEndpointUrl(port: number, host = '127.0.0.1'): string {
  return `http://${host}:${port}/mcp`;
}

export function maskMcpToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}…`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * JSON 기반 클라이언트의 `mcpServers["nai-rice"]`에 기록할 정확한 항목 객체.
 * - Antigravity / Cursor: `{ url, headers }`
 * - Gemini CLI: `{ httpUrl, headers }` (`url`은 레거시 SSE로 취급됨)
 * - Claude Code (`~/.claude.json`): `{ type: "http", url, headers }`
 * - Claude Desktop: `npx -y mcp-remote` 브리지
 */
export function buildMcpJsonEntry(
  client: Exclude<McpClientKind, 'codex'>,
  port: number,
  token: string,
  host = '127.0.0.1',
): Record<string, unknown> {
  const url = mcpEndpointUrl(port, host);
  const auth = `Bearer ${token}`;

  if (client === 'claude-desktop') {
    return {
      command: 'npx',
      args: ['-y', 'mcp-remote', url, '--header', `Authorization:${auth}`],
    };
  }
  if (client === 'claude-code') {
    return {
      type: 'http',
      url,
      headers: { Authorization: auth },
    };
  }
  if (client === 'gemini-cli') {
    return {
      httpUrl: url,
      headers: { Authorization: auth },
    };
  }
  return {
    url,
    headers: { Authorization: auth },
  };
}

export function buildCodexTomlBlock(port: number, token: string, host = '127.0.0.1'): string {
  const url = mcpEndpointUrl(port, host);
  const auth = `Bearer ${token}`;
  return [
    `[mcp_servers.${MCP_SERVER_ID}]`,
    `url = "${url}"`,
    `http_headers = { Authorization = "${auth}" }`,
  ].join('\n');
}

export function buildMcpConfigSnippet(
  client: McpClientKind,
  port: number,
  token: string,
  host = '127.0.0.1',
): McpConfigSnippet {
  const info = MCP_CLIENTS.find((item) => item.id === client) ?? MCP_CLIENTS[0];
  const url = mcpEndpointUrl(port, host);
  const auth = `Bearer ${token}`;

  if (client === 'claude-code') {
    return {
      client,
      label: info.label,
      filename: `${info.filename} 또는 CLI 명령`,
      format: 'command',
      content: `claude mcp add --transport http ${MCP_SERVER_ID} ${url} --header "Authorization: ${auth}"`,
    };
  }

  if (client === 'codex') {
    return {
      client,
      label: info.label,
      filename: info.filename,
      format: 'toml',
      content: buildCodexTomlBlock(port, token, host),
    };
  }

  const json = {
    mcpServers: {
      [MCP_SERVER_ID]: buildMcpJsonEntry(client, port, token, host),
    },
  };
  return {
    client,
    label: info.label,
    filename: info.filename,
    format: 'json',
    content: JSON.stringify(json, null, 2),
  };
}
