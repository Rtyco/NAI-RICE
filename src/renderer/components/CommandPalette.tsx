import { useEffect, useMemo, useRef, useState } from 'react';
import { isActive } from '../../core/jobs/JobLifecycle';
import { resolveProject } from '../../core/model/defaults';
import { appCapabilities, libraryApi, studioMode } from '../desktop';
import { openFind } from '../find';
import { clearProjectResults } from '../generationOps';
import { importFromPicker } from '../importers';
import {
  agentDrawerOpenOf,
  cycleLibraryList,
  cyclePromptPanel,
  cycleSidebar,
  setWorkspaceMode,
  toggleAgentDrawer,
  toggleFilmstrip,
  toggleFocusMode,
  toggleHistory,
  toggleTopBar,
  useLayout,
  workspaceModeOf,
} from '../layout';
import { startMcpServer, stopMcpServer, toggleMcpWorkspaceMode, useMcpStore } from '../mcpStore';
import { openRisuCardTab } from '../risuStore';
import { queueCommands } from '../queueSummary';
import { SECTIONS } from '../sections';
import {
  openEmotion,
  openFree,
  openLibrary,
  openProject,
  run,
  setSettingsOpen,
  useStore,
} from '../store';
import { closeCommandPalette, useCommandPalette } from './commandPaletteStore';
import { openDialog } from './dialogStack';
import { ExportDialog } from './ExportDialog';
import { Icon, type IconName } from './Icon';
import { NewProjectDialog } from './Sidebar';

type CommandItem = {
  id: string;
  group: string;
  label: string;
  detail?: string;
  shortcut?: string;
  keywords?: string;
  icon: IconName;
  run: () => void;
};

function matchesQuery(item: CommandItem, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack =
    `${item.label} ${item.group} ${item.detail ?? ''} ${item.keywords ?? ''} ${item.shortcut ?? ''}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function CommandPaletteHost() {
  const open = useCommandPalette((state) => state.open);
  return open ? <CommandPalette /> : null;
}

function CommandPalette() {
  const library = useStore((state) => state.library);
  const view = useStore((state) => state.view);
  const queue = useStore((state) => state.queue);
  const workspaceMode = useLayout(workspaceModeOf);
  const agentOpen = useLayout(agentDrawerOpenOf);
  const mcpRunning = useMcpStore((state) => state.status.running);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const currentProject =
    library && view.kind === 'project'
      ? library.projects.find((item) => item.id === view.projectId)
      : undefined;
  const resolved = library && currentProject ? resolveProject(library, currentProject) : undefined;

  const items = useMemo<CommandItem[]>(() => {
    const caps = appCapabilities();
    const studio = studioMode(caps);
    const list: CommandItem[] = [
      {
        id: 'new-project',
        group: '작업',
        label: '새 작업 만들기',
        shortcut: 'Ctrl+N',
        keywords: 'new project 생성',
        icon: 'plus',
        run: () => void openDialog((close) => <NewProjectDialog close={close} />),
      },
      ...(caps.agentAvailable
        ? ([
            {
              id: 'toggle-agent-drawer',
              group: 'AI',
              label: agentOpen ? 'AI 에이전트 닫기' : 'AI 에이전트 열기',
              shortcut: 'Ctrl+Shift+A',
              keywords: 'ai agent chat cline risu card 에이전트 채팅',
              icon: 'agent',
              run: toggleAgentDrawer,
            },
            {
              id: 'open-agent-settings',
              group: 'AI',
              label: 'AI 에이전트 설정 열기',
              keywords: 'ai agent api key ollama gemini claude 설정',
              icon: 'settings',
              run: () => setSettingsOpen(true, 'agent'),
            },
          ] satisfies CommandItem[])
        : []),
      ...(caps.dockerAvailable
        ? ([
            {
              id: 'open-docker-settings',
              group: '화면',
              label: '모바일 · Docker 설정 열기',
              keywords: 'docker tailscale mobile web server 원격 모바일 도커',
              icon: 'mobile',
              run: () => setSettingsOpen(true, 'docker'),
            },
          ] satisfies CommandItem[])
        : []),
      ...(caps.risuAvailable
        ? ([
            {
              id: 'open-risu-card-tab',
              group: 'AI',
              label: 'Risu 카드 워크스페이스 열기',
              keywords: 'risu charx card lorebook 에셋 캐릭터 카드 편집',
              icon: 'card',
              run: openRisuCardTab,
            },
          ] satisfies CommandItem[])
        : []),
      ...(studio
        ? ([
            {
              id: 'toggle-workspace-mode',
              group: '화면',
              label: workspaceMode === 'mcp' ? '일반 모드로 전환' : `${studio.label} 모드로 전환`,
              detail: !caps.mcpAvailable
                ? undefined
                : mcpRunning
                  ? 'MCP 서버 실행 중'
                  : 'MCP 서버 중지됨',
              shortcut: 'Ctrl+Shift+M',
              keywords: 'ai mcp normal workspace mode 전환',
              icon: studio.icon,
              run: () => void toggleMcpWorkspaceMode(),
            },
          ] satisfies CommandItem[])
        : []),
      ...(caps.mcpAvailable
        ? ([
            {
              id: 'mcp-server-toggle',
              group: 'MCP',
              label: mcpRunning ? '로컬 MCP 서버 중지' : '로컬 MCP 서버 시작',
              keywords: 'mcp server start stop agent',
              icon: mcpRunning ? 'pause' : 'play',
              run: () =>
                void (mcpRunning ? stopMcpServer() : startMcpServer(library?.settings.mcp.port)),
            },
          ] as CommandItem[])
        : []),
      {
        id: 'open-free',
        group: '화면',
        label: '자유 생성',
        keywords: 'free txt2img i2i 디렉터 툴',
        icon: 'sparkle',
        run: () => {
          setWorkspaceMode('normal');
          openFree();
        },
      },
      {
        id: 'import-file',
        group: '작업',
        label: '파일 가져오기',
        detail: 'NovelAI 이미지 · JSON · SD Studio',
        shortcut: 'Ctrl+O',
        keywords: 'import exif png webp backup',
        icon: 'export',
        run: () => void importFromPicker(),
      },
    ];

    if (currentProject && resolved) {
      list.push(
        {
          id: 'export-project',
          group: '현재 작업',
          label: '이미지 내보내기',
          detail: currentProject.name,
          shortcut: 'Ctrl+E',
          keywords: 'export resize crop metadata 리사이즈 크롭 메타데이터',
          icon: 'export',
          run: () => void openDialog((close) => <ExportDialog resolved={resolved} close={close} />),
        },
        {
          id: 'clear-non-favorites',
          group: '현재 작업',
          label: '대표 외 결과 삭제',
          detail: currentProject.name,
          keywords: '정리 휴지통 cleanup delete',
          icon: 'eraser',
          run: () => void clearProjectResults(currentProject.id),
        },
      );
    }

    const activeJobs = queue.jobs.filter((job) => isActive(job.status));
    const failedJobs = queue.jobs.filter(
      (job) => job.status === 'failed' || job.status === 'interrupted',
    );
    if (activeJobs.length) {
      list.push({
        id: 'queue-pause',
        group: '생성 큐',
        label: queue.paused ? '생성 큐 재개' : '생성 큐 일시 중지',
        detail: `대기·진행 ${activeJobs.length}개`,
        keywords: 'queue pause resume',
        icon: queue.paused ? 'resume' : 'pause',
        run: () => void (queue.paused ? queueCommands.resume() : queueCommands.pause()),
      });
    }
    if (failedJobs.length) {
      list.push({
        id: 'queue-retry',
        group: '생성 큐',
        label: '실패 작업 모두 재시도',
        detail: `${failedJobs.length}개`,
        keywords: 'retry failed',
        icon: 'refresh',
        run: () => void queueCommands.retryFailed(),
      });
    }

    list.push(
      {
        id: 'find',
        group: '편집',
        label: '프롬프트 찾기',
        shortcut: 'Ctrl+F',
        keywords: 'search prompt',
        icon: 'search',
        run: () => requestAnimationFrame(() => openFind(false)),
      },
      {
        id: 'replace',
        group: '편집',
        label: '프롬프트 찾아 바꾸기',
        shortcut: 'Ctrl+H',
        keywords: 'replace prompt',
        icon: 'edit',
        run: () => requestAnimationFrame(() => openFind(true)),
      },
      {
        id: 'focus-mode',
        group: '화면',
        label: '집중 모드 전환',
        shortcut: 'Tab',
        keywords: 'focus hide panels',
        icon: 'focus',
        run: toggleFocusMode,
      },
      {
        id: 'toggle-sidebar',
        group: '화면',
        label: '사이드바 표시/숨기기',
        shortcut: 'Ctrl+B',
        icon: 'sidebar',
        run: cycleSidebar,
      },
      {
        id: 'toggle-filmstrip',
        group: '화면',
        label: '이미지 목록 접기·펼치기',
        shortcut: 'F6',
        icon: 'filmstrip',
        run: toggleFilmstrip,
      },
      {
        id: 'toggle-left',
        group: '화면',
        label: '왼쪽 패널 표시/숨기기',
        shortcut: 'F7',
        icon: 'prompt',
        run: () => (view.kind === 'library' ? cycleLibraryList() : cyclePromptPanel()),
      },
      {
        id: 'toggle-history',
        group: '화면',
        label: '히스토리 접기·펼치기',
        shortcut: 'F8',
        icon: 'panel-right',
        run: toggleHistory,
      },
      {
        id: 'toggle-topbar',
        group: '화면',
        label: '설정 줄 접기·펼치기',
        shortcut: 'F9',
        icon: 'preset',
        run: toggleTopBar,
      },
      {
        id: 'settings-general',
        group: '설정',
        label: '프로그램 설정',
        shortcut: 'Ctrl+,',
        keywords: 'preferences options',
        icon: 'settings',
        run: () => setSettingsOpen(true),
      },
      {
        id: 'settings-account',
        group: '설정',
        label: 'NovelAI 계정 · 토큰 설정',
        keywords: 'token api account opus',
        icon: 'account',
        run: () => setSettingsOpen(true, 'account'),
      },
      ...(caps.mcpAvailable
        ? ([
            {
              id: 'settings-mcp',
              group: '설정',
              label: 'MCP 서버 설정',
              keywords: 'mcp port token safety ai agent',
              icon: 'mcp',
              run: () => setSettingsOpen(true, 'mcp'),
            },
          ] satisfies CommandItem[])
        : []),
      {
        id: 'settings-appearance',
        group: '설정',
        label: '화면 · 테마 설정',
        keywords: 'theme dark light font ui',
        icon: 'palette',
        run: () => setSettingsOpen(true, 'appearance'),
      },
      {
        id: 'settings-keys',
        group: '설정',
        label: '단축키 전체 보기',
        shortcut: 'F1',
        keywords: 'shortcuts keyboard help',
        icon: 'keyboard',
        run: () => setSettingsOpen(true, 'keys'),
      },
      ...(caps.canOpenFolders
        ? ([
            {
              id: 'open-workspace',
              group: '저장 공간',
              label: '작업 폴더 열기',
              keywords: 'folder explorer',
              icon: 'folder',
              run: () =>
                void run('폴더를 여는 중', () => libraryApi().openInExplorer({ kind: 'root' })),
            },
          ] as CommandItem[])
        : []),
    );

    for (const section of SECTIONS) {
      list.push({
        id: `lib-${section.id}`,
        group: '라이브러리',
        label: section.label,
        detail: section.role,
        shortcut: section.shortcut,
        icon: section.icon,
        run: () => {
          setWorkspaceMode('normal');
          openLibrary(section.id);
        },
      });
    }

    if (library) {
      for (const project of library.projects) {
        list.push({
          id: `project-${project.id}`,
          group: '작업 이동',
          label: project.name,
          detail: project.mode === 'reference' ? '인페인트' : '일반 생성',
          icon: 'project',
          run: () => {
            setWorkspaceMode('normal');
            openProject(project.id);
          },
        });
      }
      if (resolved?.emotionSet) {
        for (const emotion of resolved.emotionSet.emotions) {
          list.push({
            id: `scene-${emotion.id}`,
            group: `${currentProject!.name} · 씬`,
            label: emotion.name,
            detail: emotion.prompt.slice(0, 40) || undefined,
            icon: 'emotion',
            run: () => {
              setWorkspaceMode('normal');
              openEmotion(emotion.id);
            },
          });
        }
      }
    }

    return list;
  }, [
    agentOpen,
    currentProject,
    library,
    mcpRunning,
    queue.jobs,
    queue.paused,
    resolved,
    view.kind,
    workspaceMode,
  ]);

  const filtered = useMemo(() => items.filter((item) => matchesQuery(item, query)), [items, query]);
  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0;

  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [clampedActive, query]);

  const execute = (item: CommandItem) => {
    closeCommandPalette();
    item.run();
  };

  return (
    <div
      className="modal-backdrop command-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && closeCommandPalette()}
    >
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="빠른 실행"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            closeCommandPalette();
          } else if (event.key === 'ArrowDown' && filtered.length) {
            event.preventDefault();
            setActive((value) => (value + 1) % filtered.length);
          } else if (event.key === 'ArrowUp' && filtered.length) {
            event.preventDefault();
            setActive((value) => (value - 1 + filtered.length) % filtered.length);
          } else if (event.key === 'Enter' && filtered[clampedActive]) {
            event.preventDefault();
            execute(filtered[clampedActive]);
          }
        }}
      >
        <div className="command-input-row">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            value={query}
            placeholder="명령, 작업, 씬 검색…"
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div ref={listRef} className="command-list" role="listbox">
          {filtered.length ? (
            filtered.slice(0, 40).map((item, index) => (
              <button
                key={item.id}
                role="option"
                aria-selected={index === clampedActive}
                className={`command-item ${index === clampedActive ? 'active' : ''}`}
                onMouseMove={() => index !== clampedActive && setActive(index)}
                onClick={() => execute(item)}
              >
                <Icon name={item.icon} size={15} />
                <span className="command-item-text">
                  <b>{item.label}</b>
                  {item.detail && <small>{item.detail}</small>}
                </span>
                <span className="command-item-group">{item.group}</span>
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
            ))
          ) : (
            <p className="hint command-empty">일치하는 명령이나 항목이 없습니다.</p>
          )}
        </div>
      </div>
    </div>
  );
}
