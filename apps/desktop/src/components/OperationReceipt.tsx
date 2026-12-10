import { useEffect } from 'react';
import { type OperationReceipt, RECEIPT_VISIBLE_MS } from '../library/receipt.js';
import { useLocalFlash } from '../motion/useLocalEnter.js';

export interface OperationReceiptViewProps {
  receipt: OperationReceipt | null;
  onDismiss: () => void;
  reduced: boolean;
}

/**
 * 全应用唯一的完成回执：挂在 Layout 上，导入 / 导出 / 合并都往同一个队列里发。
 *
 * 一条展示完（或关掉）才放下一条，不叠卡；role="status" 的区域常驻，
 * 只在内容变化时礼貌播报一次，不抢焦点。
 */
export function OperationReceiptView({ receipt, onDismiss, reduced }: OperationReceiptViewProps) {
  const cardRef = useLocalFlash<HTMLDivElement>(receipt?.id ?? null, reduced);

  useEffect(() => {
    if (receipt === null) return;
    const timer = window.setTimeout(onDismiss, RECEIPT_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [receipt, onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed right-5 bottom-5 z-30 w-[min(22rem,calc(100vw-2.5rem))]"
    >
      {receipt === null ? null : (
        <div
          ref={cardRef}
          className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-border bg-surface p-3.5 shadow-[var(--shadow-card)]"
        >
          <span
            aria-hidden
            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-semibold text-accent"
          >
            ✓
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">{receipt.title}</p>
            {receipt.detail === undefined ? null : (
              <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
                {receipt.detail}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭提示"
            className="tpr-pressable -mt-1 -mr-1 grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
