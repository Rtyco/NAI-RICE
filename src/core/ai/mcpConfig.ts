import { MCP_CLIENTS, type McpClientKind, type McpConfigSnippet } from './types';

export function mcpEndpointUrl(port: number, host = '127.0.0.1'): string {
  return `http://${host}:${port}/mcp`;
}

export function maskMcpToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}…`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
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
      filename: info.filename,
      format: 'command',
      content: `claude mcp add --transport http nai-rice ${url} --header "Authorization: ${auth}"`,
    };
  }

  if (client === 'codex') {
    return {
      client,
      label: info.label,
      filename: info.filename,
      format: 'toml',
      content: [
        '[mcp_servers.nai-rice]',
        `url = "${url}"`,
        `http_headers = { Authorization = "${auth}" }`,
      ].join('\n'),
    };
  }

  if (client === 'claude-desktop') {
    const json = {
      mcpServers: {
        'nai-rice': {
          command: 'npx',
          args: ['-y', 'mcp-remote', url, '--header', `Authorization:${auth}`],
        },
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

  if (client === 'cursor') {
    const json = {
      mcpServers: {
        'nai-rice': {
          url,
          headers: { Authorization: auth },
        },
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

  const json = {
    mcpServers: {
      'nai-rice': {
        httpUrl: url,
        headers: { Authorization: auth },
      },
    },
  };
  return {
    client: 'antigravity',
    label: info.label,
    filename: info.filename,
    format: 'json',
    content: JSON.stringify(json, null, 2),
  };
}
