import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { shouldAutoStart, tourReducer } from '../src/onboarding/tour.js';

const closed = { open: false } as const;
const lastBasic = TUTORIAL.basic.length - 1;

describe('引导状态机', () => {
  it('两章长度：基础 6 步、进阶 3 步', () => {
    expect(TUTORIAL.basic).toHaveLength(6);
    expect(TUTORIAL.advanced).toHaveLength(3);
  });

  it('start 进入指定章节第 0 步', () => {
    expect(tourReducer(closed, { type: 'start', chapter: 'advanced' })).toEqual({
      open: true,
      chapter: 'advanced',
      index: 0,
    });
  });

  it('章节最后一步 next 关闭', () => {
    expect(
      tourReducer({ open: true, chapter: 'basic', index: lastBasic }, { type: 'next' }),
    ).toEqual(closed);
  });

  it('第 0 步 prev 停在原地', () => {
    const s = { open: true, chapter: 'basic', index: 0 } as const;
    expect(tourReducer(s, { type: 'prev' })).toEqual(s);
  });

  it('关闭状态下 next / prev 不变', () => {
    expect(tourReducer(closed, { type: 'next' })).toBe(closed);
    expect(tourReducer(closed, { type: 'prev' })).toBe(closed);
  });

  it('关闭状态下 start 仍能开始，close 永远关闭', () => {
    expect(tourReducer({ open: true, chapter: 'basic', index: 2 }, { type: 'close' })).toEqual(
      closed,
    );
  });
});

describe('自动弹出', () => {
  const base = {
    settingsReady: true,
    onboardingCompleted: false,
    libraryStatus: 'empty',
    dismissedThisSession: false,
  } as const;

  it('新用户：设置就绪、未完成、书库为空 → 弹出', () => {
    expect(shouldAutoStart(base)).toBe(true);
  });
  it('设置未就绪不弹', () => {
    expect(shouldAutoStart({ ...base, settingsReady: false })).toBe(false);
  });
  it('书库还在加载不弹', () => {
    expect(shouldAutoStart({ ...base, libraryStatus: 'loading' })).toBe(false);
  });
  it('书库已有数据（老用户，即使没有设置文件）不弹', () => {
    expect(shouldAutoStart({ ...base, libraryStatus: 'ready' })).toBe(false);
  });
  it('已完成不弹', () => {
    expect(shouldAutoStart({ ...base, onboardingCompleted: true })).toBe(false);
  });
  it('本次会话关过（例如保存失败）不再弹', () => {
    expect(shouldAutoStart({ ...base, dismissedThisSession: true })).toBe(false);
  });
});
