import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  MCP_ACTIVITY_KIND_LABEL,
  mcpToolTitle,
  RISU_CARD_TOOL_NAMES,
} from '../../../core/ai/toolCatalog';
import type { McpSettings, McpToolInfo, McpToolTestResult } from '../../../core/ai/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { edgeScrollStep } from '../../components/edgeScroll';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { mcpApi } from '../../desktop';
import { cycleMcpTools, mcpToolsStageOf, setPeek, stageTitle, useLayout } from '../../layout';
import { useMcpStore } from '../../mcpStore';
import { confirmRisuCardAiWarning } from '../../risuWarning';
import { toast, useStore } from '../../store';
import { useShortcut } from '../../useShortcut';
import { patchSettings } from '../settings/patchSettings';
import { McpToolRunnerPanel } from './McpToolRunnerPanel';

const KIND_LABEL = MCP_ACTIVITY_KIND_LABEL;
const RISU_TOOLS = RISU_CARD_TOOL_NAMES;
const DRAG_THRESHOLD = 5;

type MarqueeMode = 'replace' | 'add' | 'remove';
type ItemRect = { name: string; left: number; top: number; right: number; bottom: number };

function blockStateOf(tool: McpToolInfo, mcp: McpSettings) {
  const risu = RISU_TOOLS.has(tool.name) && !mcp.allowRisuCardRead;
  const write = tool.kind === 'write' && !mcp.allowWrite;
  const generate = tool.kind === 'generate' && !mcp.allowGenerate;
  const individual = mcp.disabledTools.includes(tool.name);
  const blocked = risu || write || generate || individual;
  const reasons = [
    risu ? '열린 Risu 카드 접근 꺼짐' : null,
    write ? '라이브러리 쓰기 꺼짐' : null,
    generate ? '생성 큐 등록 꺼짐' : null,
    individual ? '개별 차단됨' : null,
  ].filter((item): item is string => Boolean(item));
  return { risu, write, generate, individual, blocked, reasons };
}

export function McpToolsPlayground() {
  const tools = useMcpStore((state) => state.tools);
  const selectedToolName = useMcpStore((state) => state.selectedToolName);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const projects = useStore((state) => state.library!.projects);
  const stage = useLayout(mcpToolsStageOf);
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);
  const hiddenAndClosed =
    stage === 'hidden' && !(peek === 'left' && (!peekPart || peekPart === 'leftPanel'));
  const listTitle = stageTitle('MCP 도구 목록', 'mcpToolsStage', stage, 'F7');

  const [query, setQuery] = useState('');
  const [pickedName, setPickedName] = useState<string | undefined>(selectedToolName);
  const [testProjectId, setTestProjectId] = useState<string>(projects[0]?.id ?? '');
  const [testSection, setTestSection] = useState<string>('');
  const [testLimit, setTestLimit] = useState<number>(10);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpToolTestResult>();
  const [dragHits, setDragHits] = useState<Set<string>>(() => new Set());

  const anchorRef = useRef<string>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const dragHitsRef = useRef<Set<string>>(new Set());

  const drag = useRef<{
    x: number;
    y: number;
    pointerId: number;
    mode: MarqueeMode;
    moved: boolean;
    startedOnItem: boolean;
    captured: boolean;
    cleanupWindow?: () => void;
    clientX: number;
    clientY: number;
    items?: ItemRect[];
    frame: number;
  } | null>(null);

  const patchMcp = useCallback(
    (patch: Partial<McpSettings>) =>
      patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } })),
    [],
  );

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(q) ||
        mcpToolTitle(tool.name).toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        KIND_LABEL[tool.kind].includes(q),
    );
  }, [tools, query]);

  const groups = useMemo(
    () =>
      [
        { label: '읽기 전용', items: filteredTools.filter((tool) => tool.kind === 'read') },
        { label: '쓰기', items: filteredTools.filter((tool) => tool.kind === 'write') },
        {
          label: '생성 · 내보내기',
          items: filteredTools.filter((tool) => tool.kind === 'generate' || tool.kind === 'export'),
        },
      ].filter((group) => group.items.length > 0),
    [filteredTools],
  );

  // 화면 표시 순서(범주별)와 일치하는 가시 목록 — Shift 범위 체크 및 방향키 이동 기준.
  const visibleOrdered = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  const activeName = pickedName ?? selectedToolName ?? visibleOrdered[0]?.name ?? tools[0]?.name;
  const activeTool: McpToolInfo | undefined = tools.find((item) => item.name === activeName);

  const allowedCount = useMemo(
    () => tools.filter((tool) => !blockStateOf(tool, mcp).blocked).length,
    [tools, mcp],
  );
  const visibleAllowedCount = useMemo(
    () => visibleOrdered.filter((tool) => !blockStateOf(tool, mcp).blocked).length,
    [visibleOrdered, mcp],
  );

  /** 허용할 도구 집합과 차단할 도구 집합을 한 번에 반영한다. */
  const applyAllowedChange = useCallback(
    async (allowTargets: McpToolInfo[], blockTargets: McpToolInfo[]) => {
      if (!allowTargets.length && !blockTargets.length) return;
      const allowNames = new Set(allowTargets.map((tool) => tool.name));
      const needsRisuUnlock = allowTargets.some((tool) => blockStateOf(tool, mcp).risu);
      if (needsRisuUnlock) {
        const ok = await confirmRisuCardAiWarning({ channel: 'mcp', force: true });
        if (!ok) return;
      }

      const nextDisabled = new Set(mcp.disabledTools);
      const patch: Partial<McpSettings> = {};
      if (needsRisuUnlock) {
        patch.allowRisuCardRead = true;
        for (const name of RISU_TOOLS) {
          if (!allowNames.has(name)) nextDisabled.add(name);
        }
      }
      if (allowTargets.some((tool) => blockStateOf(tool, mcp).write)) {
        patch.allowWrite = true;
        for (const item of tools) {
          if (item.kind === 'write' && !allowNames.has(item.name)) nextDisabled.add(item.name);
        }
      }
      if (allowTargets.some((tool) => blockStateOf(tool, mcp).generate)) {
        patch.allowGenerate = true;
      }
      for (const tool of allowTargets) nextDisabled.delete(tool.name);
      for (const tool of blockTargets) nextDisabled.add(tool.name);
      patch.disabledTools = [...nextDisabled];
      patchMcp(patch);
    },
    [mcp, tools, patchMcp],
  );

  /** 대상 도구 목록을 한꺼번에 허용 또는 차단한다. 상위 범주 권한이 꺼져 있을 때도 대상 외 도구는 유지한다. */
  const setToolsAllowed = useCallback(
    async (targets: McpToolInfo[], allow: boolean) => {
      if (!targets.length) return;
      if (allow) await applyAllowedChange(targets, []);
      else await applyAllowedChange([], targets);
    },
    [applyAllowedChange],
  );

  const invertVisibleTools = useCallback(async () => {
    if (!visibleOrdered.length) return;
    const toAllow = visibleOrdered.filter((tool) => blockStateOf(tool, mcp).blocked);
    const toBlock = visibleOrdered.filter((tool) => !blockStateOf(tool, mcp).blocked);
    await applyAllowedChange(toAllow, toBlock);
  }, [visibleOrdered, mcp, applyAllowedChange]);

  const toggleToolAllowed = async (tool: McpToolInfo, range = false) => {
    const allow = blockStateOf(tool, mcp).blocked;
    if (range && anchorRef.current) {
      const from = visibleOrdered.findIndex((item) => item.name === anchorRef.current);
      const to = visibleOrdered.findIndex((item) => item.name === tool.name);
      if (from !== -1 && to !== -1) {
        anchorRef.current = tool.name;
        const slice = visibleOrdered.slice(Math.min(from, to), Math.max(from, to) + 1);
        await setToolsAllowed(slice, allow);
        return;
      }
    }
    anchorRef.current = tool.name;
    await setToolsAllowed([tool], allow);
  };

  const allowOnlyTool = async (tool: McpToolInfo) => {
    await applyAllowedChange(
      [tool],
      tools.filter((item) => item.name !== tool.name),
    );
  };

  const clearIndividualBlocks = () => {
    patchMcp({ disabledTools: [] });
    toast('개별 도구 차단을 모두 해제했습니다.');
  };

  const selectTool = (name: string) => {
    setPickedName(name);
    setResult(undefined);
    if (useLayout.getState().peek === 'left') setPeek(undefined);
  };

  useShortcut(
    'Ctrl+A',
    () => void setToolsAllowed(visibleOrdered, true),
    visibleOrdered.length > 0 && visibleAllowedCount < visibleOrdered.length,
  );
  useShortcut('Ctrl+D', () => void setToolsAllowed(visibleOrdered, false), visibleAllowedCount > 0);
  useShortcut('Ctrl+Shift+I', () => void invertVisibleTools(), visibleOrdered.length > 0);

  const endDrag = useCallback(() => {
    const current = drag.current;
    if (current?.frame) cancelAnimationFrame(current.frame);
    current?.cleanupWindow?.();
    drag.current = null;
    if (boxRef.current) boxRef.current.style.display = 'none';
    if (dragHitsRef.current.size) {
      dragHitsRef.current = new Set();
      setDragHits(new Set());
    }
  }, []);

  useEffect(() => endDrag, [endDrag]);

  const pointInScroll = (clientX: number, clientY: number) => {
    const element = scrollRef.current!;
    const rect = element.getBoundingClientRect();
    return {
      x: clientX - rect.left + element.scrollLeft,
      y: clientY - rect.top + element.scrollTop,
    };
  };

  const extendDrag = () => {
    const current = drag.current;
    const element = scrollRef.current;
    if (!current || !element) return;
    const end = pointInScroll(current.clientX, current.clientY);
    if (!current.moved && Math.hypot(end.x - current.x, end.y - current.y) < DRAG_THRESHOLD) return;
    if (!current.moved) {
      current.moved = true;
      if (!current.captured) {
        current.captured = true;
        current.cleanupWindow?.();
        current.cleanupWindow = undefined;
        try {
          element.setPointerCapture(current.pointerId);
        } catch {
          // 포인터가 이미 끝났으면 무시한다.
        }
      }
    }
    const left = Math.min(current.x, end.x);
    const top = Math.min(current.y, end.y);
    const right = Math.max(current.x, end.x);
    const bottom = Math.max(current.y, end.y);
    const box = boxRef.current;
    if (box) {
      Object.assign(box.style, {
        display: 'block',
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      });
    }
    if (!current.items) {
      const bounds = element.getBoundingClientRect();
      current.items = Array.from(element.querySelectorAll<HTMLElement>('[data-select-id]')).map(
        (item) => {
          const rect = item.getBoundingClientRect();
          const itemLeft = rect.left - bounds.left + element.scrollLeft;
          const itemTop = rect.top - bounds.top + element.scrollTop;
          return {
            name: item.dataset.selectId!,
            left: itemLeft,
            top: itemTop,
            right: itemLeft + rect.width,
            bottom: itemTop + rect.height,
          };
        },
      );
    }
    const hits = new Set<string>();
    for (const item of current.items) {
      if (item.left < right && item.right > left && item.top < bottom && item.bottom > top) {
        hits.add(item.name);
      }
    }
    const prev = dragHitsRef.current;
    if (hits.size !== prev.size || [...hits].some((name) => !prev.has(name))) {
      dragHitsRef.current = hits;
      setDragHits(hits);
    }
  };

  const tickDrag = () => {
    const current = drag.current;
    const element = scrollRef.current;
    if (!current || !element) return;
    current.frame = 0;
    const step = current.moved
      ? edgeScrollStep(element.getBoundingClientRect(), current.clientY)
      : 0;
    const before = element.scrollTop;
    if (step) element.scrollTop += step;
    extendDrag();
    if (element.scrollTop !== before) current.frame = requestAnimationFrame(tickDrag);
  };

  const onCatalogPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !scrollRef.current) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, select, textarea, a')) return;
    const rowEl = target.closest('[data-select-id]');
    const startedOnItem = Boolean(rowEl);
    const start = pointInScroll(event.clientX, event.clientY);
    const mode: MarqueeMode = event.altKey
      ? 'remove'
      : event.ctrlKey || event.metaKey || event.shiftKey
        ? 'add'
        : 'replace';
    let cleanupWindow: (() => void) | undefined;
    if (startedOnItem) {
      const cancelUnmoved = (up: globalThis.PointerEvent) => {
        if (drag.current?.pointerId === up.pointerId && !drag.current.captured) endDrag();
      };
      window.addEventListener('pointerup', cancelUnmoved);
      window.addEventListener('pointercancel', cancelUnmoved);
      cleanupWindow = () => {
        window.removeEventListener('pointerup', cancelUnmoved);
        window.removeEventListener('pointercancel', cancelUnmoved);
      };
    }
    drag.current = {
      ...start,
      pointerId: event.pointerId,
      mode,
      moved: false,
      startedOnItem,
      captured: !startedOnItem,
      cleanupWindow,
      clientX: event.clientX,
      clientY: event.clientY,
      frame: 0,
    };
    if (!startedOnItem) scrollRef.current.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const onCatalogPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    if (!current.frame) current.frame = requestAnimationFrame(tickDrag);
  };

  const onCatalogPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    extendDrag();
    const wasMoved = current.moved;
    const mode = current.mode;
    const hits = new Set(dragHitsRef.current);
    endDrag();
    if (!wasMoved) return;
    suppressClick.current = true;
    queueMicrotask(() => {
      suppressClick.current = false;
    });
    const hitTools = visibleOrdered.filter((tool) => hits.has(tool.name));
    if (mode === 'add') {
      void applyAllowedChange(hitTools, []);
    } else if (mode === 'remove') {
      void applyAllowedChange([], hitTools);
    } else {
      const missTools = visibleOrdered.filter((tool) => !hits.has(tool.name));
      void applyAllowedChange(hitTools, missTools);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!visibleOrdered.length) return;
    const idx = visibleOrdered.findIndex((item) => item.name === activeTool?.name);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = visibleOrdered[Math.min(visibleOrdered.length - 1, idx + 1)];
      if (next) selectTool(next.name);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = visibleOrdered[Math.max(0, idx === -1 ? 0 : idx - 1)];
      if (prev) selectTool(prev.name);
    } else if (event.key === ' ' && activeTool) {
      event.preventDefault();
      void toggleToolAllowed(activeTool, event.shiftKey);
    }
  };

  const onRowContextMenu = (event: MouseEvent, tool: McpToolInfo) => {
    const blocked = blockStateOf(tool, mcp).blocked;
    showContextMenu(event, [
      {
        label: blocked ? '이 도구 차단 해제' : '이 도구 차단',
        accessKey: 'T',
        onSelect: () => void toggleToolAllowed(tool),
      },
      {
        label: '이 도구만 허용',
        accessKey: 'O',
        onSelect: () => void allowOnlyTool(tool),
      },
      'divider',
      {
        label: query.trim() ? '표시된 도구 모두 허용' : '모두 허용',
        accessKey: 'A',
        hint: 'Ctrl+A',
        disabled: visibleOrdered.length === 0 || visibleAllowedCount === visibleOrdered.length,
        onSelect: () => void setToolsAllowed(visibleOrdered, true),
      },
      {
        label: query.trim() ? '표시된 도구 모두 차단' : '모두 차단',
        accessKey: 'D',
        hint: 'Ctrl+D',
        disabled: visibleAllowedCount === 0,
        onSelect: () => void setToolsAllowed(visibleOrdered, false),
      },
      {
        label: '허용 상태 반전',
        accessKey: 'I',
        hint: 'Ctrl+Shift+I',
        disabled: visibleOrdered.length === 0,
        onSelect: () => void invertVisibleTools(),
      },
      ...(mcp.disabledTools.length > 0
        ? [
            'divider' as const,
            {
              label: '개별 차단 모두 해제',
              accessKey: 'R',
              onSelect: clearIndividualBlocks,
            },
          ]
        : []),
    ]);
  };

  const runReadTest = async () => {
    if (!activeTool || !activeTool.readOnly) return;
    setRunning(true);
    try {
      const args: Record<string, unknown> = {};
      if (activeTool.name === 'get_project' && testProjectId) args.projectId = testProjectId;
      if (activeTool.name === 'list_library' && testSection) args.section = testSection;
      if (activeTool.name === 'get_scene_results') {
        if (!testProjectId) {
          setResult({
            ok: false,
            durationMs: 0,
            data: null,
            error: '조회할 작업을 선택하십시오.',
          });
          return;
        }
        args.projectId = testProjectId;
        args.limit = testLimit;
      }
      setResult(await mcpApi().mcpTestTool(activeTool.name, args));
    } catch (error) {
      setResult({
        ok: false,
        durationMs: 0,
        data: null,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setRunning(false);
    }
  };

  const activeBlock = activeTool ? blockStateOf(activeTool, mcp) : undefined;
  const filtering = Boolean(query.trim());

  return (
    <div className={`mcp-tools-layout list-${stage}`}>
      <aside
        className={`mcp-tools-catalog ${stage === 'hidden' ? 'stage-hidden' : ''}`}
        aria-label="MCP 도구 목록"
        aria-hidden={hiddenAndClosed}
        inert={hiddenAndClosed ? true : undefined}
      >
        <div className="mcp-catalog-top">
          <div className="mcp-catalog-titlebar">
            <button
              type="button"
              className="icon-button"
              title={listTitle}
              aria-label={listTitle}
              onClick={cycleMcpTools}
            >
              <Icon name="chevron-left" size={18} />
            </button>
            <b>도구</b>
            <small>
              {filtering
                ? `표시 ${visibleAllowedCount}/${visibleOrdered.length} · 전체 ${allowedCount}/${tools.length}`
                : `허용 ${allowedCount}/${tools.length}`}
            </small>
          </div>
          <div className="mcp-catalog-toolbar">
            <div className="mcp-catalog-batch">
              <button
                type="button"
                className="link-button"
                title="모두 허용 (Ctrl+A)"
                disabled={
                  visibleOrdered.length === 0 || visibleAllowedCount === visibleOrdered.length
                }
                onClick={() => void setToolsAllowed(visibleOrdered, true)}
              >
                모두 허용
              </button>
              <button
                type="button"
                className="link-button"
                title="모두 차단 (Ctrl+D)"
                disabled={visibleAllowedCount === 0}
                onClick={() => void setToolsAllowed(visibleOrdered, false)}
              >
                모두 차단
              </button>
              <button
                type="button"
                className="link-button"
                title="허용 상태 반전 (Ctrl+Shift+I)"
                disabled={visibleOrdered.length === 0}
                onClick={() => void invertVisibleTools()}
              >
                반전
              </button>
              {mcp.disabledTools.length > 0 && (
                <button
                  type="button"
                  className="link-button"
                  title="개별 차단 해제"
                  onClick={clearIndividualBlocks}
                >
                  초기화
                </button>
              )}
            </div>
          </div>
          <div className="mcp-catalog-search">
            <Icon name="search" size={13} />
            <input
              type="search"
              value={query}
              placeholder="도구 검색"
              aria-label="MCP 도구 검색"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                }
              }}
            />
          </div>
        </div>

        <div
          ref={scrollRef}
          className="mcp-catalog-scroll selectable"
          tabIndex={0}
          role="listbox"
          aria-label="MCP 도구"
          onKeyDown={onListKeyDown}
          onPointerDown={onCatalogPointerDown}
          onPointerMove={onCatalogPointerMove}
          onPointerUp={onCatalogPointerUp}
          onPointerCancel={endDrag}
        >
          {groups.length ? (
            groups.map((group) => (
              <div key={group.label} className="mcp-catalog-group">
                <div className="mcp-catalog-head">
                  <span>{group.label}</span>
                  <small>{group.items.length}</small>
                </div>
                {group.items.map((tool) => {
                  const block = blockStateOf(tool, mcp);
                  const hit = dragHits.has(tool.name);
                  return (
                    <div
                      key={tool.name}
                      role="option"
                      data-select-id={tool.name}
                      aria-selected={activeTool?.name === tool.name}
                      className={`mcp-catalog-row ${activeTool?.name === tool.name ? 'active' : ''} ${block.blocked ? 'blocked' : ''} ${hit ? 'picked' : ''}`}
                      onContextMenu={(event) => onRowContextMenu(event, tool)}
                    >
                      <input
                        type="checkbox"
                        checked={!block.blocked}
                        title={block.blocked ? `${tool.name} 차단 해제` : `${tool.name} 차단`}
                        aria-label={`${tool.name} MCP 호출 허용`}
                        onChange={(event) =>
                          void toggleToolAllowed(
                            tool,
                            (event.nativeEvent as Partial<globalThis.PointerEvent>).shiftKey ===
                              true,
                          )
                        }
                      />
                      <button
                        type="button"
                        className="mcp-catalog-item"
                        onClick={() => {
                          if (suppressClick.current) return;
                          selectTool(tool.name);
                        }}
                      >
                        <span className={`mcp-kind-badge kind-${tool.kind}`}>
                          {KIND_LABEL[tool.kind]}
                        </span>
                        <span className="mcp-catalog-item-text">
                          <span className="mcp-catalog-item-title">{mcpToolTitle(tool.name)}</span>
                          <code>{tool.name}</code>
                        </span>
                        {block.blocked && <small className="mcp-blocked-tag">차단</small>}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))
          ) : (
            <p className="hint mcp-catalog-empty">
              {filtering ? (
                <>
                  「{query.trim()}」 검색 결과가 없습니다.{' '}
                  <button type="button" className="link-button" onClick={() => setQuery('')}>
                    검색 지우기
                  </button>
                </>
              ) : (
                '도구가 없습니다.'
              )}
            </p>
          )}
          <div ref={boxRef} className="select-box" />
        </div>
      </aside>

      {stage === 'open' && <PanelResizer panel="mcp-tools" />}

      <section className="mcp-tool-workbench">
        {stage === 'hidden' && (
          <div className="mcp-tools-reopen-bar">
            <button
              type="button"
              className="with-icon"
              title={listTitle}
              aria-label={listTitle}
              data-panel-toggle
              onClick={cycleMcpTools}
            >
              <Icon name="mcp" size={14} /> 도구 목록
            </button>
          </div>
        )}
        {activeTool && activeBlock ? (
          <McpToolRunnerPanel
            tool={activeTool}
            blocked={activeBlock.blocked}
            reasons={activeBlock.reasons}
            projects={projects}
            testProjectId={testProjectId}
            onTestProjectIdChange={setTestProjectId}
            testSection={testSection}
            onTestSectionChange={setTestSection}
            testLimit={testLimit}
            onTestLimitChange={setTestLimit}
            running={running}
            result={result}
            onRunTest={() => void runReadTest()}
            onToggleAllowed={() => void toggleToolAllowed(activeTool)}
          />
        ) : (
          <p className="hint pad">도구 목록을 불러오는 중입니다.</p>
        )}
      </section>
    </div>
  );
}
