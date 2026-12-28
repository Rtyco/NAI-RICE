import type { McpActivityKind } from './types';

export const RISU_CARD_TOOL_NAMES: ReadonlySet<string> = new Set([
  'get_open_risu_card',
  'update_open_risu_card',
  'add_risu_asset',
]);

export const AGENT_CONTEXT_TOOL_NAMES: ReadonlySet<string> = new Set(['get_agent_context']);

export const MCP_ACTIVITY_KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

const MCP_TOOL_TITLE: Record<string, string> = {
  list_projects: '작업 목록 조회',
  get_project: '작업 상세 조회',
  list_library: '라이브러리 조회',
  get_queue_status: '생성 큐 상태 조회',
  get_scene_results: '씬 생성 결과 조회',
  get_agent_context: '내장 에이전트 컨텍스트 조회',
  search_danbooru_tags: 'Danbooru 태그 사전 검색',
  validate_prompt_tags: '프롬프트 태그 사전 검증',
  create_project: '새 작업 만들기',
  update_project: '작업 구성 수정',
  upsert_character: '캐릭터 · 시트 저장',
  upsert_folder_brief: '시리즈 시트 저장',
  upsert_emotion_set: '씬 모음 저장',
  upsert_piece_set: '프롬프트 조각 저장',
  set_favorite: '대표 이미지 지정',
  enqueue_scenes: '씬 생성 큐 등록',
  export_project: '씬 이미지 내보내기',
  get_risu_card_guide: 'Risu 카드 작성 가이드 조회',
  get_open_risu_card: '열린 Risu 카드 조회',
  update_open_risu_card: '열린 Risu 카드 수정',
  import_scene_result: '외부 이미지 씬 등록',
  add_risu_asset: 'Risu 카드 에셋 추가',
  build_risu_card_from_sheet: '시트로 Risu 카드 생성',
  ask_plan: '작업 단계 계획 확인',
};

export function mcpToolTitle(name: string): string {
  return MCP_TOOL_TITLE[name] ?? name;
}
