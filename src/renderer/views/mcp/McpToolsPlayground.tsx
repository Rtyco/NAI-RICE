import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  AGENT_CONTEXT_TOOL_NAMES,
  MCP_ACTIVITY_KIND_LABEL,
  mcpToolTitle,
  RISU_CARD_TOOL_NAMES,
} from '../../../core/ai/toolCatalog';
import type { McpSettings, McpToolInfo, McpToolTestResult } from '../../../core/ai/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { useBoxSelection } from '../../components/useBoxSelection';
import { mcpApi } from '../../desktop';
import { cycleMcpTools, mcpToolsStageOf, setPeek, stageTitle, useLayout } from '../../layout';
import { useMcpStore } from '../../mcpStore';
import { confirmMcpAgentContextWarning } from '../../mcpWarning';
import { confirmRisuCardAiWarning } from '../../risuWarning';
import { toast, useStore } from '../../store';
import { useShortcut } from '../../useShortcut';
import { patchSettings } from '../settings/patchSettings';
import { McpToolRunnerPanel } from './McpToolRunnerPanel';

const KIND_LABEL = MCP_ACTIVITY_KIND_LABEL;
const RISU_TOOLS = RISU_CARD_TOOL_NAMES;
const AGENT_CONTEXT_TOOLS = AGENT_CONTEXT_TOOL_NAMES;

function blockStateOf(tool: McpToolInfo, mcp: McpSettings) {
  const risu = RISU_TOOLS.has(tool.name) && !mcp.allowRisuCardRead;
  const agentContext = AGENT_CONTEXT_TOOLS.has(tool.name) && !mcp.allowAgentContextRead;
  const write = tool.kind === 'write' && !mcp.allowWrite;
  const generate = tool.kind === 'generate' && !mcp.allowGenerate;
  const individual = mcp.disabledTools.includes(tool.name);
  const blocked = risu || agentContext || write || generate || individual;
  const reasons = [
    risu ? '열린 Risu 카드 접근 꺼짐' : null,
    agentContext ? '내장 에이전트 컨텍스트 꺼짐' : null,
    write ? '라이브러리 쓰기 꺼짐' : null,
    generate ? '생성 큐 등록 꺼짐' : null,
    individual ? '개별 차단됨' : null,
  ].filter((item): item is string => Boolean(item));
  return { risu, agentContext, write, generate, individual, blocked, reasons };
}

export function McpToolsPlayground() {
  const tools = useMcpStore((state) => state.tools);
  const selectedToolName = useMcpStore((state) => state.selectedToolName);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const projects = useStore((state) => state.library!.projects);
  const stage = useLayout(mcpToolsStageOf);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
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
  const [testTagQueries, setTestTagQueries] = useState<string>('gray hair, twin tails, blush');
  const [testTagCategory, setTestTagCategory] = useState<string>('');
  const [testTagPrompt, setTestTagPrompt] = useState<string>(
    '1girl, solo, long_hair, 1.2::smiling::, unknown custom tag',
  );
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpToolTestResult>();
  const anchorRef = useRef<string>(undefined);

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
  const visibleNames = useMemo(() => visibleOrdered.map((tool) => tool.name), [visibleOrdered]);

  const selection = useBoxSelection<HTMLDivElement>(visibleNames, () => undefined, {
    selectAllKey: () => visibleNames,
    allowOnItems: true,
  });

  const pickedTools = useMemo(
    () => visibleOrdered.filter((tool) => selection.isSelected(tool.name)),
    [visibleOrdered, selection],
  );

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
      const needsAgentContextUnlock = allowTargets.some(
        (tool) => blockStateOf(tool, mcp).agentContext,
      );
      if (needsAgentContextUnlock) {
        const ok = await confirmMcpAgentContextWarning();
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
      if (needsAgentContextUnlock) {
        patch.allowAgentContextRead = true;
        for (const name of AGENT_CONTEXT_TOOLS) {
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

  const invertToolsAllowed = useCallback(
    async (targets: McpToolInfo[]) => {
      if (!targets.length) return;
      const toAllow = targets.filter((tool) => blockStateOf(tool, mcp).blocked);
      const toBlock = targets.filter((tool) => !blockStateOf(tool, mcp).blocked);
      await applyAllowedChange(toAllow, toBlock);
    },
    [mcp, applyAllowedChange],
  );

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
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleNames.filter((name) => !selection.selected.has(name))),
    visibleNames.length > 0,
  );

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
    } else if (event.key === ' ') {
      event.preventDefault();
      if (pickedTools.length > 0) {
        const shouldAllow = pickedTools.some((tool) => blockStateOf(tool, mcp).blocked);
        void setToolsAllowed(pickedTools, shouldAllow);
      } else if (activeTool) {
        void toggleToolAllowed(activeTool, event.shiftKey);
      }
    }
  };

  const onRowContextMenu = (event: MouseEvent, tool: McpToolInfo) => {
    const picked = selection.isSelected(tool.name);
    const multi = picked && pickedTools.length > 1;
    const blocked = blockStateOf(tool, mcp).blocked;
    showContextMenu(event, [
      ...(multi
        ? [
            {
              label: `선택한 ${pickedTools.length}개 허용`,
              accessKey: 'A',
              onSelect: () => void setToolsAllowed(pickedTools, true),
            },
            {
              label: `선택한 ${pickedTools.length}개 차단`,
              accessKey: 'B',
              onSelect: () => void setToolsAllowed(pickedTools, false),
            },
            {
              label: `선택한 ${pickedTools.length}개 허용 반전`,
              accessKey: 'I',
              onSelect: () => void invertToolsAllowed(pickedTools),
            },
          ]
        : [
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
          ]),
      'divider',
      {
        label: query.trim() ? '표시된 도구 모두 허용' : '모두 허용',
        accessKey: 'E',
        disabled: visibleOrdered.length === 0 || visibleAllowedCount === visibleOrdered.length,
        onSelect: () => void setToolsAllowed(visibleOrdered, true),
      },
      {
        label: query.trim() ? '표시된 도구 모두 차단' : '모두 차단',
        accessKey: 'D',
        disabled: visibleAllowedCount === 0,
        onSelect: () => void setToolsAllowed(visibleOrdered, false),
      },
      {
        label: '표시된 도구 허용 반전',
        accessKey: 'V',
        disabled: visibleOrdered.length === 0,
        onSelect: () => void invertToolsAllowed(visibleOrdered),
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
      if (activeTool.name === 'get_agent_context') {
        args.limit = Math.min(50, testLimit);
      }
      if (activeTool.name === 'search_danbooru_tags') {
        const queries = testTagQueries
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        if (!queries.length) {
          setResult({
            ok: false,
            durationMs: 0,
            data: null,
            error: '검색할 키워드를 1개 이상 입력하십시오.',
          });
          return;
        }
        args.queries = queries;
        if (testTagCategory) args.category = testTagCategory;
        args.limit = Math.min(30, testLimit);
      }
      if (activeTool.name === 'validate_prompt_tags') {
        args.prompt = testTagPrompt;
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
                disabled={visibleAllowedCount === 0}
                onClick={() => void setToolsAllowed(visibleOrdered, false)}
              >
                모두 차단
              </button>
              <button
                type="button"
                className="link-button"
                disabled={visibleOrdered.length === 0}
                onClick={() => void invertToolsAllowed(visibleOrdered)}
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
          className="mcp-catalog-scroll selectable"
          tabIndex={0}
          role="listbox"
          aria-label="MCP 도구"
          {...selection.containerProps}
          onKeyDown={onListKeyDown}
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
                  const picked = selection.isSelected(tool.name);
                  return (
                    <div
                      key={tool.name}
                      role="option"
                      data-select-id={tool.name}
                      aria-selected={activeTool?.name === tool.name}
                      className={`mcp-catalog-row ${activeTool?.name === tool.name ? 'active' : ''} ${block.blocked ? 'blocked' : ''} ${picked ? 'picked' : ''}`}
                      onClick={(event) => {
                        if (!selection.clickItem(event, tool.name)) {
                          selectTool(tool.name);
                        }
                      }}
                      onContextMenu={(event) => onRowContextMenu(event, tool)}
                    >
                      <input
                        type="checkbox"
                        checked={!block.blocked}
                        title={block.blocked ? `${tool.name} 차단 해제` : `${tool.name} 차단`}
                        aria-label={`${tool.name} MCP 호출 허용`}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) =>
                          void toggleToolAllowed(
                            tool,
                            (event.nativeEvent as Partial<globalThis.PointerEvent>).shiftKey ===
                              true,
                          )
                        }
                      />
                      <div className="mcp-catalog-item">
                        <span className={`mcp-kind-badge kind-${tool.kind}`}>
                          {KIND_LABEL[tool.kind]}
                        </span>
                        <span className="mcp-catalog-item-text">
                          <span className="mcp-catalog-item-title">{mcpToolTitle(tool.name)}</span>
                          <code>{tool.name}</code>
                        </span>
                        {block.blocked && <small className="mcp-blocked-tag">차단</small>}
                      </div>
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
          {selection.boxElement}
        </div>

        {selection.selected.size > 0 && (
          <div className="selection-bar mcp-catalog-selection">
            <span className="selection-count">
              {selection.selected.size}개<span className="bar-label"> 선택</span>
            </span>
            <button
              type="button"
              className="link-button"
              title="선택한 도구 허용"
              onClick={() => void setToolsAllowed(pickedTools, true)}
            >
              허용
            </button>
            <button
              type="button"
              className="link-button"
              title="선택한 도구 차단"
              onClick={() => void setToolsAllowed(pickedTools, false)}
            >
              차단
            </button>
            <button
              type="button"
              className="link-button"
              title="선택 반전 (Ctrl+Shift+I)"
              onClick={() =>
                selection.selectAll(visibleNames.filter((name) => !selection.selected.has(name)))
              }
            >
              반전
            </button>
            <button
              type="button"
              className="link-button with-icon"
              title="선택 해제 (Esc)"
              onClick={selection.clear}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        )}
      </aside>

      {stage === 'open' && <PanelResizer panel="mcp-tools" />}

      <section className="mcp-tool-workbench">
        {!isPhone && stage === 'hidden' && (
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
            testTagQueries={testTagQueries}
            onTestTagQueriesChange={setTestTagQueries}
            testTagCategory={testTagCategory}
            onTestTagCategoryChange={setTestTagCategory}
            testTagPrompt={testTagPrompt}
            onTestTagPromptChange={setTestTagPrompt}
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
