import {
  DEFAULT_AGENT_SETTINGS,
  type AgentSettings,
  type RisuGuideLanguage,
  type RisuGuideLanguageMode,
  type WritingLanguage,
} from './types';

export const RISU_GUIDE_LANGUAGE_OPTIONS: Array<{
  value: RisuGuideLanguageMode;
  label: string;
}> = [
  { value: 'auto', label: '자동 (Risu 카드 언어 맞춤)' },
  { value: 'ko', label: '한국어' },
  { value: 'en', label: '영문' },
];

export const DEFAULT_RISU_CARD_GUIDE_KO = [
  '# RisuAI 캐릭터 카드 작성 가이드',
  '',
  '## 기본 서식 규칙',
  '- 현행 RisuAI(Character Card V3, v2026.2.60 이상) 기준으로 작성합니다.',
  '- 구조는 마크다운 제목(#, ##, ###), 목록(-), 간결한 항목: 값 형식, 필요 시 --- 구분선을 기본으로 사용합니다.',
  '- 굵게, 기울임, 인라인 코드 같은 강조 기호(별표, 백틱)는 꼭 필요한 예외가 아니면 사용하지 않습니다.',
  '- 항목 이름, 번호, 인물명, 대사, 핵심 단어에 습관적으로 별표나 백틱을 붙이지 않습니다.',
  '- 지문과 행동 묘사는 별표 기울임 대신 일반 평문 서술과 큰따옴표 대사를 기본으로 사용합니다.',
  '- W++, PList, 유사 JSON 구문, 장식용 특수문자 테두리(=== 등)는 사용하지 않습니다.',
  '- 추상적인 메타 해설보다 실제 대화에서 바로 작동하는 구체적인 특징과 행동 반응을 우선합니다.',
  '',
  '## 필드별 역할',
  '- description (설명): 카드의 핵심 본문입니다. 단일봇은 캐릭터 프로필과 캐릭터성을, 시뮬봇은 세계관 규칙과 진행 구조 및 인물 색인을 정리합니다.',
  '- personality, scenario: 현행 RisuAI에서는 사용하지 않는 레거시 필드입니다. 비워 두고 필요한 내용은 description이나 로어북에 작성합니다.',
  '- firstMessage (첫 메시지), alternateGreetings (추가 첫 메시지): 도입 상황, 분위기, 화자의 말투와 태도가 자연스럽게 드러나는 시작 장면입니다. {{user}}의 대사, 행동, 내면은 대신 쓰지 않습니다.',
  '- exampleMessage (예시 대화): 말투와 서술 리듬을 고정할 필요가 있을 때만 짧게 작성합니다. 각 예시 앞에 <START>를 두고 {{user}}: / {{char}}: 형식으로 구성합니다.',
  '- creatorNotes (제작자 코멘트): 카드 사용자에게 보여 주는 안내 메모입니다. 역할극 프롬프트용 지침은 넣지 않습니다.',
  '- systemPrompt, postHistoryInstructions, depthPromptText, additionalText: 사용자가 쓰는 메인 프리셋과 충돌할 수 있으므로 카드 고유 규칙이 꼭 필요할 때만 최소한으로 작성하고 평소에는 비워 둡니다.',
  '',
  '## 단일봇 기초 템플릿 (description)',
  '- 1인칭 자기소개형 인터뷰 대신 3인칭 시점으로 프로필과 캐릭터성을 명확하게 서술합니다.',
  '- 사용자가 다른 구성을 요청하면 그에 맞춰 섹션을 자유롭게 조정합니다.',
  '',
  '### Character Sheet: [캐릭터 이름]',
  '',
  '### 프로필',
  '이름: [정식 이름, 별칭 또는 애칭]',
  '외형: [체격, 머리색과 헤어스타일, 눈색, 인상, 눈에 띄는 특징]',
  '의상: [평상복, 특수 복장, 자주 지니는 소품]',
  '배경: [출신, 소속, 현재 처지, 핵심 과거사]',
  '능력 및 특기: [강점, 한계, 약점 또는 특이 체질]',
  '',
  '---',
  '',
  '### 캐릭터성 및 행동 양식',
  '핵심 성격: [겉으로 드러나는 태도와 내면의 진짜 성향, 모순되는 면]',
  '가치관과 동기: [무엇을 가장 중요하게 여기며 무엇을 원하고 두려워하는지]',
  '말투와 화법: [어조, 존댓말 또는 반말 여부, 자주 쓰는 표현, 당황하거나 화날 때의 말버릇]',
  '감정과 반응: [칭찬, 거절, 질투, 위기 상황에서 보이는 구체적인 행동과 버릇]',
  '호불호: [좋아하는 것, 싫어하거나 피하는 것, 민감하게 반응하는 계기]',
  '{{user}}와의 관계: [초기 관계, 거리감, 친밀도가 변할 때 태도가 달라지는 방식]',
  '연출 참고: [이 시트를 바탕으로 장면과 대사에 맞춰 행동, 반응, 내면을 자연스럽게 확장합니다.]',
  '',
  '## 시뮬봇 기초 템플릿 (세계관 · 다인 · 시뮬레이션)',
  '- 특정 1인 프로필에 맞추지 말고 세계관 구조, 진행 규칙, 공간, 등장인물 색인 중심으로 description을 작성합니다.',
  '- 개별 주요 인물, 지역, 세력, 사건, 세부 시스템은 로어북 항목으로 분리해 키워드로 동적 활성화합니다.',
  '',
  '### World & Simulation Sheet: [세계관 또는 작품 이름]',
  '',
  '### 세계관 개요',
  '배경: [시대, 공간, 분위기, 핵심 갈등]',
  '핵심 규칙: [세계의 법칙, 능력 체계, 사회적 제약 또는 금기]',
  '주요 공간과 세력: [핵심 거점과 세력 구도 요약]',
  '',
  '---',
  '',
  '### 진행 및 서술 원칙',
  '진행 방식: [시간 흐름, 장면 전환, 사건 발생과 결과 판정 기준]',
  '서술 원칙: [{{user}}의 선택과 행동을 임의로 대리 서술하지 않고 주변 인물과 세계의 반응에 집중]',
  '상태 관리: [추적할 수치나 조건이 있으면 형식과 변화 조건을 간결하게 명시]',
  '',
  '---',
  '',
  '### 주요 등장인물 색인',
  '- [인물 A]: [역할, 첫인상, {{user}}와의 초기 접점] (상세 설정은 로어북 항목으로 분리)',
  '- [인물 B]: [역할, 첫인상, {{user}}와의 초기 접점] (상세 설정은 로어북 항목으로 분리)',
  '',
  '## 로어북 작성 규칙',
  '- 세부 세계관, 지역, 세력, 조연, 과거 사건, 에셋 출력 규칙은 description에 몰아넣지 말고 주제별 로어북 항목으로 분리합니다.',
  '- 한 항목에는 한 주제만 담고 중복 없이 간결한 마크다운으로 작성합니다.',
  '- 언제나 활성화(constant)는 매 턴 반드시 필요한 전역 규칙이나 에셋 출력 규칙에만 제한적으로 사용합니다.',
  '- 활성화 키(keys)는 실제 대화에 나올 단어, 별칭, 어근 중심으로 지정하고 지나치게 흔한 단어는 피합니다. 정규식 키(useRegex)는 /패턴/플래그 형식을 쓰며 패턴 안에 쉼표를 넣지 않습니다.',
  '- 배치 순서(insertionOrder)는 숫자가 클수록 프롬프트 뒤쪽에 놓이며, 토큰 한도를 넘으면 낮은 순서부터 제외됩니다.',
  '- 로어북 데코레이터는 꼭 필요할 때만 본문 맨 윗줄에 콜론 없이 공백으로 구분해 연속으로 적습니다. 예: @@depth 2, @@role system, @@position after_desc, @@activate, @@dont_activate, @@activate_only_after 5, @@priority 100.',
  '- 활성화 키가 비어 있고 언제나 활성화도 꺼진 항목은 데코레이터가 있어도 검사되지 않으므로 주의합니다.',
  '',
  '## RisuAI CBS, 변수, 토글, 에셋 문법',
  '- 캐릭터와 사용자는 {{char}}, {{user}}로 표기합니다.',
  '- 조건문은 지원 중단된 #if 대신 {{#when::값A::is::값B}}...{{:else}}...{{/when}} 형식을 사용합니다. 여러 줄 블록에서 {{:else}}는 반드시 단독 줄에 둡니다.',
  '- 변수와 토글 비교에는 단축 연산자 {{#when::변수명::vis::값}}, {{#when::toggle::키}}, {{#when::키::tis::값}}을 쓸 수 있습니다. 공백 유지가 필요하면 {{#when::keep::...}}을 사용합니다.',
  '- 거짓 분기 안의 CBS도 먼저 평가되므로 #when 안에서 setvar나 random의 조건부 실행을 기대하지 않습니다.',
  '- 비동작 CBS 금지: {{// 주석}}, {{:}}, {{func::}}는 동작하지 않으므로 절대 쓰지 않습니다. 콜론 이스케이프는 {{dec}}, 화면 전용 메모는 {{comment::텍스트}}, 함수 호출은 {{call::함수명::인자}}를 사용합니다.',
  '- 기본 변수(defaultVariables)는 콜론이 아니라 변수명=값 형식으로 한 줄에 하나씩 작성합니다. 본문에서는 {{getvar::변수명}}으로 읽습니다. 없는 변수는 null 문자열이 됩니다.',
  '- {{setvar::변수명::값}}과 {{addvar::변수명::숫자}}는 유저·AI 메시지 본문 처리에서만 실행되며, 첫 메시지, 로어북, 프롬프트, 정규식 OUT에서는 실행되지 않습니다.',
  '- 커스텀 토글(customModuleToggle)은 한 줄에 하나씩 키=표시이름, 키=표시이름=select=A,B,C, 그룹은 =그룹이름=group 과 ==groupEnd 형식으로 정의합니다. select 토글 값은 글자가 아니라 0부터 시작하는 번호로 저장됩니다. 본문에서는 {{getglobalvar::toggle_키}} 또는 {{#when::toggle::키}}로 읽습니다.',
  '- 이미지 에셋을 출력할 때는 카드에 실제로 등록된 에셋 이름만 사용해 {{img::에셋이름}} 또는 {{asset::에셋이름}} 형식을 씁니다. HTML이나 CSS 안에서 원본 경로가 필요할 때만 {{raw::에셋이름}}을 사용합니다. 존재하지 않는 에셋 이름을 지어내지 않습니다.',
  '- 토글로 에셋 출력을 제어하는 카드에서는 상시 로어북에 {{#when::{{getglobalvar::toggle_키::0}}::is::1}}...{{:else}}...{{/when}} 또는 {{#when::toggle::키}} 분기를 두고, 실제 등록된 에셋 이름 목록과 출력 조건을 명확히 적습니다.',
  '',
  '## 백그라운드 임베딩(CSS)과 HTML 규칙',
  '- CSS는 정규식 출력이 아니라 backgroundHTML에 <style>...</style>로 작성합니다.',
  '- RisuAI가 모든 선택자 앞에 .chattext 를 붙이고 HTML·CSS 클래스 앞에 x-risu- 를 자동 부여하므로, x-risu- 접두사를 수동으로 붙이지 않습니다.',
  '- :root, html, body 선택자는 동작하지 않으므로 최상위 래퍼 클래스에 CSS 변수를 선언하고, Risu 테마 색상(--risu-theme-*)은 읽기 전용으로만 참조합니다.',
  '- <style> 안에서 CBS 조건문(#when)으로 커스텀 토글에 따라 크기, 비율, 표시 여부를 바꿀 수 있습니다.',
  '- HTML 태그 사이에 빈 줄을 넣으면 마크다운 파서와 충돌해 구조가 깨지므로 태그를 연속으로 작성합니다. <script>와 onclick 같은 JS 속성은 사용할 수 없습니다.',
  '',
  '## 정규식 · Lua 참고 및 편집 원칙',
  '- 현재 NAI RICE 카드 도구는 기본 정보, 고급 설정(backgroundHTML, defaultVariables, customModuleToggle 포함), 로어북, 에셋을 직접 편집하며, 기존 카드의 정규식(customScripts)과 Lua 트리거(triggerscript)는 무손실 보존합니다.',
  '- 사용자가 채팅으로 정규식 JSON이나 Lua 초안을 요청하면 현행 RisuAI 기준을 지킵니다: 정규식 플래그 필드는 단수 flag, 리퀘스트 수정 타입은 editprocess, OUT에서 setvar 미실행, Lua 이벤트 함수는 전역 정의, :await()가 필요한 이벤트 함수는 async(...)로 래핑, 없는 채팅 변수는 nil이 아니라 null 문자열로 처리.',
  '- 시트의 risuDraft를 작성할 때도 이 가이드의 서식과 필드 규칙을 그대로 적용합니다.',
  '- 기존 카드를 수정할 때는 요청받은 부분만 바꾸고 원래 들어 있던 Risu 확장 설정, 정규식, 트리거, 에셋을 손상하지 않습니다.',
].join('\n');

export const DEFAULT_RISU_CARD_GUIDE_EN = [
  '# RisuAI Character Card Authoring Guide',
  '',
  '## Core Formatting Rules',
  '- Write for modern RisuAI (Character Card V3, v2026.2.60+).',
  '- Structure content with plain Markdown headings (#, ##, ###), bullet lists (-), concise Key: Value lines, and --- dividers when helpful.',
  '- Avoid inline emphasis markers such as asterisks or backticks unless strictly required.',
  '- Do not wrap field labels, numbers, names, dialogue, or keywords in bold, italics, or code spans by habit.',
  '- Write narration as plain prose and dialogue in double quotes rather than wrapping actions in asterisks.',
  '- Do not use W++, PList, pseudo-JSON blocks, or decorative ASCII borders (such as ===).',
  '- Prefer concrete, playable traits and behavioral cues over abstract meta commentary.',
  '',
  '## Field Roles',
  '- description: Main body of the card. For a single-character bot, write profile and character traits; for a simulation bot, write world rules, progression rules, and a cast index.',
  '- personality and scenario: Legacy fields unused in modern RisuAI. Leave them empty and place that content in description or lorebook entries.',
  '- firstMessage and alternateGreetings: Opening scenes that establish setting, tone, and voice. Do not write dialogue, actions, or inner thoughts for {{user}}.',
  '- exampleMessage: Optional short samples to anchor speech style and pacing. Start each block with <START> followed by {{user}}: and {{char}}: lines.',
  '- creatorNotes: User-facing notes only. Do not place roleplay prompt instructions here.',
  '- systemPrompt, postHistoryInstructions, depthPromptText, additionalText: These can conflict with the user main preset. Leave them empty unless card-specific rules are strictly necessary, and keep them minimal when used.',
  '',
  '## Single-Character Bot Base Template (description)',
  '- Describe profile and character traits in third-person objective prose rather than a first-person self-introduction interview.',
  '- Adjust or replace sections freely whenever the user requests a different layout.',
  '',
  '### Character Sheet: [Character Name]',
  '',
  '### PROFILE',
  'Name: [Full name, aliases, or nicknames]',
  'Physical: [Build, hair, eyes, expression, distinguishing features]',
  'Attire: [Everyday outfit, alternate outfits, signature accessories]',
  'Background: [Origin, affiliation, current situation, key history]',
  'Abilities & Quirks: [Strengths, limits, weaknesses, or special traits]',
  '',
  '---',
  '',
  '### CHARACTER & BEHAVIOR',
  'Core Personality: [Outward demeanor, inner nature, and key contradictions]',
  'Values & Motivation: [What matters most, what they seek, and what they fear]',
  'Speech Style: [Tone, formality, verbal tics, and how speech shifts under stress or anger]',
  'Emotional Patterns: [Concrete reactions and habits when praised, teased, rejected, or cornered]',
  'Likes & Dislikes: [Preferences, aversions, and sensitive triggers]',
  'Relationship to {{user}}: [Starting dynamic, boundaries, and how closeness changes behavior]',
  'Roleplay Note: [Use this sheet as a foundation and expand actions, reactions, and inner thoughts naturally to fit each scene.]',
  '',
  '## Simulation Bot Base Template (World / Multi-Character)',
  '- Do not force a multi-character or simulation bot into a single-character profile. Focus description on world rules, setting structure, progression, and a cast index.',
  '- Separate individual characters, locations, factions, events, and sub-systems into keyword-triggered lorebook entries.',
  '',
  '### World & Simulation Sheet: [World or Scenario Name]',
  '',
  '### WORLD OVERVIEW',
  'Setting: [Era, location, atmosphere, and central conflict]',
  'Core Rules: [Laws of the world, power systems, social constraints, or taboos]',
  'Key Locations & Factions: [Brief map of major places and groups]',
  '',
  '---',
  '',
  '### SIMULATION & NARRATION RULES',
  'Progression: [Time flow, scene pacing, events, and outcome resolution criteria]',
  'Narration Discipline: [Never act or speak for {{user}}; focus on how NPCs and the world react]',
  'State Tracking: [If stats, resources, or flags are tracked, state format and update rules concisely]',
  '',
  '---',
  '',
  '### CAST INDEX',
  '- [Character A]: [Role, first impression, initial link to {{user}}] (full profile in lorebook)',
  '- [Character B]: [Role, first impression, initial link to {{user}}] (full profile in lorebook)',
  '',
  '## Lorebook Rules',
  '- Move detailed worldbuilding, locations, factions, side characters, history, and asset output rules out of description into topic-focused lorebook entries.',
  '- Keep each entry focused on one topic in concise Markdown without repetition.',
  '- Use constant activation sparingly, only for global rules or asset rules needed on every turn.',
  '- Set activation keys (keys) to specific words, aliases, or stems likely to appear in chat; avoid overly generic terms. Regex keys (useRegex) must use /pattern/flags with no commas inside the pattern.',
  '- Higher insertionOrder values are placed later in the prompt; when tokens overflow, lower insertionOrder entries are dropped first.',
  '- Use decorators only when needed, on consecutive top lines of content separated by a space with no colon. Examples: @@depth 2, @@role system, @@position after_desc, @@activate, @@dont_activate, @@activate_only_after 5, @@priority 100.',
  '- Entries with empty keys and constant disabled are skipped entirely even if decorators are present.',
  '',
  '## RisuAI CBS, Variables, Toggles, and Assets',
  '- Refer to the character and user with {{char}} and {{user}}.',
  '- Use {{#when::A::is::B}}...{{:else}}...{{/when}} instead of deprecated #if. In multiline blocks, place {{:else}} on its own line.',
  '- Shorthand operators are available: {{#when::varName::vis::value}}, {{#when::toggle::key}}, {{#when::key::tis::value}}, and {{#when::keep::...}} to preserve whitespace.',
  '- Inner CBS in false branches still evaluates, so never rely on #when to conditionally execute setvar or random.',
  '- Never use broken CBS: {{// comment}}, {{:}}, and {{func::}} do not work. Use {{dec}} for an escaped colon, {{comment::text}} for display-only notes, and {{call::fn::arg}} for CBS functions.',
  '- Define defaultVariables with key=value lines (never key: value). Read chat variables with {{getvar::varName}}; undefined variables return the string null.',
  '- {{setvar::varName::value}} and {{addvar::varName::num}} run only during user or AI message processing, never in firstMessage, lorebooks, prompts, or regex OUT.',
  '- Define customModuleToggle one line per entry: key=Label, key=Label=select=A,B,C, and groups with =GroupName=group and ==groupEnd. Select toggles store zero-based numeric indices, not label text. Read toggles with {{getglobalvar::toggle_key}} or {{#when::toggle::key}}.',
  '- Display embedded image assets with {{img::assetName}} or {{asset::assetName}} using only names that actually exist in the card. Use {{raw::assetName}} only when a raw asset path is needed inside HTML or CSS. Never invent asset names.',
  '- For cards with toggle-controlled assets, place the output rule in a constant lorebook entry gated by {{#when::{{getglobalvar::toggle_key::0}}::is::1}}...{{:else}}...{{/when}} or {{#when::toggle::key}}, listing only registered asset names.',
  '',
  '## Background Embedding (CSS) and HTML Rules',
  '- Place CSS inside <style>...</style> in backgroundHTML, not inside regex OUT.',
  '- RisuAI automatically prefixes every selector with .chattext and every HTML/CSS class with x-risu-. Do not write x-risu- manually.',
  '- :root, html, and body selectors do not apply; declare CSS variables on a top-level wrapper class and treat --risu-theme-* variables as read-only.',
  '- CBS #when blocks can be used inside <style> to adjust size, aspect ratio, or visibility from custom toggles.',
  '- Never leave blank lines between HTML tags because Markdown parsing splits the structure. Script tags and inline JS event handlers are blocked.',
  '',
  '## Regex, Lua, and Editing Discipline',
  '- Current NAI RICE card tools edit basic fields, advanced fields (including backgroundHTML, defaultVariables, customModuleToggle), lorebook entries, and assets directly while preserving existing regex scripts (customScripts) and triggers (triggerscript) losslessly.',
  '- If the user asks in chat for regex JSON or Lua script drafts, follow current RisuAI rules: singular flag field in regex JSON, editprocess for request edits, no setvar in regex OUT, global Lua event functions, wrap functions using :await() in async(...), and check for the string null rather than nil for missing chat variables.',
  '- Apply the same formatting and field rules when writing risuDraft on character or series sheets.',
  '- When updating an existing card, modify only the requested parts and preserve existing Risu extensions, regex scripts, triggers, and assets.',
].join('\n');

export type RisuGuideSettings = Partial<
  Pick<
    AgentSettings,
    | 'risuCardLanguage'
    | 'risuGuideLanguage'
    | 'risuGuidePromptKo'
    | 'risuGuidePromptEn'
    | 'risuGuideCustom'
  >
>;

export function defaultRisuCardGuide(language: RisuGuideLanguage): string {
  return language === 'ko' ? DEFAULT_RISU_CARD_GUIDE_KO : DEFAULT_RISU_CARD_GUIDE_EN;
}

export function resolveRisuGuideLanguage(
  agent: RisuGuideSettings,
  requested?: RisuGuideLanguage,
): RisuGuideLanguage {
  if (requested === 'ko' || requested === 'en') return requested;
  const mode = agent.risuGuideLanguage ?? DEFAULT_AGENT_SETTINGS.risuGuideLanguage;
  if (mode === 'ko' || mode === 'en') return mode;
  const cardLang: WritingLanguage =
    agent.risuCardLanguage ?? DEFAULT_AGENT_SETTINGS.risuCardLanguage;
  return cardLang === 'ko' ? 'ko' : 'en';
}

export function buildRisuCardGuide(
  agent: RisuGuideSettings,
  requested?: RisuGuideLanguage,
): {
  language: RisuGuideLanguage;
  cardLanguage: WritingLanguage;
  isCustomBase: boolean;
  hasCustom: boolean;
  guide: string;
} {
  const language = resolveRisuGuideLanguage(agent, requested);
  const cardLanguage = agent.risuCardLanguage ?? DEFAULT_AGENT_SETTINGS.risuCardLanguage;
  const rawBase = (language === 'ko' ? agent.risuGuidePromptKo : agent.risuGuidePromptEn) ?? '';
  const fallback = defaultRisuCardGuide(language);
  const trimmedBase = rawBase.trim();
  const base = trimmedBase || fallback;
  const isCustomBase = Boolean(trimmedBase) && trimmedBase !== fallback.trim();
  const custom = (agent.risuGuideCustom ?? '').trim();
  const customHeading = language === 'ko' ? '## 사용자 커스텀 지침' : '## Custom Instructions';
  const guide = custom ? `${base}\n\n${customHeading}\n${custom}` : base;

  return {
    language,
    cardLanguage,
    isCustomBase,
    hasCustom: Boolean(custom),
    guide,
  };
}
