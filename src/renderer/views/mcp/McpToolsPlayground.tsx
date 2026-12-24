import { useMemo, useState } from 'react';
import type { McpActivityKind, McpToolInfo, McpToolTestResult } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { mcpApi } from '../../desktop';
import { useMcpStore } from '../../mcpStore';
import { toast, useStore } from '../../store';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

const LIBRARY_SECTIONS = [
  { value: '', label: '전체 섹션' },
  { value: 'presets', label: '생성 설정 (presets)' },
  { value: 'characters', label: '캐릭터 (characters)' },
  { value: 'emotionSets', label: '씬 모음 (emotionSets)' },
  { value: 'pieceSets', label: '프롬프트 조각 (pieceSets)' },
  { value: 'characterReferences', label: '캐릭터 레퍼런스' },
  { value: 'vibes', label: '바이브 (vibes)' },
  { value: 'references', label: '인페인트 (references)' },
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

/**
 * Official MCP Inspector 스타일의 도구 카탈로그 및 읽기 전용 테스트 실행기.
 * 쓰기·생성 도구는 스키마와 권한 상태만 확인하고, 안전한 읽기 도구만 직접 테스트할 수 있다.
 */
export function McpToolsPlayground() {
  const tools = useMcpStore((state) => state.tools);
  const selectedToolName = useMcpStore((state) => state.selectedToolName);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const projects = useStore((state) => state.library!.projects);

  const [pickedName, setPickedName] = useState<string | undefined>(selectedToolName);
  const activeName = pickedName ?? selectedToolName ?? tools[0]?.name;
  const activeTool: McpToolInfo | undefined = tools.find((item) => item.name === activeName);

  const [testProjectId, setTestProjectId] = useState<string>(projects[0]?.id ?? '');
  const [testSection, setTestSection] = useState<string>('');
  const [testLimit, setTestLimit] = useState<number>(10);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpToolTestResult>();

  const groups = useMemo(
    () => [
      { label: '읽기 전용', items: tools.filter((tool) => tool.kind === 'read') },
      { label: '쓰기 (상태 변경)', items: tools.filter((tool) => tool.kind === 'write') },
      {
        label: '생성 · 내보내기',
        items: tools.filter((tool) => tool.kind === 'generate' || tool.kind === 'export'),
      },
    ],
    [tools],
  );

  const isBlockedByPolicy = (tool: McpToolInfo) =>
    (tool.kind === 'write' && !mcp.allowWrite) || (tool.kind === 'generate' && !mcp.allowGenerate);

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

  return (
    <div className="mcp-tools-layout">
      <aside className="mcp-tools-catalog" aria-label="MCP 도구 목록">
        {groups.map((group) => (
          <div key={group.label} className="mcp-catalog-group">
            <div className="mcp-catalog-head">
              <span>{group.label}</span>
              <small>{group.items.length}</small>
            </div>
            {group.items.map((tool) => {
              const blocked = isBlockedByPolicy(tool);
              return (
                <button
                  key={tool.name}
                  type="button"
                  className={`mcp-catalog-item ${activeTool?.name === tool.name ? 'active' : ''} ${blocked ? 'blocked' : ''}`}
                  onClick={() => {
                    setPickedName(tool.name);
                    setResult(undefined);
                  }}
                >
                  <span className={`mcp-kind-badge kind-${tool.kind}`}>
                    {KIND_LABEL[tool.kind]}
                  </span>
                  <code>{tool.name}</code>
                  {blocked && <small className="mcp-blocked-tag">차단됨</small>}
                </button>
              );
            })}
          </div>
        ))}
      </aside>

      <section className="mcp-tool-workbench">
        {activeTool ? (
          <>
            <div className="mcp-tool-header">
              <div className="mcp-tool-title-row">
                <span className={`mcp-kind-badge kind-${activeTool.kind}`}>
                  {KIND_LABEL[activeTool.kind]}
                </span>
                <h2>
                  <code>{activeTool.name}</code>
                </h2>
                {isBlockedByPolicy(activeTool) && (
                  <span className="pill warn">현재 권한 설정으로 차단됨</span>
                )}
              </div>
              <p className="hint">{activeTool.description}</p>
            </div>

            {activeTool.readOnly ? (
              <div className="mcp-tool-runner">
                <div className="mcp-tool-runner-head">
                  <b>읽기 도구 바로 테스트</b>
                  <button
                    type="button"
                    className="accent with-icon"
                    disabled={running}
                    onClick={() => void runReadTest()}
                  >
                    <Icon name="play" size={13} /> {running ? '실행 중…' : '테스트 실행'}
                  </button>
                </div>

                {(activeTool.name === 'get_project' || activeTool.name === 'get_scene_results') && (
                  <div className="mcp-tool-inputs">
                    <label className="stack-field">
                      <span>작업 (projectId)</span>
                      <select
                        value={testProjectId}
                        onChange={(event) => setTestProjectId(event.target.value)}
                      >
                        <option value="">작업 선택…</option>
                        {projects.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {activeTool.name === 'get_scene_results' && (
                      <label className="stack-field">
                        <span>조회 개수 (limit)</span>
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
                      <span>라이브러리 섹션 (section)</span>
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
                        {result.ok ? `응답 성공 · ${result.durationMs}ms` : '오류'}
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
                <span>
                  데이터를 수정하거나 생성을 실행하는 도구는 오동작을 막기 위해 연결된 AI
                  클라이언트에서만 호출할 수 있습니다.
                </span>
              </div>
            )}

            <div className="mcp-param-section">
              <b>입력 파라미터 스키마</b>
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
                <p className="hint">입력 파라미터가 필요 없는 도구입니다.</p>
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
