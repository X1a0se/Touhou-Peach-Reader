import { useEffect } from 'react';
import { type OperationReceipt, RECEIPT_VISIBLE_MS } from '../library/receipt.js';
import { useLocalFlash } from '../motion/useLocalEnter.js';

export interface OperationReceiptViewProps {
  receipt: OperationReceipt | null;
  onDismiss: () => void;
  reduced: boolean;
  /** 右侧进度抽屉展开时自动左移，避免遮挡碰撞。 */
  drawerOpen?: boolean;
}

/**
 * 全应用唯一的完成回执（DESIGN.md v1.5）：
 * 挂在 Layout 上，导入 / 导出 / 合并都往同一个队列里发。
 * 位于右上角实色宣纸 Toast，右侧进度抽屉展开时自动向左平移避让。
 * 一条展示完（或关掉）才放下一条，不叠卡；role="status" 的区域常驻，
 * 只在内容变化时礼貌播报一次，不抢焦点。
 */
export function OperationReceiptView({
  receipt,
  onDismiss,
  reduced,
  drawerOpen = false,
}: OperationReceiptViewProps) {
  const cardRef = useLocalFlash<HTMLDivElement>(receipt?.id ?? null, reduced);

  useEffect(() => {
    if (receipt === null) return;
    const timer = window.setTimeout(onDismiss, RECEIPT_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [receipt, onDismiss]);

  return (
    <div role="status" aria-live="polite" className="pointer-events-none">
      {receipt === null ? null : (
        <div
          ref={cardRef}
          className={`tpr-toast-card pointer-events-auto ${drawerOpen ? 'is-drawer-open' : ''}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <svg
                className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[var(--tpr-success)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
              <div className="min-w-0">
                <p className="m-0 text-[14px] font-semibold text-[var(--tpr-fg)]">
                  {receipt.title}
                </p>
                {receipt.detail === undefined ? null : (
                  <p className="mt-1 mb-0 break-words text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                    {receipt.detail}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="关闭通知"
              className="tpr-btn-icon-only h-7 w-7 shrink-0"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
