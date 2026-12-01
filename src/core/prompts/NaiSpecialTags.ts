import type { Tag } from './TagSearch';

export type NaiTagGroup = {
  label: string;
  tags: readonly string[];
  note?: string;
};

/** NovelAI V5 공식 문서(docs.novelai.net) 기준 지원 특수 태그·문법. 설정 › 태그 탭과 자동완성이 함께 쓴다. */
export const NAI_V5_TAG_GROUPS: readonly NaiTagGroup[] = [
  {
    label: '복잡도 (V5)',
    tags: ['low complexity', 'medium complexity', 'high complexity', 'ultra complexity'],
  },
  {
    label: '투명 · 알파 (V5)',
    tags: ['transparent background', 'has alpha', 'alpha transparency'],
  },
  {
    label: '비주얼 노벨 (V5)',
    tags: [
      'visual novel art',
      'visual novel bg',
      'visual novel cg',
      'visual novel chibi',
      'visual novel sprite',
    ],
  },
  {
    label: '화풍 · 표현 (V5)',
    tags: ['depthness', 'attractive male', 'meta:novel era', 'meta:golden era'],
  },
  {
    label: '품질',
    tags: [
      'masterpiece',
      'best quality',
      'amazing quality',
      'great quality',
      'good quality',
      'normal quality',
      'bad quality',
      'worst quality',
    ],
  },
  {
    label: '미적',
    tags: ['top aesthetic', 'very aesthetic', 'aesthetic', 'displeasing', 'very displeasing'],
  },
  {
    label: '데이터셋',
    tags: ['fur dataset', 'background dataset'],
    note: '상위 프롬프트 맨 앞',
  },
  {
    label: '연도 · 화풍',
    tags: ['year 2005 … year 2026'],
    note: '예: year 2024, year 2025, year 2026',
  },
  {
    label: '작가 · 등급',
    tags: [
      'artist:<작가명>',
      'rating:general',
      'rating:sensitive',
      'rating:questionable',
      'rating:explicit',
      'nsfw',
      'sfw',
    ],
  },
  {
    label: '텍스트 (V5)',
    tags: ['Text: <문구>', 'no text'],
    note: 'Text:는 기본 프롬프트 맨 끝',
  },
  {
    label: '캐릭터 상호작용',
    tags: ['source#<행동>', 'target#<행동>', 'mutual#<행동>'],
  },
  {
    label: '가중치 · 선택',
    tags: ['{강조}', '[약화]', '1.5::강조::', '-1::약화::', '||후보1|후보2||'],
  },
];

const YEAR_TAGS: Tag[] = Array.from({ length: 22 }, (_, index) => ({
  name: `year ${2026 - index}`,
  category: 6,
  count: 0,
  aliases: [],
}));

function naiTag(name: string, aliases: string[] = []): Tag {
  return { name, category: 6, count: 0, aliases };
}

/** Danbooru CSV에 없거나 NovelAI 전용인 태그 목록. 자동완성 병합 시 기존 CSV에 같은 이름이 있으면 중복 추가하지 않는다. */
export const NAI_AUTOCOMPLETE_TAGS: readonly Tag[] = [
  naiTag('very aesthetic'),
  naiTag('masterpiece'),
  naiTag('best quality'),
  naiTag('amazing quality'),
  naiTag('great quality'),
  naiTag('good quality'),
  naiTag('normal quality'),
  naiTag('bad quality'),
  naiTag('worst quality'),
  naiTag('top aesthetic'),
  naiTag('aesthetic'),
  naiTag('displeasing'),
  naiTag('very displeasing'),
  naiTag('no text'),
  naiTag('low complexity', ['complexity']),
  naiTag('medium complexity', ['complexity']),
  naiTag('high complexity', ['complexity']),
  naiTag('ultra complexity', ['complexity']),
  naiTag('transparent background', ['tbg', 'transparent bg']),
  naiTag('has alpha', ['alpha']),
  naiTag('alpha transparency', ['alpha']),
  naiTag('depthness', ['shading']),
  naiTag('attractive male'),
  naiTag('meta:novel era', ['novel era']),
  naiTag('meta:golden era', ['golden era']),
  naiTag('visual novel art', ['vn art']),
  naiTag('visual novel bg', ['vn bg']),
  naiTag('visual novel cg', ['vn cg']),
  naiTag('visual novel chibi', ['vn chibi']),
  naiTag('visual novel sprite', ['vn sprite']),
  naiTag('fur dataset', ['furry']),
  naiTag('background dataset'),
  naiTag('rating:general', ['sfw']),
  naiTag('rating:sensitive'),
  naiTag('rating:questionable'),
  naiTag('rating:explicit', ['nsfw']),
  naiTag('nsfw'),
  naiTag('sfw'),
  naiTag('Text:'),
  naiTag('source#', ['interaction']),
  naiTag('target#', ['interaction']),
  naiTag('mutual#', ['interaction']),
  naiTag('location'),
  naiTag('white blank page'),
  ...YEAR_TAGS,
];
