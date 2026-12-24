import { MCP_SERVER_ID } from './mcpConfig';
import type { McpClientLinkState } from './types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stableEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => stableEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    return (
      keysA.length === keysB.length &&
      keysA.every((key, index) => key === keysB[index] && stableEqual(a[key], b[key]))
    );
  }
  return false;
}

function stripBom(raw: string): string {
  return raw.replace(/^\uFEFF/, '');
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw || !stripBom(raw).trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch {
    throw new Error(
      '기존 설정 파일의 JSON 문법을 해석할 수 없습니다(주석 또는 문법 오류). 기존 설정 보호를 위해 덮어쓰지 않았습니다.',
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error('기존 설정 파일의 최상위 형식이 JSON 객체가 아닙니다.');
  }
  return parsed;
}

export function inspectJsonMcpConfig(
  raw: string | undefined,
  expectedEntry: Record<string, unknown> | undefined,
): { state: McpClientLinkState; error?: string } {
  if (!raw || !raw.trim()) return { state: 'not-connected' };
  let root: Record<string, unknown>;
  try {
    root = parseJsonObject(raw);
  } catch (error) {
    return {
      state: 'invalid-file',
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const servers = root.mcpServers;
  if (servers !== undefined && !isPlainObject(servers)) {
    return {
      state: 'invalid-file',
      error: '기존 설정 파일의 mcpServers 항목 형식이 올바르지 않습니다.',
    };
  }
  const current = servers?.[MCP_SERVER_ID];
  if (!current) return { state: 'not-connected' };
  if (!expectedEntry) return { state: 'outdated' };
  return { state: stableEqual(current, expectedEntry) ? 'connected' : 'outdated' };
}

export function mergeJsonMcpConfig(
  raw: string | undefined,
  entry: Record<string, unknown>,
): string {
  const root = parseJsonObject(raw);
  const existingServers = root.mcpServers;
  if (existingServers !== undefined && !isPlainObject(existingServers)) {
    throw new Error('기존 설정 파일의 mcpServers 항목 형식이 올바르지 않아 덮어쓰지 않았습니다.');
  }
  const next = {
    ...root,
    mcpServers: {
      ...(existingServers ?? {}),
      [MCP_SERVER_ID]: entry,
    },
  };
  return `${JSON.stringify(next, null, 2)}\n`;
}

export function removeJsonMcpConfig(raw: string): { changed: boolean; content: string } {
  const root = parseJsonObject(raw);
  const existingServers = root.mcpServers;
  if (!isPlainObject(existingServers) || !(MCP_SERVER_ID in existingServers)) {
    return { changed: false, content: raw };
  }
  const nextServers = { ...existingServers };
  delete nextServers[MCP_SERVER_ID];
  const next = { ...root, mcpServers: nextServers };
  return { changed: true, content: `${JSON.stringify(next, null, 2)}\n` };
}

const CODEX_HEADER_RE = /^\s*\[mcp_servers\.(?:nai-rice|"nai-rice"|'nai-rice')\]\s*(?:#.*)?$/;
const ANY_TABLE_HEADER_RE = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;

function findCodexSectionBounds(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((line) => CODEX_HEADER_RE.test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (ANY_TABLE_HEADER_RE.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

export function inspectCodexToml(
  raw: string | undefined,
  expectedUrl: string,
  expectedAuth: string | undefined,
): { state: McpClientLinkState } {
  if (!raw || !stripBom(raw).trim()) return { state: 'not-connected' };
  const lines = stripBom(raw).replace(/\r\n/g, '\n').split('\n');
  const bounds = findCodexSectionBounds(lines);
  if (!bounds) return { state: 'not-connected' };
  if (!expectedAuth) return { state: 'outdated' };
  const section = lines.slice(bounds.start + 1, bounds.end).join('\n');
  const hasUrl = section.includes(`"${expectedUrl}"`);
  const hasAuth = section.includes(`"${expectedAuth}"`);
  return { state: hasUrl && hasAuth ? 'connected' : 'outdated' };
}

export function mergeCodexToml(raw: string | undefined, block: string): string {
  const normalized = stripBom(raw ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return `${block}\n`;
  const lines = normalized.split('\n');
  const bounds = findCodexSectionBounds(lines);
  if (bounds) {
    const before = lines.slice(0, bounds.start);
    const after = lines.slice(bounds.end);
    const merged = [...before, ...block.split('\n'), ...(after.length ? ['', ...after] : [])]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd();
    return `${merged}\n`;
  }
  return `${normalized.trimEnd()}\n\n${block}\n`;
}

export function removeCodexToml(raw: string): { changed: boolean; content: string } {
  const normalized = stripBom(raw).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const bounds = findCodexSectionBounds(lines);
  if (!bounds) return { changed: false, content: raw };
  const remaining = [...lines.slice(0, bounds.start), ...lines.slice(bounds.end)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { changed: true, content: remaining ? `${remaining}\n` : '' };
}
