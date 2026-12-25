import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type {
  McpActivityKind,
  McpSettings,
  McpToolInfo,
  McpToolTestResult,
} from '../../../core/ai/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { Icon } from '../../components/Icon';
import { mcpApi } from '../../desktop';
import { useMcpStore } from '../../mcpStore';
import { confirmRisuCardAiWarning } from '../../risuWarning';
import { toast, useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

const RISU_TOOLS = new Set(['get_open_risu_card', 'update_open_risu_card', 'add_risu_asset']);

const LIBRARY_SECTIONS = [
  { value: '', label: '전체' },
  { value: 'presets', label: '생성 설정' },
  { value: 'characters', label: '캐릭터' },
  { value: 'emotionSets', label: '씬 모음' },
  { value: 'pieceSets', label: '프롬프트 조각' },
  { value: 'characterReferences', label: '캐릭터 레퍼런스' },
  { value: 'vibes', label: '바이브' },
  { value: 'references', label: '인페인트' },
  { value: 'folderBriefs', label: '시리즈 시트' },
];

type ParamSpec = {
  name: string;
  type: string;
  required: boolean;
  description: string;
};

function extractParams(schema: Record<string, unknown>): ParamSpec[] {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  return Object.entries(properties).map(([name, prop]) => ({
    name,
    type: Array.isArray(prop.type)
      ? prop.type.join(' | ')
      : typeof prop.type === 'string'
        ? prop.type
        : 'any',
    required: required.has(name),
    description: typeof prop.description === 'string' ? prop.description : '',
  }));
}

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

  const [query, setQuery] = useState('');
  const [pickedName, setPickedName] = useState<string | undefined>(selectedToolName);
  const [testProjectId, setTestProjectId] = useState<string>(projects[0]?.id ?? '');
  const [testSection, setTestSection] = useState<string>('');
  const [testLimit, setTestLimit] = useState<number>(10);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpToolTestResult>();
  const anchorRef = useRef<string>(undefined);

  const patchMcp = (patch: Partial<McpSettings>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(q) ||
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

  /** 대상 도구 목록을 한꺼번에 허용 또는 차단한다. 상위 범주 권한이 꺼져 있을 때도 대상 외 도구는 유지한다. */
  const setToolsAllowed = async (targets: McpToolInfo[], allow: boolean) => {
    if (!targets.length) return;
    if (!allow) {
      const nextDisabled = new Set(mcp.disabledTools);
      for (const tool of targets) nextDisabled.add(tool.name);
      patchMcp({ disabledTools: [...nextDisabled] });
      return;
    }

    const targetNames = new Set(targets.map((tool) => tool.name));
    const needsRisuUnlock = targets.some((tool) => blockStateOf(tool, mcp).risu);
    if (needsRisuUnlock) {
      const ok = await confirmRisuCardAiWarning({ channel: 'mcp', force: true });
      if (!ok) return;
    }

    const nextDisabled = new Set(mcp.disabledTools);
    const patch: Partial<McpSettings> = {};
    if (needsRisuUnlock) {
      patch.allowRisuCardRead = true;
      for (const name of RISU_TOOLS) {
        if (!targetNames.has(name)) nextDisabled.add(name);
      }
    }
    if (targets.some((tool) => blockStateOf(tool, mcp).write)) {
      patch.allowWrite = true;
      for (const item of tools) {
        if (item.kind === 'write' && !targetNames.has(item.name)) nextDisabled.add(item.name);
      }
    }
    if (targets.some((tool) => blockStateOf(tool, mcp).generate)) {
      patch.allowGenerate = true;
    }
    for (const tool of targets) nextDisabled.delete(tool.name);
    patch.disabledTools = [...nextDisabled];
    patchMcp(patch);
  };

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
    const state = blockStateOf(tool, mcp);
    if (state.risu) {
      const ok = await confirmRisuCardAiWarning({ channel: 'mcp', force: true });
      if (!ok) return;
    }
    const patch: Partial<McpSettings> = {
      disabledTools: tools.filter((item) => item.name !== tool.name).map((item) => item.name),
    };
    if (state.risu) patch.allowRisuCardRead = true;
    if (state.write) patch.allowWrite = true;
    if (state.generate) patch.allowGenerate = true;
    patchMcp(patch);
  };

  const clearIndividualBlocks = () => {
    patchMcp({ disabledTools: [] });
    toast('개별 도구 차단을 모두 해제했습니다.');
  };

  const selectTool = (name: string) => {
    setPickedName(name);
    setResult(undefined);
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
        disabled: visibleOrdered.length === 0 || visibleAllowedCount === visibleOrdered.length,
        onSelect: () => void setToolsAllowed(visibleOrdered, true),
      },
      {
        label: query.trim() ? '표시된 도구 모두 차단' : '모두 차단',
        accessKey: 'D',
        disabled: visibleAllowedCount === 0,
        onSelect: () => void setToolsAllowed(visibleOrdered, false),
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

  const formattedOutput = useMemo(() => {
    if (!result) return '';
    if (!result.ok) return result.error ?? '테스트 실행에 실패했습니다.';
    try {
      return JSON.stringify(result.data, null, 2);
    } catch {
      return String(result.data);
    }
  }, [result]);

  const params = activeTool ? extractParams(activeTool.inputSchema) : [];
  const activeBlock = activeTool ? blockStateOf(activeTool, mcp) : undefined;
  const filtering = Boolean(query.trim());

  return (
    <div className="mcp-tools-layout">
      <aside className="mcp-tools-catalog" aria-label="MCP 도구 목록">
        <div className="mcp-catalog-top">
          <div className="mcp-catalog-toolbar">
            <small>
              {filtering
                ? `표시 ${visibleAllowedCount}/${visibleOrdered.length} · 전체 ${allowedCount}/${tools.length}`
                : `허용 ${allowedCount}/${tools.length}`}
            </small>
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
          className="mcp-catalog-scroll"
          tabIndex={0}
          role="listbox"
          aria-label="MCP 도구"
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
                  return (
                    <div
                      key={tool.name}
                      role="option"
                      aria-selected={activeTool?.name === tool.name}
                      className={`mcp-catalog-row ${activeTool?.name === tool.name ? 'active' : ''} ${block.blocked ? 'blocked' : ''}`}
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
                        onClick={() => selectTool(tool.name)}
                      >
                        <span className={`mcp-kind-badge kind-${tool.kind}`}>
                          {KIND_LABEL[tool.kind]}
                        </span>
                        <code>{tool.name}</code>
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
        </div>
      </aside>

      <section className="mcp-tool-workbench">
        {activeTool && activeBlock ? (
          <>
            <div className="mcp-tool-header">
              <div className="mcp-tool-title-row">
                <span className={`mcp-kind-badge kind-${activeTool.kind}`}>
                  {KIND_LABEL[activeTool.kind]}
                </span>
                <h2>
                  <code>{activeTool.name}</code>
                </h2>
                <span className={`pill ${activeBlock.blocked ? 'warn' : 'safe'}`}>
                  {activeBlock.blocked ? activeBlock.reasons.join(' · ') : '허용됨'}
                </span>
                <div className="header-spacer" />
                <button
                  type="button"
                  className={activeBlock.blocked ? 'accent' : 'danger-quiet'}
                  onClick={() => void toggleToolAllowed(activeTool)}
                >
                  {activeBlock.blocked ? '차단 해제' : '이 도구 차단'}
                </button>
              </div>
              <p className="hint">{activeTool.description}</p>
            </div>

            {activeTool.readOnly ? (
              <div className="mcp-tool-runner">
                <div className="mcp-tool-runner-head">
                  <b>읽기 테스트</b>
                  <button
                    type="button"
                    className="accent with-icon"
                    disabled={running}
                    onClick={() => void runReadTest()}
                  >
                    <Icon name="play" size={13} /> {running ? '실행 중…' : '실행'}
                  </button>
                </div>

                {(activeTool.name === 'get_project' || activeTool.name === 'get_scene_results') && (
                  <div className="mcp-tool-inputs">
                    <label className="stack-field">
                      <span>작업</span>
                      <select
                        value={testProjectId}
                        onChange={(event) => setTestProjectId(event.target.value)}
                      >
                        <option value="">선택…</option>
                        {projects.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {activeTool.name === 'get_scene_results' && (
                      <label className="stack-field">
                        <span>조회 수</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={testLimit}
                          onChange={(event) =>
                            setTestLimit(
                              Math.max(1, Math.min(100, Number(event.target.value) || 1)),
                            )
                          }
                        />
                      </label>
                    )}
                  </div>
                )}

                {activeTool.name === 'list_library' && (
                  <div className="mcp-tool-inputs">
                    <label className="stack-field">
                      <span>섹션</span>
                      <select
                        value={testSection}
                        onChange={(event) => setTestSection(event.target.value)}
                      >
                        {LIBRARY_SECTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {result && (
                  <div className="mcp-tool-output">
                    <div className="mcp-json-head">
                      <small className={result.ok ? 'ok' : 'error'}>
                        {result.ok ? `${result.durationMs}ms` : '오류'}
                      </small>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(formattedOutput)
                            .then(() => toast('응답 JSON을 복사했습니다.'))
                        }
                      >
                        복사
                      </button>
                    </div>
                    <pre className="mcp-json-pre">{formattedOutput}</pre>
                  </div>
                )}
              </div>
            ) : (
              <div className="mcp-tool-readonly-note">
                <Icon name="shield" size={14} />
                <span>읽기 전용 도구만 테스트할 수 있습니다.</span>
              </div>
            )}

            <div className="mcp-param-section">
              <b>파라미터</b>
              {params.length ? (
                <table className="mcp-param-table">
                  <thead>
                    <tr>
                      <th>이름</th>
                      <th>형식</th>
                      <th>필수</th>
                      <th>설명</th>
                    </tr>
                  </thead>
                  <tbody>
                    {params.map((param) => (
                      <tr key={param.name}>
                        <td>
                          <code>{param.name}</code>
                        </td>
                        <td>
                          <code>{param.type}</code>
                        </td>
                        <td>{param.required ? '필수' : '선택'}</td>
                        <td>{param.description || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="hint">파라미터 없음</p>
              )}
            </div>
          </>
        ) : (
          <p className="hint pad">도구 목록을 불러오는 중입니다.</p>
        )}
      </section>
    </div>
  );
}
