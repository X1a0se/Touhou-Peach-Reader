import { type RefObject, useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { useSettingsContext } from '../settings/SettingsProvider.js';
import {
  canonicalPath,
  type EntryKind,
  type EntryVariant,
  type LocalEnter,
  resolveEntryMotion,
} from './interaction.js';
import { useReducedMotion } from './useReducedMotion.js';

/** 局部入场时长：短到不拖慢阅读，又足以看清方向。 */
export const LOCAL_ENTER_MS = 150;
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

const FROM: Record<EntryVariant, string> = {
  rise: 'translateY(8px)',
  'chapter-prev': 'translateX(-14px)',
  'chapter-next': 'translateX(14px)',
};

/**
 * 判断当前这次导航要不要播入场，并按 location.key 去重。
 * 收藏、标签、正文加载、快照刷新带来的重渲染不会产生新 key，因此不会重播。
 */
export function useEntryMotion(
  kind: EntryKind,
  targetId: string,
  available: boolean,
): LocalEnter | null {
  const location = useLocation();
  const navigationType = useNavigationType();
  const { settings } = useSettingsContext();
  const reduced = useReducedMotion(settings.reduceMotion);
  const seen = useRef<{ key: string; path: string } | null>(null);
  const resolved = useRef<LocalEnter | null>(null);
  const path = canonicalPath(location.pathname, location.search);

  if (seen.current === null || seen.current.key !== location.key) {
    resolved.current = resolveEntryMotion({
      navigationType,
      kind,
      targetId,
      locationKey: location.key,
      path,
      previousPath: seen.current?.path ?? null,
      state: location.state,
      reduced,
      available,
    });
    seen.current = { key: location.key, path };
  }

  return resolved.current;
}

/**
 * 把入场动画挂到一个具体的标题区元素上。
 * 只动 opacity 与 transform，不设持久 fill，也不监听动画结束驱动业务；
 * 无 Element.animate 时直接显示，减少动效时传 null 即可（调用方经 resolveEntryMotion 判断）。
 */
export function useLocalEnter<T extends HTMLElement>(
  motion: LocalEnter | null,
): RefObject<T | null> {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (element === null || motion === null) return;
    if (typeof element.animate !== 'function') return;
    const animation = element.animate(
      [
        { opacity: 0.9, transform: FROM[motion.variant] },
        { opacity: 1, transform: 'none' },
      ],
      { duration: LOCAL_ENTER_MS, easing: EASING },
    );
    return () => animation.cancel();
  }, [motion]);

  return ref;
}

/** 结果确认用的轻微淡入：只动 opacity，短到不打断阅读。 */
export const LOCAL_FLASH_MS = 160;

/**
 * 在一段“已到达”的结果上播一次确认淡入。
 * `key` 为 null 或减少动效开启时不播；同一 key 重渲染不会重播。
 */
export function useLocalFlash<T extends HTMLElement>(
  key: string | null,
  reduced: boolean,
): RefObject<T | null> {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (element === null || key === null || reduced) return;
    if (typeof element.animate !== 'function') return;
    const animation = element.animate([{ opacity: 0.72 }, { opacity: 1 }], {
      duration: LOCAL_FLASH_MS,
      easing: EASING,
    });
    return () => animation.cancel();
  }, [key, reduced]);

  return ref;
}
