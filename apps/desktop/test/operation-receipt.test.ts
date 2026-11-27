import { describe, expect, it } from 'vitest';
import {
  dismissReceipt,
  EMPTY_RECEIPT_QUEUE,
  enqueueReceipt,
  EXPORT_DONE_TITLE,
  DOWNLOAD_STARTED_TITLE,
  exportReceiptText,
  importReceiptText,
  mergeReceiptText,
  nextReceiptId,
  type OperationReceipt,
  promoteReceipt,
} from '../src/library/receipt.js';

const receipt = (id: string, title = '导入完成'): OperationReceipt => ({
  id,
  kind: 'import',
  title,
  detail: undefined,
});

describe('完成回执的队列（Task 5）', () => {
  it('ID 由类型与序号组成，每次完成都不同', () => {
    expect(nextReceiptId('import', 1)).toBe('import-1');
    expect(nextReceiptId('merge', 7)).toBe('merge-7');
    expect(nextReceiptId('export', 1)).not.toBe(nextReceiptId('import', 1));
  });

  it('空队列入队后进入待展示，当前仍是空', () => {
    const queue = enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1'));
    expect(queue.current).toBeNull();
    expect(queue.pending.map((item) => item.id)).toEqual(['import-1']);
  });

  it('同一个 ID 重复入队只保留一条', () => {
    const once = enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1'));
    const twice = enqueueReceipt(once, receipt('import-1'));
    expect(twice).toBe(once);
    expect(twice.pending).toHaveLength(1);
  });

  it('同样文案但 ID 不同算两次成功，各展示一次', () => {
    const once = enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1', '导入完成'));
    const twice = enqueueReceipt(once, receipt('import-2', '导入完成'));
    expect(twice.pending).toHaveLength(2);
  });

  it('进度浮层未清理时不推进到下一条', () => {
    const queue = enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1'));
    expect(promoteReceipt(queue, true)).toBe(queue);
  });

  it('清理后推进一条，当前已有的不覆盖', () => {
    const queued = enqueueReceipt(
      enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1')),
      receipt('merge-2'),
    );
    const shown = promoteReceipt(queued, false);
    expect(shown.current?.id).toBe('import-1');
    expect(shown.pending.map((item) => item.id)).toEqual(['merge-2']);
    expect(promoteReceipt(shown, false)).toBe(shown);
  });

  it('关掉当前一条后再接上下一条，队列空时保持原引用', () => {
    const shown = promoteReceipt(
      enqueueReceipt(
        enqueueReceipt(EMPTY_RECEIPT_QUEUE, receipt('import-1')),
        receipt('merge-2'),
      ),
      false,
    );
    const closed = dismissReceipt(shown);
    expect(closed.current).toBeNull();
    expect(closed.pending.map((item) => item.id)).toEqual(['merge-2']);
    const next = promoteReceipt(closed, false);
    expect(next.current?.id).toBe('merge-2');
    expect(dismissReceipt(EMPTY_RECEIPT_QUEUE)).toBe(EMPTY_RECEIPT_QUEUE);
  });

  it('没有入队就没有回执：取消、失败与空操作都不推进', () => {
    expect(promoteReceipt(EMPTY_RECEIPT_QUEUE, false)).toBe(EMPTY_RECEIPT_QUEUE);
    expect(dismissReceipt(EMPTY_RECEIPT_QUEUE)).toBe(EMPTY_RECEIPT_QUEUE);
    expect(EMPTY_RECEIPT_QUEUE.current).toBeNull();
    expect(EMPTY_RECEIPT_QUEUE.pending).toHaveLength(0);
  });

  it('导入回执带书库名、条目数与合并标签数', () => {
    expect(importReceiptText('测试书库', 326, 24, 3)).toEqual({
      title: '导入完成',
      detail: '已导入「测试书库」：326 篇文章、24 个系列，自动合并 3 组同名标签',
    });
    expect(importReceiptText('测试书库', 1, 0, 0).detail).toBe('已导入「测试书库」：1 篇文章、0 个系列');
  });

  it('桌面导出写盘成功才说“导出完成”，网页只说“已发起下载”', () => {
    const desktop = exportReceiptText(true, 'D:\\库\\测试.tpr');
    expect(desktop.title).toBe(EXPORT_DONE_TITLE);
    expect(desktop.title).toBe('导出完成');
    expect(desktop.detail).toBe('已写入 D:\\库\\测试.tpr');

    const web = exportReceiptText(false, '测试.tpr');
    expect(web.title).toBe(DOWNLOAD_STARTED_TITLE);
    expect(web.title).toBe('已发起下载');
    expect(web.detail).toContain('测试.tpr');
    expect(web.detail).toContain('不保证已保存');
    expect(web.detail).not.toContain('写完');
  });

  it('合并回执给出新增、更新、保留摘要，冲突按选择时追加说明', () => {
    expect(mergeReceiptText('来件库', { added: 3, updated: 2, kept: 5 }, 0).detail).toBe(
      '已合并「来件库」：新增 3 篇、更新 2 篇、保留 5 篇',
    );
    expect(mergeReceiptText('来件库', { added: 0, updated: 1, kept: 0 }, 2).detail).toBe(
      '已合并「来件库」：新增 0 篇、更新 1 篇、保留 0 篇，2 处冲突按你的选择保留对方版本',
    );
  });
});
