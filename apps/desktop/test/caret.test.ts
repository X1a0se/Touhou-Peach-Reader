import { describe, expect, it } from 'vitest';
import { captureCaret } from '../src/editor/caret.js';

describe('预览章节的拆分光标', () => {
  it('keepsCaretAfterReactNullsCurrentTarget', () => {
    const event: { currentTarget: { selectionStart: number | null } | null } = {
      currentTarget: { selectionStart: 5 },
    };
    const caret = captureCaret(event);
    // React 派发结束后会把 currentTarget 置空；延迟执行的 setState 回调不能再读它。
    event.currentTarget = null;
    expect(caret).toBe(5);
  });

  it('fallsBackToZeroWhenCaretUnavailable', () => {
    expect(captureCaret({ currentTarget: null })).toBe(0);
    expect(captureCaret({ currentTarget: { selectionStart: null } })).toBe(0);
    expect(captureCaret({ currentTarget: { selectionStart: 7 } })).toBe(7);
  });
});
