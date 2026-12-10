import type { LibraryStatus } from '../library/useLibrary.js';
import { TUTORIAL, type TutorialChapter } from './steps.js';

export type TourState = { open: false } | { open: true; chapter: TutorialChapter; index: number };

export type TourAction =
  | { type: 'start'; chapter: TutorialChapter; index?: number | undefined }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'close' };

/**
 * 引导浮层的状态机：章节长度从 TUTORIAL 取，不写死数字。
 * 关闭状态下只有 start 有效；next 走到章末就关闭；prev 下限是第 0 步。
 */
export function tourReducer(state: TourState, action: TourAction): TourState {
  if (action.type === 'close') return { open: false };
  if (action.type === 'start') {
    const maxIndex = Math.max(0, TUTORIAL[action.chapter].length - 1);
    const clamped = Math.min(Math.max(0, action.index ?? 0), maxIndex);
    return { open: true, chapter: action.chapter, index: clamped };
  }
  if (!state.open) return state;
  const total = TUTORIAL[state.chapter].length;
  if (action.type === 'next') {
    return state.index + 1 >= total ? { open: false } : { ...state, index: state.index + 1 };
  }
  return state.index === 0 ? state : { ...state, index: state.index - 1 };
}

export interface AutoStartInput {
  settingsReady: boolean;
  onboardingCompleted: boolean;
  libraryStatus: LibraryStatus;
  dismissedThisSession: boolean;
}

/**
 * 自动弹出判断：设置与书库都就绪、从未完成、书库为空、本次会话没关过，四个条件同时成立。
 * 老用户（书库非空或设置文件里 onboardingCompleted 缺失）都不会被打扰。
 */
export function shouldAutoStart(input: AutoStartInput): boolean {
  return (
    input.settingsReady &&
    !input.onboardingCompleted &&
    input.libraryStatus === 'empty' &&
    !input.dismissedThisSession
  );
}
