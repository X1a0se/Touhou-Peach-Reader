import { useEffect, useReducer, useRef } from 'react';
import { isMotionReduced } from './viewTransition.js';

export type PresenceState = 'hidden' | 'entering' | 'shown' | 'exiting';

export type PresenceEvent = 'open' | 'close' | 'animationEnd';

/**
 * 浮层四态：隐藏 → 进入 → 显示 → 退出 → 隐藏。
 * 进入/退出动画结束时由宿主派发 animationEnd。
 */
export function presenceReducer(state: PresenceState, event: PresenceEvent): PresenceState {
  switch (event) {
    case 'open':
      return state === 'shown' || state === 'entering' ? state : 'entering';
    case 'close':
      return state === 'hidden' || state === 'exiting' ? state : 'exiting';
    case 'animationEnd':
      return state === 'entering' ? 'shown' : state === 'exiting' ? 'hidden' : state;
    default:
      return state;
  }
}

export interface Presence {
  /** 退出动画期间仍为 true，用来保留 DOM */
  mounted: boolean;
  state: PresenceState;
  onAnimationEnd(): void;
}

/**
 * 把 open 布尔值翻译成带进出动画的挂载状态。
 * 减少动效时没有退出动画，关闭立刻卸载；仍保留超时兜底，防止 animationend 丢失。
 */
export function usePresence(open: boolean): Presence {
  const [state, dispatch] = useReducer(presenceReducer, open ? 'entering' : 'hidden');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (open) {
      dispatch('open');
      return;
    }
    dispatch('close');
    if (isMotionReduced()) {
      dispatch('animationEnd');
      return;
    }
    // animationend 在元素被隐藏、窗口切到后台等情况下可能丢失
    timer.current = setTimeout(() => dispatch('animationEnd'), 600);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [open]);

  return {
    mounted: state !== 'hidden',
    state,
    onAnimationEnd: () => dispatch('animationEnd'),
  };
}
