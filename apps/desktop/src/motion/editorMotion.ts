/**
 * 编辑器局部入场意图。
 *
 * 编辑器里的打开、新建、切换工具、成功回执都由不同入口触发，但只有「目标真正显示」
 * 或「操作真正成功」时才能闪一次。这里用一个单调递增的 token 加上目标 id 组成键，
 * 由调用方在动作发生时生成、在目标渲染时消费，避免用布尔值或文案变化驱动动画。
 */
export type EditorEnterKind = 'article' | 'series' | 'author' | 'tag' | 'tool' | 'notice';

export interface EditorEnter {
  key: string;
  kind: EditorEnterKind;
  id: string;
}

export function editorEnter(kind: EditorEnterKind, id: string, token: number): EditorEnter {
  return { key: `${kind}:${id}:${token}`, kind, id };
}

/**
 * 只有换到新目标（键不同）时才播放；同一个键重复渲染一律返回 null。
 * 减少动效时直接返回 null，调用方不需要再判断一次。
 */
export function resolveEditorEnter(
  previousKey: string | null,
  next: EditorEnter | null,
  reduced: boolean,
): EditorEnter | null {
  if (reduced || next === null) return null;
  if (previousKey === next.key) return null;
  return next;
}
