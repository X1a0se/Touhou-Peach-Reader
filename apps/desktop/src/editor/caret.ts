/**
 * 预览章节里的拆分光标。
 *
 * React 在事件处理器返回后会把 SyntheticEvent.currentTarget 置空，
 * 而 setState 的 updater 回调可能延迟到下一次渲染才执行。凡是要在 updater
 * 里用到光标位置，都必须在事件处理器里先取出快照，不能直接读 event。
 */
export type CaretSource = { currentTarget: { selectionStart: number | null } | null };

export function captureCaret(event: CaretSource): number {
  const target = event.currentTarget;
  if (target === null || typeof target.selectionStart !== 'number') return 0;
  return target.selectionStart;
}
