export type DockerWorkspaceMode = 'shared' | 'isolated' | 'custom';
export type DockerNetworkMode = 'tailscale' | 'proxy';
export type DockerAuthMode = 'tailscale' | 'password' | 'proxy';

export type DockerConfig = {
  networkMode: DockerNetworkMode;
  workspaceMode: DockerWorkspaceMode;
  /** `custom` 모드에서 선택한 절대 경로. */
  customWorkspaceDir: string;
  hostname: string;
  /** 저장된 Tailscale Auth Key 유무(원문은 렌더러로 보내지 않는다). */
  hasAuthKey: boolean;
  authKeyPreview: string;
  authMode: DockerAuthMode;
  webAgent?: boolean;
  /** `tailscale`·`proxy` 인증 모드에서 허용할 특정 사용자(선택). */
  allowedUser: string;
  /** 자체 리버스 프록시 모드에서 호스트 `127.0.0.1`에 바인딩할 포트. */
  proxyPort: number;
  /** `proxy` 인증 모드에서 프록시가 주입하는 사용자 헤더 이름(예: `Remote-User`). */
  proxyUserHeader: string;
  extraArgs: string;
};

export type DockerConfigSaveInput = {
  networkMode: DockerNetworkMode;
  workspaceMode: DockerWorkspaceMode;
  customWorkspaceDir?: string;
  hostname?: string;
  /** undefined: 기존 키 유지, '': 저장된 키 제거, 비어 있지 않은 문자열: 새 키 저장 */
  authKey?: string;
  authMode: DockerAuthMode;
  webAgent?: boolean;
  allowedUser?: string;
  proxyPort?: number;
  proxyUserHeader?: string;
  extraArgs?: string;
};

export type DockerOperationKind = 'start' | 'stop' | 'rebuild' | 'sync';

export type DockerTailscaleState =
  'unknown' | 'running' | 'needs-login' | 'needs-approval' | 'starting';

export type DockerStatus = {
  dockerInstalled: boolean;
  daemonRunning: boolean;
  dockerError?: string;
  /** 포터블 실행 파일이 닫혀도 유지되는 영구 Docker 폴더(`%APPDATA%\NAI RICE\docker`). */
  dockerDir: string;
  appWorkspaceDir: string;
  resolvedWorkspaceDir: string;
  /** Docker가 현재 데스크톱 앱과 같은 작업 폴더를 쓰는지 여부. */
  sharesWorkspace: boolean;
  bundleAvailable: boolean;
  bundleMissingReason?: string;
  appVersion: string;
  syncedVersion?: string;
  builtVersion?: string;
  builtAt?: string;
  /** 앱 번들이 마지막 Docker 빌드와 달라 업데이트 빌드가 필요한지 여부. */
  needsRebuild: boolean;
  /** Docker 상태 폴더에 웹 접속 비밀번호(auth.json)가 저장되어 있는지 여부. */
  hasWebPassword: boolean;
  configured: boolean;
  running: boolean;
  tailscaleRunning: boolean;
  tailscaleState: DockerTailscaleState;
  tailscaleUrl?: string;
  /** 자체 리버스 프록시 모드일 때 프록시가 연결할 로컬 주소(`http://127.0.0.1:<port>`). */
  proxyUrl?: string;
  busyOperation?: DockerOperationKind;
  config: DockerConfig;
  logs: string[];
};

export type DockerActionResult = {
  status: DockerStatus;
  message: string;
};

export type DockerExportShortcutsResult = {
  directory: string;
  files: string[];
} | null;

export type DockerApi = {
  dockerStatus: () => Promise<DockerStatus>;
  dockerSaveConfig: (input: DockerConfigSaveInput) => Promise<DockerStatus>;
  dockerPickWorkspaceDir: () => Promise<string | null>;
  dockerSyncBundle: () => Promise<DockerActionResult>;
  dockerStart: (options?: { quitAfterStart?: boolean }) => Promise<DockerActionResult>;
  dockerStop: () => Promise<DockerActionResult>;
  dockerRebuild: (options?: { quitAfterStart?: boolean }) => Promise<DockerActionResult>;
  dockerResetWebPassword: () => Promise<DockerActionResult>;
  dockerOpenFolder: () => Promise<void>;
  dockerOpenUrl: (url: string) => Promise<void>;
  dockerExportShortcuts: (target: 'desktop' | 'pick') => Promise<DockerExportShortcutsResult>;
  onDockerStatus: (listener: (status: DockerStatus) => void) => () => void;
};
