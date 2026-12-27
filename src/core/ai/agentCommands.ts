import { cacheStatusLabel, formatCompactTokens, formatUsd } from './agentMetrics';
import { AGENT_PROMPT_STYLE_OPTIONS, promptStyleOption, writingLanguages } from './agentPrompt';
import { validateAgentEndpointUrl } from './agentSecurity';
import type {
  AgentPromptStyle,
  AgentSessionState,
  AgentSettings,
  RisuCardAttachment,
} from './types';

export type AgentSlashCommandId =
  'plan' | 'compact' | 'clear' | 'context' | 'style' | 'model' | 'help';

export type AgentSlashCommandDef = {
  id: AgentSlashCommandId;
  name: string;
  aliases?: string[];
  args?: string;
  label: string;
  insertText: string;
};

export const AGENT_SLASH_COMMANDS: AgentSlashCommandDef[] = [
  {
    id: 'plan',
    name: '/plan',
    aliases: ['/grill', '/grill-me'],
    args: '[요청]',
    label: '단계 선택 후 자동 실행',
    insertText: '/plan ',
  },
  {
    id: 'compact',
    name: '/compact',
    args: '[초점]',
    label: '대화 압축',
    insertText: '/compact ',
  },
  {
    id: 'clear',
    name: '/clear',
    aliases: ['/new'],
    label: '새 대화',
    insertText: '/clear',
  },
  {
    id: 'context',
    name: '/context',
    aliases: ['/status'],
    label: '컨텍스트 현황',
    insertText: '/context',
  },
  {
    id: 'style',
    name: '/style',
    args: '[char|scene] [단계]',
    label: '자연어 강도 변경',
    insertText: '/style ',
  },
  {
    id: 'model',
    name: '/model',
    args: '[모델ID]',
    label: '모델 전환',
    insertText: '/model ',
  },
  {
    id: 'help',
    name: '/help',
    label: '명령어 보기',
    insertText: '/help',
  },
];

export type ParsedSlashCommand =
  | { kind: 'plan'; request?: string }
  | { kind: 'compact'; focus?: string }
  | { kind: 'clear' }
  | { kind: 'context' }
  | {
      kind: 'style';
      target?: 'char' | 'scene' | 'both';
      style?: AgentPromptStyle;
      error?: string;
    }
  | { kind: 'model'; model?: string }
  | { kind: 'help' }
  | { kind: 'unknown'; command: string };

const STYLE_ALIASES: Record<string, AgentPromptStyle> = {
  'tags-only': 'tags-only',
  tagsonly: 'tags-only',
  only: 'tags-only',
  태그전용: 'tags-only',
  'tags-first': 'tags-first',
  tagsfirst: 'tags-first',
  first: 'tags-first',
  태그위주: 'tags-first',
  balanced: 'balanced',
  balance: 'balanced',
  균형: 'balanced',
  'natural-heavy': 'natural-heavy',
  naturalheavy: 'natural-heavy',
  natural: 'natural-heavy',
  자연어: 'natural-heavy',
  자연어중심: 'natural-heavy',
};

const TARGET_ALIASES: Record<string, 'char' | 'scene' | 'both'> = {
  char: 'char',
  character: 'char',
  캐릭터: 'char',
  scene: 'scene',
  씬: 'scene',
  both: 'both',
  all: 'both',
  전체: 'both',
};

function parseStyleValue(token: string): AgentPromptStyle | undefined {
  return STYLE_ALIASES[token.trim().toLowerCase()];
}

export function parseAgentSlashCommand(rawInput: string): ParsedSlashCommand | null {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('/')) return null;

  const firstSpace = trimmed.search(/\s/);
  const head = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();

  if (head === '/plan' || head === '/grill' || head === '/grill-me') {
    return { kind: 'plan', ...(rest ? { request: rest } : {}) };
  }
  if (head === '/compact') {
    return { kind: 'compact', ...(rest ? { focus: rest } : {}) };
  }
  if (head === '/clear' || head === '/new') {
    return { kind: 'clear' };
  }
  if (head === '/context' || head === '/status') {
    return { kind: 'context' };
  }
  if (head === '/help') {
    return { kind: 'help' };
  }
  if (head === '/model') {
    return { kind: 'model', ...(rest ? { model: rest } : {}) };
  }
  if (head === '/style') {
    if (!rest) return { kind: 'style' };
    const tokens = rest.split(/\s+/);
    if (tokens.length === 1) {
      const style = parseStyleValue(tokens[0]);
      if (style) return { kind: 'style', target: 'both', style };
      return {
        kind: 'style',
        error: `알 수 없는 단계입니다: ${tokens[0]} (tags-only · tags-first · balanced · natural-heavy)`,
      };
    }
    const target = TARGET_ALIASES[tokens[0].toLowerCase()];
    const style = parseStyleValue(tokens[1]);
    if (!target) {
      return {
        kind: 'style',
        error: `대상은 char, scene, both 중 하나여야 합니다: ${tokens[0]}`,
      };
    }
    if (!style) {
      return {
        kind: 'style',
        error: `알 수 없는 단계입니다: ${tokens[1]} (tags-only · tags-first · balanced · natural-heavy)`,
      };
    }
    return { kind: 'style', target, style };
  }

  return { kind: 'unknown', command: head };
}

export function matchSlashCommands(draft: string): AgentSlashCommandDef[] {
  if (!draft.startsWith('/') || draft.includes('\n')) return [];
  if (/\s/.test(draft)) return [];
  const query = draft.toLowerCase();
  return AGENT_SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.name.startsWith(query) ||
      (cmd.aliases?.some((alias) => alias.startsWith(query)) ?? false),
  );
}

export function formatSlashHelp(): string {
  const lines = AGENT_SLASH_COMMANDS.map((cmd) => {
    const usage = cmd.args ? `${cmd.name} ${cmd.args}` : cmd.name;
    const aliasText = cmd.aliases?.length ? ` (${cmd.aliases.join(', ')})` : '';
    return `${usage}${aliasText} — ${cmd.label}`;
  });
  return [
    '사용 가능한 명령어:',
    ...lines,
    '',
    '자연어 단계: tags-only · tags-first · balanced · natural-heavy',
  ].join('\n');
}

export function formatContextReport(input: {
  agent: AgentSettings;
  session: AgentSessionState;
  contextLabel: string;
  attachedCard?: RisuCardAttachment;
}): string {
  const { agent, session, contextLabel, attachedCard } = input;
  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  const trustLabel = !endpoint.ok
    ? 'URL 오류'
    : endpoint.trust === 'local'
      ? '로컬 (학습 없음)'
      : endpoint.trust === 'cloud-paid'
        ? agent.provider === 'vertex'
          ? 'Google Vertex AI'
          : '유료 API'
        : '외부 API (정책 주의)';

  const turns = session.conversationTurns ?? 0;
  const chars = session.estimatedChars ?? 0;
  const approxTokens = Math.round(chars / 3.5);
  const totalTokens = session.totalUsage.inputTokens + session.totalUsage.outputTokens;
  const metrics = session.metrics;
  const charStyle = promptStyleOption(agent.characterPromptStyle).shortLabel;
  const sceneStyle = promptStyleOption(agent.scenePromptStyle).shortLabel;
  const perms = [
    agent.autoApproveRead ? '읽기(자동)' : '읽기(확인)',
    agent.allowWrite ? (agent.autoApproveWrite ? '쓰기(자동)' : '쓰기') : null,
    agent.allowGenerate ? (agent.autoApproveGenerate ? '생성(자동)' : '생성') : null,
    agent.allowExport ? (agent.autoApproveExport ? '내보내기(자동)' : '내보내기') : null,
    agent.allowImageTransfer ? '이미지 전송' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const lines = [
    `모델: ${agent.model || '(미지정)'} · ${trustLabel}`,
    metrics
      ? `컨텍스트: ${formatCompactTokens(metrics.currentContextTokens)} / ${formatCompactTokens(metrics.contextWindow)} (${Math.round(metrics.usageRatio * 100)}%)${metrics.breakdown.calibrated ? '' : ' 추정'}`
      : `대화 버퍼: ${turns}턴 · 약 ${chars.toLocaleString()}자 (추정 ~${approxTokens.toLocaleString()} tok${session.compactedCount ? `, 압축 ${session.compactedCount}회` : ''})`,
  ];
  if (metrics) {
    const b = metrics.breakdown;
    const parts = [
      `지침 ${formatCompactTokens(b.system)}`,
      `도구 ${formatCompactTokens(b.tools)}`,
      b.user > 0 ? `사용자 ${formatCompactTokens(b.user)}` : '',
      b.attachments > 0 ? `카드·참고 ${formatCompactTokens(b.attachments)}` : '',
      b.assistant > 0 ? `응답 ${formatCompactTokens(b.assistant)}` : '',
      b.toolResults > 0 ? `도구결과 ${formatCompactTokens(b.toolResults)}` : '',
      b.images > 0 ? `이미지 ${formatCompactTokens(b.images)}` : '',
    ].filter(Boolean);
    lines.push(`항목별: ${parts.join(' · ')}`);
    lines.push(
      `대화 버퍼: ${turns}턴 · 약 ${chars.toLocaleString()}자${session.compactedCount ? ` (압축 ${session.compactedCount}회)` : ''}`,
    );
    const cacheText = cacheStatusLabel(metrics.cache.status, metrics.cache.lastHitRate);
    lines.push(
      `캐시: ${cacheText}${metrics.cache.totalReadTokens > 0 ? ` · 읽기 ${metrics.cache.totalReadTokens.toLocaleString()} / 쓰기 ${metrics.cache.totalWriteTokens.toLocaleString()} tok` : ''}`,
    );
    if (metrics.cost.source === 'local') {
      lines.push('비용: 로컬 (무료)');
    } else if (metrics.cost.source !== 'unknown') {
      lines.push(
        `비용: ${formatUsd(metrics.cost.totalUsd)}${metrics.cost.source === 'exact' ? ' (실측)' : ' (추정)'}${metrics.cost.savingsUsd > 0 ? ` · 캐시 절감 ${formatUsd(metrics.cost.savingsUsd)}` : ''}`,
      );
    }
  }
  lines.push(
    `누적 사용량: 입력 ${session.totalUsage.inputTokens.toLocaleString()} / 출력 ${session.totalUsage.outputTokens.toLocaleString()} (합계 ${totalTokens.toLocaleString()} tok)`,
    `화면 참고: ${agent.includeContext ? contextLabel : '꺼짐'}`,
    `첨부 카드: ${attachedCard ? `${attachedCard.name} (${attachedCard.format.toUpperCase()})` : '없음'}`,
    `자연어 제어: 캐릭터 ${charStyle} · 씬 ${sceneStyle}`,
    `허용 권한: ${perms || '없음'}`,
  );
  return lines.join('\n');
}

export function formatStyleSummary(agent: AgentSettings): string {
  const { sheet, card } = writingLanguages(agent);
  const charOpt = promptStyleOption(agent.characterPromptStyle);
  const sceneOpt = promptStyleOption(agent.scenePromptStyle);
  const choices = AGENT_PROMPT_STYLE_OPTIONS.map((item) => item.value).join(' · ');
  return [
    `현재 자연어 제어: 캐릭터 [${charOpt.shortLabel}] · 씬 [${sceneOpt.shortLabel}]`,
    `작성 언어 · 캐릭터 시트 [${sheet}] · Risu 카드 [${card}]`,
    `변경 예: /style char tags-only 또는 /style scene balanced`,
    `단계: ${choices}`,
  ].join('\n');
}
