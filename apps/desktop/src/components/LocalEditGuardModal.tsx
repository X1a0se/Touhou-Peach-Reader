import { formatLocalEditTime } from '@tpr/core';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useLibraryContext } from '../library/LibraryProvider.js';

export interface LocalEditGuardModalViewProps {
  readonly sourceLabel: string;
  readonly hasUnexportedLocalEdits?: boolean;
  readonly lastEditedAt: string | null;
  readonly databaseName: string | null;
  readonly busy: boolean;
  readonly exporting: boolean;
  readonly onExportBackup: () => void;
  readonly onGoMerge: () => void;
  readonly onDiscardAndProceed: () => void;
  readonly onCancel: () => void;
}

/**
 * 覆盖前高优先级实色纸感确认弹窗（严格遵循 DESIGN.md：实色纸面、零毛玻璃、无硬编码色值）。
 *
 * 当本地书库存在尚未全库导出的编辑改动时，拦截任何整库替换操作（导入、拖拽、GitHub 下载、
 * 在线更新与启动自动更新降级），提供三条明确路径：
 * 1. 先导出当前全库备份
 * 2. 改去合并数据库（保留本地改动）
 * 3. 放弃本地改动并继续覆盖
 */
export function LocalEditGuardModalView({
  sourceLabel,
  hasUnexportedLocalEdits = true,
  lastEditedAt,
  databaseName,
  busy,
  exporting,
  onExportBackup,
  onGoMerge,
  onDiscardAndProceed,
  onCancel,
}: LocalEditGuardModalViewProps) {
  const titleId = useId();
  const descId = useId();
  const exportBtnRef = useRef<HTMLButtonElement>(null);
  const locked = busy || exporting;
  const formattedTime = formatLocalEditTime(lastEditedAt);
  const titleText = hasUnexportedLocalEdits
    ? '检测到本地有未导出的编辑改动'
    : '即将覆盖当前本地书库';
  const proceedLabel = hasUnexportedLocalEdits ? '放弃本地改动并继续覆盖' : '确认继续覆盖导入';

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !locked) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [locked, onCancel]);

  useEffect(() => {
    if (!locked) {
      exportBtnRef.current?.focus();
    }
  }, [locked]);

  return (
    <div className="tpr-guard-modal-layer">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭未导出改动拦截弹窗"
        disabled={locked}
        onClick={onCancel}
        className="tpr-update-modal-scrim cursor-default border-0 p-0"
      />

      <section
        className="tpr-guard-modal-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <header className="tpr-update-modal-head">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="tpr-guard-modal-icon-box" aria-hidden="true">
              <svg
                className="h-[18px] w-[18px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="tpr-font-display m-0 text-[18px] leading-snug font-bold text-[var(--tpr-fg)]"
              >
                {titleText}
              </h2>
            </div>
          </div>

          <button
            type="button"
            className="tpr-update-modal-close"
            disabled={locked}
            aria-label="取消并保留当前书库"
            title={locked ? '操作进行中，暂不可关闭' : '取消'}
            onClick={onCancel}
          >
            <svg
              className="h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        <div id={descId} className="tpr-guard-modal-body">
          <div className="tpr-guard-warn-box">
            <div className="flex flex-col gap-1.5 text-[13.5px] leading-relaxed">
              {hasUnexportedLocalEdits ? (
                <>
                  <p className="m-0 font-semibold">
                    {databaseName
                      ? `当前书库《${databaseName}》存在尚未导出全库的本地编辑改动。`
                      : '当前本地书库存在尚未导出全库的编辑改动。'}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                    <span>
                      上次编辑时间：
                      <strong className="tpr-font-mono-num font-semibold">{formattedTime}</strong>
                    </span>
                  </div>
                </>
              ) : (
                <p className="m-0 font-semibold">
                  {databaseName
                    ? `当前已载入书库《${databaseName}》，继续整库导入将直接替换本地书库。`
                    : '当前已载入本地书库，继续整库导入将直接替换本地书库。'}
                </p>
              )}
            </div>
          </div>

          <div className="tpr-guard-detail-card">
            <div className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="text-[var(--tpr-muted)]">即将执行的操作</span>
              <span className="font-medium text-[var(--tpr-fg)]">{sourceLabel}</span>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
              整库导入或在线更新会直接替换本地书库文件，尚未导出的文章、系列、标签与元数据修改将被永久覆盖。建议先导出全库备份，或改用「合并数据库」保留本地改动。
            </p>
          </div>
        </div>

        <footer className="tpr-guard-modal-foot">
          <button
            ref={exportBtnRef}
            type="button"
            disabled={locked}
            onClick={onExportBackup}
            className="tpr-btn-primary w-full justify-center"
          >
            {exporting ? (
              <svg
                className="tpr-spin h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.22-8.56" />
              </svg>
            ) : (
              <svg
                className="h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            )}
            <span>{exporting ? '正在导出当前全库备份…' : '先导出当前全库备份'}</span>
          </button>

          <button
            type="button"
            disabled={locked}
            onClick={onGoMerge}
            className="tpr-btn-secondary-accent w-full justify-center"
          >
            <svg
              className="h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="18" cy="18" r="3" />
              <circle cx="6" cy="6" r="3" />
              <path d="M6 21V9a9 9 0 0 0 9 9" />
            </svg>
            <span>改去合并数据库（保留本地改动）</span>
          </button>

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={locked}
              onClick={onCancel}
              className="tpr-update-btn-ghost"
            >
              取消
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={onDiscardAndProceed}
              className="tpr-btn-danger"
            >
              {proceedLabel}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

/** 挂载在 Layout 中的全局覆盖护栏弹窗，响应 LibraryProvider 拦截到的任何整库替换请求。 */
export function LocalEditGuardModal() {
  const library = useLibraryContext();
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);

  const pending = library.pendingOverwriteGuard;
  if (pending === null) return null;

  const handleExportBackup = async (): Promise<void> => {
    if (exporting || library.busy) return;
    setExporting(true);
    try {
      const ok = await library.exportAll();
      if (ok) {
        library.dismissOverwriteGuard();
      }
    } finally {
      setExporting(false);
    }
  };

  const handleGoMerge = (): void => {
    if (exporting || library.busy) return;
    pending.onGoMerge?.();
    library.dismissOverwriteGuard();
    void navigate('/merge');
  };

  const handleDiscardAndProceed = (): void => {
    if (exporting || library.busy) return;
    const action = pending.onProceed;
    library.dismissOverwriteGuard();
    void action();
  };

  const handleCancel = (): void => {
    if (exporting || library.busy) return;
    pending.onCancel?.();
    library.dismissOverwriteGuard();
  };

  const node = (
    <LocalEditGuardModalView
      sourceLabel={pending.sourceLabel}
      hasUnexportedLocalEdits={library.hasUnexportedLocalEdits}
      lastEditedAt={library.localEditState.lastEditedAt}
      databaseName={library.snapshot?.manifest.name ?? null}
      busy={library.busy}
      exporting={exporting}
      onExportBackup={() => void handleExportBackup()}
      onGoMerge={handleGoMerge}
      onDiscardAndProceed={handleDiscardAndProceed}
      onCancel={handleCancel}
    />
  );

  return typeof document !== 'undefined' ? createPortal(node, document.body) : node;
}
