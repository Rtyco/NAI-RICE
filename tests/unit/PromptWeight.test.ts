import { describe, expect, it } from 'vitest';
import { adjustPromptWeight } from '../../src/core/prompts/PromptWeight';

function apply(text: string, start: number, end: number, dir: 1 | -1) {
  const edit = adjustPromptWeight(text, start, end, dir);
  if (!edit) return null;
  return {
    text: text.slice(0, edit.start) + edit.replacement + text.slice(edit.end),
    selectionStart: edit.selectionStart,
    selectionEnd: edit.selectionEnd,
  };
}

describe('adjustPromptWeight', () => {
  it('wraps plain tags in numeric weights and unwraps at 1.0', () => {
    const up = apply('1girl, smile, blue eyes', 9, 9, 1)!;
    expect(up.text).toBe('1girl, 1.05::smile::, blue eyes');
    expect(up.text.slice(up.selectionStart, up.selectionEnd)).toBe('1.05::smile::');

    const up2 = apply(up.text, up.selectionStart, up.selectionEnd, 1)!;
    expect(up2.text).toBe('1girl, 1.1::smile::, blue eyes');

    const back1 = apply(up2.text, up2.selectionStart, up2.selectionEnd, -1)!;
    expect(back1.text).toBe('1girl, 1.05::smile::, blue eyes');

    const unwrapped = apply(back1.text, back1.selectionStart, back1.selectionEnd, -1)!;
    expect(unwrapped.text).toBe('1girl, smile, blue eyes');

    const down = apply(unwrapped.text, unwrapped.selectionStart, unwrapped.selectionEnd, -1)!;
    expect(down.text).toBe('1girl, 0.95::smile::, blue eyes');
  });

  it('adjusts existing brace and bracket weights step by step', () => {
    const up = apply('1girl, {smile}', 10, 10, 1)!;
    expect(up.text).toBe('1girl, {{smile}}');

    const down1 = apply(up.text, up.selectionStart, up.selectionEnd, -1)!;
    expect(down1.text).toBe('1girl, {smile}');

    const down2 = apply(down1.text, down1.selectionStart, down1.selectionEnd, -1)!;
    expect(down2.text).toBe('1girl, smile');

    const bracket = apply('1girl, [smile]', 10, 10, -1)!;
    expect(bracket.text).toBe('1girl, [[smile]]');

    const bracketUp = apply('1girl, [smile]', 10, 10, 1)!;
    expect(bracketUp.text).toBe('1girl, smile');
  });

  it('does not treat {a|b} choice syntax as a brace weight', () => {
    const res = apply('{red|blue}', 0, 10, 1)!;
    expect(res.text).toBe('1.05::{red|blue}::');
  });

  it('expands multi-tag numeric weights cleanly when caret is on an edge tag', () => {
    const res = apply('1.2::smile, happy::', 7, 7, 1)!;
    expect(res.text).toBe('1.25::smile, happy::');
  });

  it('supports negative weights across zero', () => {
    const zero = apply('0.05::tag::', 0, 11, -1)!;
    expect(zero.text).toBe('0::tag::');
    const neg = apply(zero.text, zero.selectionStart, zero.selectionEnd, -1)!;
    expect(neg.text).toBe('-0.05::tag::');
  });
});
