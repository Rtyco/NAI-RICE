import {
  DESKTOP_CAPABILITIES,
  type AccountApi,
  type AgentApi,
  type AppApi,
  type AppCapabilities,
  type DesktopApi,
  type DockerApi,
  type FileApi,
  type LibraryApi,
  type McpApi,
  type QueueApi,
  type RisuApi,
  type StorageApi,
} from '../shared/ipc';

/** 화면 코드가 어떤 기능에 기대는지 드러나도록 API를 기능별로 좁혀 준다. */
const desktop = (): DesktopApi => window.referenceDesk;

export const libraryApi = (): LibraryApi => desktop();
export const fileApi = (): FileApi => desktop();
export const accountApi = (): AccountApi => desktop();
export const queueApi = (): QueueApi => desktop();
export const storageApi = (): StorageApi => desktop();
export const appApi = (): AppApi => desktop();
export const mcpApi = (): McpApi => desktop();
export const agentApi = (): AgentApi => desktop();
export const risuApi = (): RisuApi => desktop();
export const dockerApi = (): DockerApi => desktop();
export const appCapabilities = (): AppCapabilities =>
  window.referenceDesk?.capabilities?.() ?? DESKTOP_CAPABILITIES;

export function studioMode(caps = appCapabilities()) {
  if (caps.mcpAvailable) return { label: 'AI · MCP', icon: 'mcp' } as const;
  if (caps.risuAvailable)
    return { label: caps.agentAvailable ? 'AI · 카드' : 'Risu 카드', icon: 'card' } as const;
  if (caps.agentAvailable) return { label: 'AI 에이전트', icon: 'agent' } as const;
  return undefined;
}
