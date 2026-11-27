import type { RefObject } from 'react';
import { useRef } from 'react';
import { type EditorEnter, resolveEditorEnter } from './editorMotion.js';
import { useLocalFlash } from './useLocalEnter.js';

/**
 * 把编辑器入场意图变成标题元素的 ref。
 *
 * 同一目标重复渲染不重播：上一次的键记在 ref 里，只有键变化才会重新闪一次。
 * 已消费的键会一直留着（而不是缩回 null），这样 StrictMode 的双次渲染与
 * 后续无关的重渲染都不会把动画中途取消。减少动效时保持静态。
 */
export function useEditorEnter<T extends HTMLElement>(
  next: EditorEnter | null,
  reduced: boolean,
): RefObject<T | null> {
  const lastKey = useRef<string | null>(null);
  const pendingKey = useRef<string | null>(null);
  const resolved = resolveEditorEnter(lastKey.current, next, reduced);
  if (resolved !== null) {
    lastKey.current = resolved.key;
    pendingKey.current = resolved.key;
  }
  return useLocalFlash<T>(reduced ? null : pendingKey.current, reduced);
}
