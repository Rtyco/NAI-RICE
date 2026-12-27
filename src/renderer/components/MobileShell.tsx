import { useEffect, useState } from 'react';
import { appCapabilities, studioMode } from '../desktop';
import {
  cycleLibraryList,
  cycleMcpTools,
  cyclePromptPanel,
  cycleRisuList,
  cycleSidebar,
  setPeek,
  setWorkspaceMode,
  toggleHistory,
  useLayout,
  workspaceModeOf,
} from '../layout';
import { enterMcpMode, useMcpStore } from '../mcpStore';
import { queueCommands, summarizeQueue } from '../queueSummary';
import { sectionInfo, SECTIONS } from '../sections';
import { openFree, openLibrary, useStore } from '../store';
import { Icon } from './Icon';
import { setConfigPopup, setPaletteSlot, setPanelPopup, usePaletteHost } from './paletteHost';
import { QueueJobs } from './QueueBar';

type SheetKind = 'config' | 'side' | 'queue' | 'library';

export function MobileShell() {
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const workspaceMode = useLayout(workspaceModeOf);
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);
  const view = useStore((state) => state.view);
  const library = useStore((state) => state.library);
  const queue = useStore((state) => state.queue);
  const mcpTab = useMcpStore((state) => state.activeTab);
  const hasPanel = usePaletteHost((state) => state.hiddenPanels > 0);
  const hasSlot = usePaletteHost((state) => state.slotUsers > 0);
  const hasConfig = usePaletteHost((state) => state.configUsers > 0);
  const configMissing = usePaletteHost((state) => state.configMissing);
  const [sheet, setSheet] = useState<SheetKind>();

  const activeSheet =
    (sheet === 'side' && !hasPanel) || (sheet === 'config' && !hasConfig) ? undefined : sheet;

  useEffect(() => {
    if (!isPhone) setSheet(undefined);
  }, [isPhone]);

  useEffect(() => {
    if (!activeSheet) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSheet]);

  if (!isPhone) return null;

  const caps = appCapabilities();
  const studio = studioMode(caps);
  const { active, current, failed, status, finished } = summarizeQueue(queue);
  const isNormal = workspaceMode === 'normal';
  const showPromptAndHistory = isNormal && (view.kind === 'project' || view.kind === 'free');
  const librarySection = isNormal && view.kind === 'library' ? sectionInfo(view.section) : null;
  const mcpListDock =
    workspaceMode === 'mcp'
      ? mcpTab === 'risu'
        ? {
            label: '카드 목록',
            icon: 'card' as const,
            active: peek === 'left' && peekPart === 'leftPanel',
            onClick: cycleRisuList,
          }
        : mcpTab === 'tools'
          ? {
              label: '도구 목록',
              icon: 'mcp' as const,
              active: peek === 'left' && peekPart === 'leftPanel',
              onClick: cycleMcpTools,
            }
          : mcpTab === 'console'
            ? {
                label: '인스펙터',
                icon: 'panel-right' as const,
                active: peek === 'right' && peekPart === 'history',
                onClick: toggleHistory,
              }
            : null
      : null;

  const showThumbDock = Boolean(
    hasConfig || showPromptAndHistory || hasPanel || hasSlot || librarySection || mcpListDock,
  );

  const toggleSheet = (kind: SheetKind) => {
    if (peek) setPeek();
    setSheet((cur) => (cur === kind ? undefined : kind));
  };

  const openProjectsTab = () => {
    setSheet(undefined);
    if (workspaceMode !== 'normal') setWorkspaceMode('normal');
    cycleSidebar();
  };

  const openFreeTab = () => {
    setSheet(undefined);
    if (peek) setPeek();
    setWorkspaceMode('normal');
    openFree();
  };

  const openMcpTab = () => {
    setSheet(undefined);
    if (peek) setPeek();
    void enterMcpMode();
  };

  const sectionCounts = library
    ? SECTIONS.map((section) => (library[section.id] as unknown[]).length)
    : SECTIONS.map(() => 0);

  return (
    <>
      {showThumbDock && (
        <div className="mobile-thumb-dock" role="toolbar" aria-label="빠른 조작">
          <div className="mobile-dock-tools">
            {librarySection && (
              <button
                type="button"
                className={`mobile-dock-btn ${peek === 'left' && peekPart === 'leftPanel' ? 'active' : ''}`}
                data-panel-toggle
                onClick={() => {
                  setSheet(undefined);
                  cycleLibraryList();
                }}
              >
                <Icon name={librarySection.icon} size={16} />
                <span>{librarySection.label} 목록</span>
              </button>
            )}
            {mcpListDock && (
              <button
                type="button"
                className={`mobile-dock-btn ${mcpListDock.active ? 'active' : ''}`}
                data-panel-toggle
                onClick={() => {
                  setSheet(undefined);
                  mcpListDock.onClick();
                }}
              >
                <Icon name={mcpListDock.icon} size={16} />
                <span>{mcpListDock.label}</span>
              </button>
            )}
            {hasConfig && (
              <button
                type="button"
                className={`mobile-dock-btn ${activeSheet === 'config' ? 'active' : ''} ${configMissing ? 'missing' : ''}`}
                aria-expanded={activeSheet === 'config'}
                onClick={() => toggleSheet('config')}
              >
                <Icon name="preset" size={16} />
                <span>구성</span>
              </button>
            )}
            {showPromptAndHistory && (
              <button
                type="button"
                className={`mobile-dock-btn ${peek === 'left' && peekPart === 'leftPanel' ? 'active' : ''}`}
                data-panel-toggle
                onClick={() => {
                  setSheet(undefined);
                  cyclePromptPanel();
                }}
              >
                <Icon name="prompt" size={16} />
                <span>프롬프트</span>
              </button>
            )}
            {hasPanel && (
              <button
                type="button"
                className={`mobile-dock-btn ${activeSheet === 'side' ? 'active' : ''}`}
                aria-expanded={activeSheet === 'side'}
                onClick={() => toggleSheet('side')}
              >
                <Icon name="input-panel" size={16} />
                <span>입력</span>
              </button>
            )}
            {showPromptAndHistory && (
              <button
                type="button"
                className={`mobile-dock-btn ${peek === 'right' && peekPart === 'history' ? 'active' : ''}`}
                data-panel-toggle
                onClick={() => {
                  setSheet(undefined);
                  toggleHistory();
                }}
              >
                <Icon name="panel-right" size={16} />
                <span>히스토리</span>
              </button>
            )}
          </div>
          <div className="mobile-dock-slot" ref={setPaletteSlot} />
        </div>
      )}

      {activeSheet && (
        <>
          <div
            className="mobile-sheet-backdrop"
            aria-hidden="true"
            onClick={() => setSheet(undefined)}
          />
          <section
            className={`mobile-bottom-sheet sheet-${activeSheet}`}
            role="dialog"
            aria-modal="true"
            aria-label={
              activeSheet === 'config'
                ? '작업 구성'
                : activeSheet === 'side'
                  ? '입력 패널'
                  : activeSheet === 'queue'
                    ? '생성 큐'
                    : '라이브러리'
            }
          >
            <div className="mobile-sheet-handle" aria-hidden="true" />
            <header className="mobile-sheet-head">
              <b>
                {activeSheet === 'config'
                  ? '작업 구성'
                  : activeSheet === 'side'
                    ? '입력 · 옵션'
                    : activeSheet === 'queue'
                      ? `생성 큐 · ${status}`
                      : '라이브러리'}
              </b>
              {activeSheet === 'queue' && (
                <div className="mobile-sheet-actions">
                  {active.length > 0 &&
                    (queue.paused ? (
                      <button
                        type="button"
                        className="with-icon"
                        onClick={() => void queueCommands.resume()}
                      >
                        <Icon name="resume" size={13} /> 재개
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="with-icon"
                        onClick={() => void queueCommands.pause()}
                      >
                        <Icon name="pause" size={13} /> 일시 중지
                      </button>
                    ))}
                  {failed > 0 && (
                    <button
                      type="button"
                      className="with-icon"
                      onClick={() => void queueCommands.retryFailed()}
                    >
                      <Icon name="refresh" size={13} /> 재시도 ({failed})
                    </button>
                  )}
                  {finished > 0 && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void queueCommands.clearFinished()}
                    >
                      기록 정리
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="닫기"
                onClick={() => setSheet(undefined)}
              >
                <Icon name="close" size={16} />
              </button>
            </header>

            {activeSheet === 'config' && <div className="mobile-sheet-body" ref={setConfigPopup} />}

            {activeSheet === 'side' && <div className="mobile-sheet-body" ref={setPanelPopup} />}

            {activeSheet === 'queue' && (
              <div className="mobile-sheet-body queue-panel">
                <QueueJobs />
              </div>
            )}

            {activeSheet === 'library' && (
              <div className="mobile-sheet-body">
                <div className="mobile-library-grid">
                  {SECTIONS.map((section, index) => (
                    <button
                      key={section.id}
                      type="button"
                      className={`mobile-library-card ${
                        isNormal && view.kind === 'library' && view.section === section.id
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => {
                        setWorkspaceMode('normal');
                        openLibrary(section.id);
                        setSheet(undefined);
                      }}
                    >
                      <Icon name={section.icon} size={18} />
                      <span>
                        <b>{section.label}</b>
                        <small>{sectionCounts[index]}개</small>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <nav className="mobile-nav-bar" aria-label="모바일 탐색">
        <button
          type="button"
          className={
            (peek === 'left' && peekPart === 'sidebar') || (isNormal && view.kind === 'project')
              ? 'active'
              : ''
          }
          data-panel-toggle
          onClick={openProjectsTab}
        >
          <Icon name="project" size={18} />
          <span>작업</span>
        </button>

        <button
          type="button"
          className={isNormal && view.kind === 'free' ? 'active' : ''}
          onClick={openFreeTab}
        >
          <Icon name="sparkle" size={18} />
          <span>자유 생성</span>
        </button>

        <button
          type="button"
          className={
            activeSheet === 'library' || (isNormal && view.kind === 'library') ? 'active' : ''
          }
          onClick={() => toggleSheet('library')}
        >
          <Icon name="storage" size={18} />
          <span>라이브러리</span>
        </button>

        {studio && (
          <button
            type="button"
            className={workspaceMode === 'mcp' ? 'active' : ''}
            onClick={openMcpTab}
          >
            <Icon name={studio.icon} size={18} />
            <span>{studio.label}</span>
          </button>
        )}

        <button
          type="button"
          className={`${activeSheet === 'queue' ? 'active' : ''} ${current ? 'busy' : ''}`}
          onClick={() => toggleSheet('queue')}
        >
          <span className="mobile-nav-icon">
            <Icon name="queue" size={18} />
            {(active.length > 0 || failed > 0) && (
              <span className={`mobile-nav-badge ${failed > 0 && !active.length ? 'danger' : ''}`}>
                {active.length || failed}
              </span>
            )}
          </span>
          <span>큐</span>
        </button>
      </nav>
    </>
  );
}
