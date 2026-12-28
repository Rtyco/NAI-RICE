import { useMemo } from 'react';
import { MCP_ACTIVITY_KIND_LABEL, mcpToolTitle } from '../../../core/ai/toolCatalog';
import type { McpToolInfo, McpToolTestResult } from '../../../core/ai/types';
import type { Project } from '../../../core/domain/types';
import { Icon } from '../../components/Icon';
import { toast } from '../../store';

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

const TAG_CATEGORIES = [
  { value: '', label: '전체' },
  { value: 'general', label: '일반 (general)' },
  { value: 'artist', label: '작가 (artist)' },
  { value: 'copyright', label: '작품 (copyright)' },
  { value: 'character', label: '캐릭터 (character)' },
  { value: 'meta', label: '메타 (meta)' },
  { value: 'nai', label: 'NovelAI (nai)' },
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

export function McpToolRunnerPanel({
  tool,
  blocked,
  reasons,
  projects,
  testProjectId,
  onTestProjectIdChange,
  testSection,
  onTestSectionChange,
  testLimit,
  onTestLimitChange,
  testTagQueries,
  onTestTagQueriesChange,
  testTagCategory,
  onTestTagCategoryChange,
  testTagPrompt,
  onTestTagPromptChange,
  running,
  result,
  onRunTest,
  onToggleAllowed,
}: {
  tool: McpToolInfo;
  blocked: boolean;
  reasons: string[];
  projects: Project[];
  testProjectId: string;
  onTestProjectIdChange: (value: string) => void;
  testSection: string;
  onTestSectionChange: (value: string) => void;
  testLimit: number;
  onTestLimitChange: (value: number) => void;
  testTagQueries: string;
  onTestTagQueriesChange: (value: string) => void;
  testTagCategory: string;
  onTestTagCategoryChange: (value: string) => void;
  testTagPrompt: string;
  onTestTagPromptChange: (value: string) => void;
  running: boolean;
  result?: McpToolTestResult;
  onRunTest: () => void;
  onToggleAllowed: () => void;
}) {
  const params = useMemo(() => extractParams(tool.inputSchema), [tool.inputSchema]);
  const formattedOutput = useMemo(() => {
    if (!result) return '';
    if (!result.ok) return result.error ?? '테스트 실행에 실패했습니다.';
    try {
      return JSON.stringify(result.data, null, 2);
    } catch {
      return String(result.data);
    }
  }, [result]);

  return (
    <>
      <div className="mcp-tool-header">
        <div className="mcp-tool-title-row">
          <span className={`mcp-kind-badge kind-${tool.kind}`}>
            {MCP_ACTIVITY_KIND_LABEL[tool.kind]}
          </span>
          <h2>{mcpToolTitle(tool.name)}</h2>
          <code className="mcp-tool-id-pill">{tool.name}</code>
          <span className={`pill ${blocked ? 'warn' : 'safe'}`}>
            {blocked ? reasons.join(' · ') : '허용됨'}
          </span>
          <div className="header-spacer" />
          <button
            type="button"
            className={blocked ? 'accent' : 'danger-quiet'}
            onClick={onToggleAllowed}
          >
            {blocked ? '차단 해제' : '이 도구 차단'}
          </button>
        </div>
        <p className="hint">{tool.description}</p>
      </div>

      {tool.readOnly ? (
        <div className="mcp-tool-runner">
          <div className="mcp-tool-runner-head">
            <b>읽기 테스트</b>
            <button
              type="button"
              className="accent with-icon"
              disabled={running}
              onClick={onRunTest}
            >
              <Icon name="play" size={13} /> {running ? '실행 중…' : '실행'}
            </button>
          </div>

          {(tool.name === 'get_project' || tool.name === 'get_scene_results') && (
            <div className="mcp-tool-inputs">
              <label className="stack-field">
                <span>작업</span>
                <select
                  value={testProjectId}
                  onChange={(event) => onTestProjectIdChange(event.target.value)}
                >
                  <option value="">선택…</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              {tool.name === 'get_scene_results' && (
                <label className="stack-field">
                  <span>조회 수</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={testLimit}
                    onChange={(event) =>
                      onTestLimitChange(Math.max(1, Math.min(100, Number(event.target.value) || 1)))
                    }
                  />
                </label>
              )}
            </div>
          )}

          {tool.name === 'get_agent_context' && (
            <div className="mcp-tool-inputs">
              <label className="stack-field">
                <span>최근 메시지 수</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={Math.min(50, testLimit)}
                  onChange={(event) =>
                    onTestLimitChange(Math.max(1, Math.min(50, Number(event.target.value) || 1)))
                  }
                />
              </label>
            </div>
          )}

          {tool.name === 'list_library' && (
            <div className="mcp-tool-inputs">
              <label className="stack-field">
                <span>섹션</span>
                <select
                  value={testSection}
                  onChange={(event) => onTestSectionChange(event.target.value)}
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

          {tool.name === 'search_danbooru_tags' && (
            <div className="mcp-tool-inputs">
              <label className="stack-field">
                <span>검색어 (쉼표 구분)</span>
                <input
                  type="text"
                  value={testTagQueries}
                  placeholder="gray hair, twin tails, blush"
                  onChange={(event) => onTestTagQueriesChange(event.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>분류</span>
                <select
                  value={testTagCategory}
                  onChange={(event) => onTestTagCategoryChange(event.target.value)}
                >
                  {TAG_CATEGORIES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="stack-field">
                <span>검색어당 개수</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={Math.min(30, testLimit)}
                  onChange={(event) =>
                    onTestLimitChange(Math.max(1, Math.min(30, Number(event.target.value) || 1)))
                  }
                />
              </label>
            </div>
          )}

          {tool.name === 'validate_prompt_tags' && (
            <div className="mcp-tool-inputs">
              <label className="stack-field mcp-tool-input-wide">
                <span>프롬프트</span>
                <textarea
                  className="mcp-tool-textarea"
                  rows={3}
                  value={testTagPrompt}
                  placeholder="1girl, solo, long_hair, 1.2::smiling::"
                  onChange={(event) => onTestTagPromptChange(event.target.value)}
                />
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
          <div className="mcp-param-table-wrap">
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
          </div>
        ) : (
          <p className="hint">파라미터 없음</p>
        )}
      </div>
    </>
  );
}
