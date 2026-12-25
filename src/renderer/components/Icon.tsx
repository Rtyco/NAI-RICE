import type { ReactNode } from 'react';

function gearPath(teeth = 8, outer = 9.5, inner = 7.2): string {
  const points: string[] = [];
  const step = (Math.PI * 2) / (teeth * 4);
  for (let index = 0; index < teeth * 4; index += 1) {
    const radius = index % 4 < 2 ? outer : inner;
    const angle = index * step - step / 2;
    points.push(
      `${(12 + radius * Math.cos(angle)).toFixed(2)} ${(12 + radius * Math.sin(angle)).toFixed(2)}`,
    );
  }
  return `M${points.join('L')}Z`;
}

const GEAR = gearPath();

/** 24×24 격자, 같은 굵기의 선, 색은 글자색. */
const ICONS = {
  settings: (
    <>
      <path d={GEAR} />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  preset: (
    <>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </>
  ),
  character: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  emotion: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2" />
      <path d="M9 9.5h.01M15 9.5h.01" strokeWidth="2.6" />
    </>
  ),
  reference: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="m3 18 5-5 4 4 3-3 6 6" />
    </>
  ),
  project: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="8" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
      <rect x="13" y="13" width="8" height="8" rx="1.5" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  // 다듬기(upscale)의 오른쪽 위 화살표와 겹치지 않게 아래로 받는 모양
  export: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16Zm9-13 4 4" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h8" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  'chevron-left': <path d="m15 6-6 6 6 6" />,
  swap: <path d="M7 4 4 7l3 3M4 7h13M17 14l3 3-3 3M20 17H7" />,
  prompt: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9h10M7 13h10M7 17h5" />
    </>
  ),
  'prompt-negative': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M8 12h8" />
    </>
  ),
  empty: (
    <>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M5 19 19 5" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15Z" />
      <path d="M10 21h4" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" />
    </>
  ),
  sidebar: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  'panel-right': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  refresh: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />,
  output: <path d="M4 6h16M4 12h10M4 18h7M17 15l3 3-3 3" />,
  tag: (
    <>
      <path d="M3 12V4h8l10 10-8 8Z" />
      <circle cx="7.5" cy="8.5" r="1.5" />
    </>
  ),
  storage: (
    <>
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </>
  ),
  account: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M3 10h18M7 15h4" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.3-.3-.3-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z" />
      <circle cx="7.5" cy="11" r="1.2" />
      <circle cx="10.5" cy="7" r="1.2" />
      <circle cx="15" cy="7.5" r="1.2" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5h.01" />
    </>
  ),
  images: (
    <>
      <rect x="7" y="3" width="14" height="14" rx="2" />
      <path d="M3 7v12a2 2 0 0 0 2 2h12" />
      <path d="m7 13 4-4 4 4 2-2 4 4" />
    </>
  ),
  sparkle: (
    <>
      <path d="M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6L10 16.5l-1.6-4.9L3.5 10l4.9-1.6Z" />
      <path d="M18 14l.8 2.2 2.2.8-2.2.8L18 20l-.8-2.2L15 17l2.2-.8Z" />
    </>
  ),
  'check-square': (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  square: <rect x="3.5" y="3.5" width="17" height="17" rx="3" />,
  'ratio-portrait': <rect x="6.5" y="3.5" width="11" height="17" rx="2" />,
  'ratio-landscape': <rect x="3.5" y="6.5" width="17" height="11" rx="2" />,
  'ratio-square': <rect x="5" y="5" width="14" height="14" rx="2" />,
  circle: <circle cx="12" cy="12" r="8.5" />,
  'select-all': (
    <>
      <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  transform: (
    <>
      <rect x="6" y="6" width="12" height="12" />
      <path d="M3 3h3v3H3zM18 3h3v3h-3zM3 18h3v3H3zM18 18h3v3h-3z" />
    </>
  ),
  center: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
    </>
  ),
  pen: <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1ZM14.5 6.5l3 3" />,
  bucket: (
    <>
      <path d="m5 11 7-7 7.5 7.5-7 7a2 2 0 0 1-2.8 0L5 13.8a2 2 0 0 1 0-2.8Z" />
      <path d="M5 12h14M20 15.5s1.5 1.9 1.5 3a1.5 1.5 0 0 1-3 0c0-1.1 1.5-3 1.5-3Z" />
    </>
  ),
  eyedropper: (
    <path d="m14 7 3 3M4 20l1.5-.5L16 9l-1-1L4.5 18.5 4 20ZM15.5 4.5a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L17 11l-4-4 2.5-2.5Z" />
  ),
  eraser: (
    <path d="M8 20 3.5 15.5a1.5 1.5 0 0 1 0-2.1L13.4 3.5a1.5 1.5 0 0 1 2.1 0l5 5a1.5 1.5 0 0 1 0 2.1L11 20ZM8 20h12M9 8l7 7" />
  ),
  brush: (
    <>
      <path d="M20.5 3.5 11 13" />
      <path d="M11 13c-2.3-1.2-5-.1-5.5 2.6-.3 1.6-1 2.6-2.5 3.4 3.4 1 7.2.4 8.5-2.2.8-1.6.4-3.1-.5-3.8Z" />
    </>
  ),
  portrait: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <circle cx="12" cy="10" r="3" />
      <path d="M7 18c.8-2.4 2.7-3.6 5-3.6s4.2 1.2 5 3.6" />
    </>
  ),
  vibe: (
    <>
      <path d="M3 9c2-3 4-3 6 0s4 3 6 0 4-3 6 0" />
      <path d="M3 15c2-3 4-3 6 0s4 3 6 0 4-3 6 0" />
    </>
  ),
  wand: (
    <>
      <path d="M4 20 15 9" />
      <path d="m13.5 7.5 3 3" />
      <path d="M18 3v3M16.5 4.5h3M20 10v2M19 11h2M10 3v2M9 4h2" />
    </>
  ),
  'border-line': (
    <>
      <rect x="6.5" y="3.5" width="11" height="17" rx="1.5" strokeDasharray="2.5 2.5" />
      <path d="M12 3.5v17" />
    </>
  ),
  upscale: (
    <>
      <rect x="3" y="10" width="11" height="11" rx="2" />
      <path d="M14 3h7v7M21 3l-8 8" />
    </>
  ),
  save: (
    <>
      <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
      <path d="M7 3v5h8M7 21v-7h10v7" />
    </>
  ),
  undo: <path d="M9 14 4 9l5-5M4 9h11a5.5 5.5 0 0 1 0 11h-4" />,
  star: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z" />,
  'zoom-in': (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.8-4.8M10.5 7.5v6M7.5 10.5h6" />
    </>
  ),
  'zoom-out': (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.8-4.8M7.5 10.5h6" />
    </>
  ),
  filmstrip: (
    <>
      <rect x="3" y="3.5" width="18" height="11" rx="2" />
      <path d="M3 19.5h4M10 19.5h4M17 19.5h4" />
    </>
  ),
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  // 생성(play)과 같은 떠 있는 창에 있어 막대를 붙였다.
  resume: <path d="M5 5.5v13M10 5.5v13l9-6.5z" />,
  pause: <path d="M9 5.5v13M15 5.5v13" />,
  // 네 모서리 꺾쇠는 크게 보기(expand)와 같아 보였다.
  focus: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M17 9l-3 3 3 3" />
    </>
  ),
  // 집중 모드를 켠 동안 focus 대신. 꺾쇠가 바깥을 향해 펼친다는 뜻이다.
  'focus-exit': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m10 9-3 3 3 3M14 9l3 3-3 3" />
    </>
  ),
  i2i: (
    <>
      <rect x="3" y="3" width="9" height="9" rx="1.5" />
      <rect x="12" y="12" width="9" height="9" rx="1.5" />
      <path d="M15 5.5h1.5a2 2 0 0 1 2 2V9M16.5 7.5l2 2 2-2" />
    </>
  ),
  strength: (
    <>
      <path d="M4 17a8 8 0 0 1 16 0" />
      <path d="m12 17 4-5" />
    </>
  ),
  noise: (
    <path
      d="M5 6h.01M11 5h.01M17 7h.01M8 10h.01M14 11h.01M19 12h.01M5 14h.01M10 16h.01M16 17h.01M7 19h.01M13 20h.01"
      strokeWidth="2.6"
    />
  ),
  text: <path d="M5 7V4h14v3M12 4v16M9 20h6" />,
  'clear-list': <path d="M4 6h12M4 12h8M4 18h6M15 14l5 5M20 14l-5 5" />,
  queue: (
    <>
      <rect x="4" y="4" width="16" height="5" rx="1.5" />
      <rect x="4" y="11" width="16" height="5" rx="1.5" />
      <path d="M6 20h12" />
    </>
  ),
  grip: (
    <>
      <circle cx="9" cy="6" r="1" />
      <circle cx="15" cy="6" r="1" />
      <circle cx="9" cy="12" r="1" />
      <circle cx="15" cy="12" r="1" />
      <circle cx="9" cy="18" r="1" />
      <circle cx="15" cy="18" r="1" />
    </>
  ),
  // 조절 막대 모양은 생성 설정(preset)과 같아 보여 같은 기능으로 읽혔다.
  'input-panel': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M13 4v16M16 8.5h2M16 12h2M16 15.5h2" />
    </>
  ),
  // 가운데 분리선과 양쪽 화살표로 A/B 비교를 나타낸다(grid·i2i·swap과 구분).
  compare: <path d="M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4" />,
  // 비교 기준 고정용 압정(위치 칩의 지도 핀 pin과 구분).
  tack: <path d="m13.5 4.5 6 6m-5-5-6 6m9-3-6 6m-4.5-4.5 7 7m-3.5-3.5L4 20" />,
  // 중앙 허브와 3방향 노드(외부 MCP 에이전트 연결). settings·sparkle·storage와 구분.
  mcp: (
    <>
      <circle cx="12" cy="12" r="2.6" />
      <circle cx="12" cy="4.5" r="1.9" />
      <circle cx="5.5" cy="18" r="1.9" />
      <circle cx="18.5" cy="18" r="1.9" />
      <path d="M12 6.4v3M10 13.8 7 16.6M14 13.8l3 2.8" />
    </>
  ),
  shield: <path d="M12 3 5 6v5.5c0 4.6 3 7.9 7 9.5 4-1.6 7-4.9 7-9.5V6Z" />,
  // 내장 AI 에이전트 서랍(말풍선 + 내부 다이아몬드). mcp·sparkle·settings와 구분.
  agent: (
    <>
      <path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-4 3.5V17H7a3 3 0 0 1-3-3Z" />
      <path d="m12 6.8 1.5 2.7 2.7 1.5-2.7 1.5L12 15.2l-1.5-2.7L7.8 11l2.7-1.5Z" />
    </>
  ),
  // Risu 캐릭터 카드 편집 탭(가로 프로필 카드). portrait·reference와 구분.
  card: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.2" />
      <circle cx="8.5" cy="10.5" r="1.9" />
      <path d="M5.7 15.6c.6-1.4 1.6-2 2.8-2s2.2.6 2.8 2M14 9.5h4.2M14 13h4.2M14 16h2.8" />
    </>
  ),
  // AI 에이전트 대화 기록 목록(시계 원판과 시침·분침). refresh·info와 구분.
  history: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3.2 2" />
    </>
  ),
  // 특정 메시지에서 대화 분기(가지치기 브랜치). mcp·swap과 구분.
  fork: (
    <>
      <circle cx="7" cy="6" r="2" />
      <circle cx="17" cy="6" r="2" />
      <circle cx="7" cy="18" r="2" />
      <path d="M7 8v8M17 8c0 4-3 5-10 5" />
    </>
  ),
  // 대화 컨텍스트 압축(위아래 화살표가 중앙선으로 모이는 모양). focus·compare와 구분.
  compact: <path d="M4 12h16M12 3v5.5M9 5.5 12 8.5l3-3M12 21v-5.5M9 18.5 12 15.5l3 3" />,
  // 모바일 · Docker 원격 접속 설정 탭(상단 수화구와 하단 홈 표시가 있는 세로 스마트폰). ratio-portrait·portrait와 구분.
  mobile: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.2" />
      <path d="M10.5 5.5h3M11.5 18.5h1" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={`icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}
