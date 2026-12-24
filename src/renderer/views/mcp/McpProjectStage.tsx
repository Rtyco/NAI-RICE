import { useEffect, useMemo, useRef, useState } from 'react';
import { MCP_CLIENTS } from '../../../core/ai/types';
import type { GenerationSummary } from '../../../core/domain/types';
import { comboCount } from '../../../core/model/sceneCombos';
import { modelLabel } from '../../../core/providers/NaiModels';
import { AccountMeter } from '../../components/AccountMeter';
import { Modal } from '../../components/Dialogs';
import { Icon } from '../../components/Icon';
import { StreamPreview } from '../../components/StreamPreview';
import { Menu } from '../../components/ui';
import { useHeaderFit } from '../../components/useHeaderFit';
import { libraryApi } from '../../desktop';
import {
  cyclePromptPanel,
  historyShownOf,
  promptPanelStageOf,
  stageTitle,
  toggleHistory,
  topBarShownOf,
  useLayout,
} from '../../layout';
import {
  copyMcpConfig,
  openInNormalMode,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import {
  coverRecord,
  emotionRecords,
  loadGenerations,
  projectMedia,
  run,
  setSettingsOpen,
  updateProject,
  useResolvedProject,
  useStore,
} from '../../store';
import { McpChainBar } from './McpChainBar';

type StageTab = 'scenes' | 'results';

function McpLeftToggle() {
  const hidden = useLayout((state) => promptPanelStageOf(state) === 'hidden');
  if (!hidden) return null;
  return (
    <button
      type="button"
      className="icon-button"
      title={stageTitle('MCP 연결 패널', 'promptPanelStage', 'hidden', 'F7')}
      aria-label={stageTitle('MCP 연결 패널', 'promptPanelStage', 'hidden')}
      data-panel-toggle
      onClick={cyclePromptPanel}
    >
      <Icon name="prompt" size={18} />
    </button>
  );
}

function McpActivityToggle() {
  const collapsed = useLayout((state) => !historyShownOf(state));
  if (!collapsed) return null;
  return (
    <button
      type="button"
      className="icon-button"
      aria-label="MCP 활동 열기"
      title="MCP 활동 열기 (F8)"
      data-panel-toggle
      onClick={toggleHistory}
    >
      <Icon name="panel-right" size={18} />
    </button>
  );
}

function ResultPreviewModal({
  projectId,
  record,
  favorite,
  onToggleFavorite,
  onClose,
}: {
  projectId: string;
  record: GenerationSummary;
  favorite: boolean;
  onToggleFavorite: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={`${record.emotionName || '결과'} · seed ${record.seed}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button
            type="button"
            className="with-icon"
            onClick={() =>
              void run('폴더를 여는 중', () => libraryApi().showGeneration(projectId, record.id))
            }
          >
            <Icon name="folder" size={14} /> 폴더에서 보기
          </button>
          {record.emotionId && (
            <button
              type="button"
              className="with-icon"
              onClick={() => {
                onClose();
                openInNormalMode(projectId, record.emotionId);
              }}
            >
              <Icon name="expand" size={14} /> 일반 모드에서 열기
            </button>
          )}
          <button
            type="button"
            className={favorite ? 'accent with-icon' : 'with-icon'}
            onClick={onToggleFavorite}
          >
            <Icon name="star" size={14} /> {favorite ? '대표 해제' : '대표 지정'}
          </button>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </>
      }
    >
      <div className="mcp-result-modal">
        <img src={projectMedia(projectId, record.file)} alt={record.emotionName} />
        <p className="hint">
          {record.width}×{record.height} · seed {record.seed} · {modelLabel(record.model)}
          {record.comboName ? ` · ${record.comboName}` : ''}
        </p>
      </div>
    </Modal>
  );
}

function McpEmptyBody() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const port = useStore((state) => state.library!.settings.mcp.port);

  return (
    <div className="mcp-stage-empty">
      <div className="mcp-welcome-card">
        <div className="mcp-welcome-icon">
          <Icon name="mcp" size={26} />
        </div>
        <h2>MCP 서버 모드</h2>
        <p className="hint">
          <code>{status.url}</code>
        </p>
        <div className="mcp-welcome-actions">
          {!status.running && (
            <button
              type="button"
              className="accent with-icon"
              disabled={busy}
              onClick={() => void startMcpServer(port)}
            >
              <Icon name="play" size={14} /> 서버 시작
            </button>
          )}
          {MCP_CLIENTS.slice(0, 3).map((client) => (
            <button
              key={client.id}
              type="button"
              className="with-icon"
              onClick={() => void copyMcpConfig(client.id)}
            >
              <Icon name="copy" size={14} /> {client.shortLabel} 설정 복사
            </button>
          ))}
        </div>
        <div className="mcp-tool-chips">
          <span>작업 · 캐릭터 · 씬 조회 및 생성</span>
          <span>프롬프트 조각 관리</span>
          <span>안전 검증 생성 큐 등록</span>
          <span>이미지 내보내기</span>
        </div>
      </div>
    </div>
  );
}

export function McpProjectStage({ projectId }: { projectId?: string }) {
  const resolved = useResolvedProject(projectId ?? '');
  const records = useStore((state) => (projectId ? state.generations[projectId] : undefined));
  const queue = useStore((state) => state.queue);
  const port = useStore((state) => state.library!.settings.mcp.port);
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const topShown = useLayout(topBarShownOf);
  const headerRef = useRef<HTMLElement>(null);
  useHeaderFit(headerRef);

  const [tab, setTab] = useState<StageTab>('scenes');
  const [previewRecord, setPreviewRecord] = useState<GenerationSummary>();

  useEffect(() => {
    if (projectId) void loadGenerations(projectId);
  }, [projectId]);

  const sortedRecords = useMemo(
    () => (records ? [...records].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : []),
    [records],
  );

  const project = resolved?.project;
  const preset = resolved?.preset;
  const characters = resolved?.characters ?? [];
  const emotions = resolved?.emotionSet?.emotions ?? [];
  const excluded = new Set(project?.excludedEmotionIds ?? []);
  const runningJobs = project
    ? queue.jobs.filter((job) => job.projectId === project.id && job.status === 'generating')
    : [];
  const activeCount = project
    ? queue.jobs.filter(
        (job) =>
          job.projectId === project.id &&
          (job.status === 'generating' || job.status === 'queued' || job.status === 'retry_wait'),
      ).length
    : 0;

  const isFavorite = (record: GenerationSummary) =>
    Boolean(project && record.emotionId && project.favorites[record.emotionId] === record.id);

  const toggleFavorite = (record: GenerationSummary) => {
    if (!project || !record.emotionId) return;
    updateProject(project.id, (current) => {
      const favorites = { ...current.favorites };
      if (favorites[record.emotionId] === record.id) delete favorites[record.emotionId];
      else favorites[record.emotionId] = record.id;
      return { ...current, favorites };
    });
  };

  return (
    <section className="project-view mcp-stage-view">
      <header ref={headerRef} className="project-header">
        <McpLeftToggle />
        <h1 className="free-title">{project ? project.name : 'MCP 서버'}</h1>
        <button
          type="button"
          className={`mode-toggle mcp-server-toggle ${status.running ? 'running' : ''}`}
          disabled={busy}
          title={status.running ? `MCP 서버 중지 (${status.url})` : `MCP 서버 시작 (${status.url})`}
          aria-pressed={status.running}
          onClick={() => void (status.running ? stopMcpServer() : startMcpServer(port))}
        >
          <span className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`} />
          <span className="header-label">{status.running ? '서버 실행 중' : '서버 시작'}</span>
          <Icon name={status.running ? 'pause' : 'play'} size={12} className="mode-toggle-swap" />
        </button>
        {!topShown && <McpChainBar compact />}
        <div className="header-spacer" />
        <AccountMeter />
        {project && (
          <button
            type="button"
            className="with-icon"
            title="일반 모드에서 이 작업 편집"
            onClick={() => openInNormalMode(project.id)}
          >
            <Icon name="expand" size={14} />
            <span className="header-label">일반 모드에서 편집</span>
          </button>
        )}
        <Menu
          label="⋯"
          items={[
            { label: 'MCP 서버 설정', onSelect: () => setSettingsOpen(true, 'mcp') },
            {
              label: 'MCP 주의 사항 다시 보기',
              onSelect: () => void confirmMcpRiskWarning({ force: true }),
            },
            'divider',
            {
              label: '작업 폴더 열기',
              onSelect: () =>
                void run('폴더를 여는 중', () => libraryApi().openInExplorer({ kind: 'root' })),
            },
          ]}
        />
        <McpActivityToggle />
      </header>

      {topShown && <McpChainBar />}

      {status.error && <div className="missing-banner">⚠ MCP 서버 오류: {status.error}</div>}
      {resolved && resolved.missing.length > 0 && (
        <div className="missing-banner">
          ⚠ 생성에 필요한 항목이 없습니다: {resolved.missing.join(', ')}.
        </div>
      )}

      {!project ? (
        <div className="project-body">
          <McpEmptyBody />
        </div>
      ) : (
        <div className="project-body mcp-editor-body">
          <div className="mcp-editor-tabs" role="tablist" aria-label="작업 보기">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'scenes'}
              className={`mcp-editor-tab ${tab === 'scenes' ? 'active' : ''}`}
              onClick={() => setTab('scenes')}
            >
              <Icon name="emotion" size={14} />
              <span>씬 목록</span>
              <span className="mcp-tab-count">{emotions.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'results'}
              className={`mcp-editor-tab ${tab === 'results' ? 'active' : ''}`}
              onClick={() => setTab('results')}
            >
              <Icon name="images" size={14} />
              <span>실시간 결과</span>
              <span className="mcp-tab-count">{sortedRecords.length}</span>
            </button>
            <div className="header-spacer" />
            <div className="mcp-tab-meta">
              <span className="pill">
                {project.mode === 'reference' ? '인페인트' : '일반 생성'}
              </span>
              {preset && <span className="pill">{modelLabel(preset.generation.model)}</span>}
              {characters.length > 0 && (
                <span className="pill">
                  {characters.map((entry) => entry.character.name).join(', ')}
                </span>
              )}
              {activeCount > 0 && <span className="pill busy">큐 {activeCount}</span>}
            </div>
          </div>

          {runningJobs.length > 0 && (
            <div className="mcp-live-banner">
              <StreamPreview
                jobIds={runningJobs.map((job) => job.id)}
                className="mcp-stream-thumb"
              />
              <div className="mcp-live-meta">
                <b>생성 중: {runningJobs[0].emotionName || project.name}</b>
                <small>
                  seed {runningJobs[0].seed} · 대기 {Math.max(0, activeCount - runningJobs.length)}
                  장
                </small>
              </div>
            </div>
          )}

          {tab === 'scenes' ? (
            <div className="mcp-stage-scroll">
              {(preset || characters.length > 0) && (
                <div className="mcp-prompt-summary">
                  {preset && (
                    <div>
                      <span>공통 ({preset.name})</span>
                      <code>{preset.commonPositive || '(비어 있음)'}</code>
                    </div>
                  )}
                  {characters.map(({ character, promptSet }) => (
                    <div key={`${character.id}:${promptSet.id}`}>
                      <span>
                        {character.name} · {promptSet.name}
                      </span>
                      <code>{promptSet.positive || '(비어 있음)'}</code>
                    </div>
                  ))}
                </div>
              )}
              {emotions.length ? (
                <div className="mcp-scene-list">
                  {emotions.map((emotion) => {
                    const own = emotionRecords(records, emotion.id);
                    const cover = coverRecord(own, project.favorites[emotion.id], 'favorite');
                    const combos = comboCount(emotion);
                    const isExcluded = excluded.has(emotion.id);
                    return (
                      <article
                        key={emotion.id}
                        className={`mcp-scene-row ${isExcluded ? 'excluded' : ''}`}
                      >
                        <div className="mcp-scene-thumb">
                          {cover ? (
                            <button
                              type="button"
                              className="mcp-thumb-btn"
                              title="크게 보기"
                              onClick={() => setPreviewRecord(cover)}
                            >
                              <img
                                src={projectMedia(project.id, cover.thumbFile ?? cover.file)}
                                alt={emotion.name}
                                loading="lazy"
                              />
                            </button>
                          ) : (
                            <span className="mcp-thumb-empty">
                              <Icon name="images" size={16} />
                            </span>
                          )}
                        </div>
                        <div className="mcp-scene-body">
                          <div className="mcp-scene-head">
                            <b>{emotion.name}</b>
                            {isExcluded && <span className="pill">생성 제외</span>}
                            {combos > 1 && <span className="pill">조합 {combos}개</span>}
                            <span className="mcp-scene-count">결과 {own.length}장</span>
                          </div>
                          <p className="mcp-scene-prompt">{emotion.prompt || '(프롬프트 없음)'}</p>
                          {emotion.negative?.trim() && (
                            <p className="mcp-scene-negative">제외: {emotion.negative}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          className="link-button mcp-scene-edit"
                          title="일반 모드에서 이 씬 열기"
                          onClick={() => openInNormalMode(project.id, emotion.id)}
                        >
                          편집
                        </button>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="hint pad">이 작업에 등록된 씬이 없습니다.</p>
              )}
            </div>
          ) : (
            <div className="mcp-stage-scroll">
              {sortedRecords.length ? (
                <div className="mcp-results-grid">
                  {sortedRecords.map((record) => {
                    const fav = isFavorite(record);
                    return (
                      <article
                        key={record.id}
                        className={`mcp-result-card ${fav ? 'favorite' : ''}`}
                      >
                        <button
                          type="button"
                          className="mcp-result-thumb"
                          onClick={() => setPreviewRecord(record)}
                        >
                          <img
                            src={projectMedia(project.id, record.thumbFile ?? record.file)}
                            alt={record.emotionName}
                            loading="lazy"
                          />
                        </button>
                        <div className="mcp-result-foot">
                          <span className="mcp-result-name" title={record.emotionName}>
                            <b>{record.emotionName || '결과'}</b>
                            <small>seed {record.seed}</small>
                          </span>
                          {record.emotionId && (
                            <button
                              type="button"
                              className={`icon-button ${fav ? 'active' : ''}`}
                              title={fav ? '대표 해제' : '대표 지정'}
                              onClick={() => toggleFavorite(record)}
                            >
                              <Icon name="star" size={14} />
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="hint pad">아직 생성된 결과가 없습니다.</p>
              )}
            </div>
          )}
        </div>
      )}

      {project && previewRecord && (
        <ResultPreviewModal
          projectId={project.id}
          record={previewRecord}
          favorite={isFavorite(previewRecord)}
          onToggleFavorite={() => toggleFavorite(previewRecord)}
          onClose={() => setPreviewRecord(undefined)}
        />
      )}
    </section>
  );
}
