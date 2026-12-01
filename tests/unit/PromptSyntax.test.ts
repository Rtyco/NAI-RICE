import { describe, expect, it } from 'vitest';
import { analyzePrompt, weightAt } from '../../src/core/prompts/PromptSyntax';

const messages = (text: string) => analyzePrompt(text).issues.map((issue) => issue.message);

describe('analyzePrompt', () => {
  it('짝이 맞는 괄호와 가중치는 문제없어', () => {
    expect(messages('1girl, {{smile}}, [blush], 1.5::rain, night ::, -1::hat ::')).toEqual([]);
  });

  it('닫히지 않은 괄호와 짝 없는 닫는 괄호를 찾아', () => {
    expect(messages('{{smile}, blush')).toEqual(['닫히지 않은 {']);
    expect(messages('smile}}')).toEqual(['짝이 없는 }', '짝이 없는 }']);
    expect(messages('{[smile}]')).toEqual(['닫히지 않은 {', '} 앞에 닫히지 않은 [']);
  });

  it(':: 는 열린 괄호와 가중치를 모두 닫아', () => {
    expect(messages('{{{{{rain ::, 1.2::{coat ::')).toEqual([]);
    expect(messages('smile ::')).toEqual(['닫을 것이 없는 ::']);
  });

  it('닫지 않은 가중치는 경고, | 도 경고', () => {
    const report = analyzePrompt('0.5::coat, a|b');
    expect(report.issues.map((issue) => issue.level)).toEqual(['warning', 'warning']);
  });

  it('숫자 태그·시간·조각을 가중치로 오해하지 않아', () => {
    expect(messages('1girl, 2boys, year 2014, 12:30, artist:ixy')).toEqual([]);
    const report = analyzePrompt('<에셋봇.eyes>, <없음.x>', (set) => set === '에셋봇');
    expect(report.tokens.map((token) => token.kind)).toEqual(['piece', 'piece']);
    expect(report.issues.map((issue) => issue.message)).toEqual(['없는 조각 <없음.x>']);
  });

  it('상호작용 태그를 표시해', () => {
    expect(analyzePrompt('source#hug, mutual#kiss').tokens.map((token) => token.kind)).toEqual([
      'interaction',
      'interaction',
    ]);
  });

  it('##주석## 안은 분석하지 않아', () => {
    const report = analyzePrompt('smile, ##{ 닫지 않은 메모 ##, blush');
    expect(report.tokens.map((token) => token.kind)).toEqual(['comment']);
    expect(report.issues).toEqual([]);
  });

  it('{a|b}는 후보 문법이라 경고하지 않고 강조로 세지 않아', () => {
    const text = '{jeans|{black} pants}, smile';
    const report = analyzePrompt(text);
    expect(report.issues).toEqual([]);
    expect(report.tokens.map((token) => token.kind)).toEqual([
      'choice',
      'choice',
      'brace',
      'brace',
      'choice',
    ]);
    expect(weightAt(report, text.indexOf('jeans'))).toBe(1);
    expect(messages('{a|b')).toEqual(['닫히지 않은 {']);
  });

  it('NovelAI 지원 문법(||a|b||, artist:, rating:, Text:, V5 특수 태그)을 인식하고 오류를 잡아', () => {
    const ok = analyzePrompt(
      'fur dataset, artist:wlop, rating:general, ||red|blue||, high complexity, alpha transparency, depthness, attractive male, meta:novel era, meta:golden era, visual novel sprite, year 2026, Text: Hello',
    );
    expect(ok.issues).toEqual([]);
    expect(ok.tokens.map((token) => token.kind)).toEqual([
      'nai-tag',
      'artist',
      'nai-tag',
      'choice',
      'choice',
      'choice',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
      'nai-tag',
    ]);

    expect(messages('||red|blue')).toEqual(['닫히지 않은 ||']);
    expect(messages('||red|blue}')).toEqual(['닫히지 않은 ||', '} 앞에 닫히지 않은 ||']);
    expect(messages('||{red}|blue||')).toEqual([]);
    expect(messages('artist:, smile')).toEqual(['작가 이름이 비어 있음 (artist:)']);
    expect(messages('rating:safe')).toEqual([
      '지원되는 rating 값: general, sensitive, questionable, explicit',
    ]);
    expect(messages('source#, smile')).toEqual(['상호작용 태그 뒤에 행동이 없음']);
    expect(messages('Text:   ')).toEqual(['Text: 뒤에 표시할 문구가 없음']);
  });
});

describe('weightAt', () => {
  it('커서 위치의 강조 배율을 계산해', () => {
    const text = '{{a}}, [b], 1.5::c {d} ::, e';
    const report = analyzePrompt(text);
    expect(weightAt(report, text.indexOf('a'))).toBeCloseTo(1.05 ** 2);
    expect(weightAt(report, text.indexOf('b'))).toBeCloseTo(1 / 1.05);
    expect(weightAt(report, text.indexOf('c'))).toBeCloseTo(1.5);
    expect(weightAt(report, text.indexOf('d'))).toBeCloseTo(1.5 * 1.05);
    expect(weightAt(report, text.indexOf('e'))).toBe(1);
  });
});

describe('| 자리', () => {
  it('칸에 |만 있으면 자리로 표시하고 경고하지 않아', () => {
    const report = analyzePrompt('1girl, |, smile\n|\n, a|b');
    expect(report.tokens.map((token) => token.kind)).toEqual(['marker', 'marker', 'pipe']);
    expect(report.issues).toHaveLength(1);
  });
});
