/** 完成回执：导入 / 导出 / 合并成功后唯一的播报入口。 */

export type ReceiptKind = 'import' | 'export' | 'merge';

/** 结构化完成事件：id 每次完成都不同，队列与消费都只看它，不看文案或布尔值。 */
export interface OperationReceipt {
  readonly id: string;
  readonly kind: ReceiptKind;
  readonly title: string;
  readonly detail?: string;
}

/** current 是正在展示的一条，pending 是排队中的后续回执。 */
export interface ReceiptQueue {
  readonly current: OperationReceipt | null;
  readonly pending: readonly OperationReceipt[];
}

export const EMPTY_RECEIPT_QUEUE: ReceiptQueue = { current: null, pending: [] };

/** 单条回执的展示时长；到点自动关闭，也可以随时手动关掉。 */
export const RECEIPT_VISIBLE_MS = 10_000;

export const EXPORT_DONE_TITLE = '导出完成';
export const DOWNLOAD_STARTED_TITLE = '已发起下载';

export interface ReceiptText {
  readonly title: string;
  readonly detail: string;
}

/** 回执 ID：类型 + 自增序号，同一次会话内唯一。 */
export function nextReceiptId(kind: ReceiptKind, seq: number): string {
  return `${kind}-${seq}`;
}

/** 入队：同一个 ID 只进一次；同文案不同 ID 视为两次成功，各展示一次。 */
export function enqueueReceipt(queue: ReceiptQueue, receipt: OperationReceipt): ReceiptQueue {
  if (queue.current?.id === receipt.id) return queue;
  if (queue.pending.some((item) => item.id === receipt.id)) return queue;
  return { current: queue.current, pending: [...queue.pending, receipt] };
}

/** 出队到下一条：进度浮层还在（blocked）或已有当前回执时不推进。 */
export function promoteReceipt(queue: ReceiptQueue, blocked: boolean): ReceiptQueue {
  if (blocked || queue.current !== null) return queue;
  const [next, ...rest] = queue.pending;
  if (next === undefined) return queue;
  return { current: next, pending: rest };
}

/** 关掉当前一条；下一条要等进度浮层清掉后由 promoteReceipt 接上。 */
export function dismissReceipt(queue: ReceiptQueue): ReceiptQueue {
  if (queue.current === null) return queue;
  return { current: null, pending: queue.pending };
}

export function importReceiptText(
  name: string,
  articles: number,
  series: number,
  mergedTags: number,
): ReceiptText {
  const merged = mergedTags > 0 ? `，自动合并 ${mergedTags} 组同名标签` : '';
  return {
    title: '导入完成',
    detail: `已导入「${name}」：${articles} 篇文章、${series} 个系列${merged}`,
  };
}

/** 桌面端写盘成功才算「导出完成」；网页只把字节交给浏览器，只说「已发起下载」。 */
export function exportReceiptText(desktop: boolean, target: string): ReceiptText {
  if (desktop) return { title: EXPORT_DONE_TITLE, detail: `已写入 ${target}` };
  return { title: DOWNLOAD_STARTED_TITLE, detail: `${target}（交给浏览器下载，不保证已保存）` };
}

export function mergeReceiptText(
  name: string,
  counts: { readonly added: number; readonly updated: number; readonly kept: number },
  taken: number,
): ReceiptText {
  const extra = taken > 0 ? `，${taken} 处冲突按你的选择保留对方版本` : '';
  return {
    title: '合并完成',
    detail: `已合并「${name}」：新增 ${counts.added} 篇、更新 ${counts.updated} 篇、保留 ${counts.kept} 篇${extra}`,
  };
}
