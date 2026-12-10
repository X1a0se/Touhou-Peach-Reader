import type { ReadingHistoryItem } from '@tpr/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DualTagList } from '../components/work/DualTagList.js';
import { useReading } from '../reading/ReadingProvider.js';

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace('T', ' ');
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toPercent(progress: number): number {
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

export function ReadingPage() {
  const { history, removeHistory, removeHistoryMany, clearHistory } = useReading();

  const [onlyUnread, setOnlyUnread] = useState(false);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const clearDialogRef = useRef<HTMLDialogElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const dialog = clearDialogRef.current;
    if (!dialog) return;
    if (clearDialogOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [clearDialogOpen]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = (message: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage(message);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 5000);
  };

  const dismissToast = () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(null);
  };

  const staleItems = useMemo(() => history.filter((item) => item.to === null), [history]);
  const staleCount = staleItems.length;
  const unreadCount = useMemo(
    () => history.filter((item) => toPercent(item.progress) < 100).length,
    [history],
  );
  const visibleItems = useMemo(
    () => (onlyUnread ? history.filter((item) => toPercent(item.progress) < 100) : history),
    [history, onlyUnread],
  );

  const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

  const handleRemoveSingle = async (entry: ReadingHistoryItem) => {
    if (busy) return;
    setBusy(true);
    try {
      await removeHistory(entry.articleId);
      showToast(`已将「${entry.title}」移出足迹`);
    } catch (cause) {
      showToast(`已从列表移出「${entry.title}」，但保存失败：${errorMessage(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCleanStale = async () => {
    if (busy || staleItems.length === 0) return;
    const ids = staleItems.map((item) => item.articleId);
    setBusy(true);
    try {
      const removed = await removeHistoryMany(ids);
      if (removed > 0) {
        showToast(`已清理 ${removed} 条不在当前库中的失效记录`);
      }
    } catch (cause) {
      showToast(`已清理 ${ids.length} 条失效记录，但保存失败：${errorMessage(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmClear = async () => {
    if (busy) return;
    const count = history.length;
    setClearDialogOpen(false);
    setBusy(true);
    try {
      await clearHistory();
      setOnlyUnread(false);
      if (count > 0) {
        showToast(`已清空全部 ${count} 条阅读足迹（阅读位置与系列进度已保留）`);
      }
    } catch (cause) {
      setOnlyUnread(false);
      showToast(`已清空当前列表，但保存失败：${errorMessage(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tpr-history-shell">
      {/* 一、页头 */}
      <header className="flex flex-col gap-1.5">
        <h1 className="tpr-font-display m-0 text-[26px] font-bold leading-tight text-[var(--tpr-fg)]">
          阅读足迹
        </h1>
        <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">
          阅读位置与系列进度只保存在本机，不随数据库导出。
        </p>
      </header>

      {/* 工具栏（仅在有记录时显示） */}
      {history.length > 0 ? (
        <section
          className="flex flex-wrap items-center justify-between gap-3 pt-1"
          aria-label="足迹操作栏"
        >
          <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-[var(--tpr-muted)]">
            <span className="font-medium text-[var(--tpr-fg-2)]">
              {onlyUnread
                ? `未读完 ${visibleItems.length} / 共 ${history.length} 条足迹`
                : `共 ${history.length} 条足迹`}
            </span>
            {staleCount > 0 ? (
              <span className="text-[12px] text-[var(--tpr-muted)]">
                · 含 {staleCount} 条不在当前库中
              </span>
            ) : null}
          </div>

          <fieldset
            className="tpr-history-toolbar-actions m-0 border-0 p-0"
            aria-label="快捷筛选与清理"
          >
            <button
              type="button"
              className={`tpr-history-btn-toggle${onlyUnread ? ' is-active' : ''}`}
              aria-pressed={onlyUnread}
              title="仅显示阅读进度未满 100% 的足迹"
              onClick={() => setOnlyUnread((prev) => !prev)}
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
              </svg>
              <span>仅看未读完</span>
              <span className="tpr-history-count-pill">{unreadCount}</span>
            </button>

            <button
              type="button"
              className="tpr-history-btn-action"
              disabled={busy || staleCount === 0}
              aria-label={
                staleCount > 0 ? `清理 ${staleCount} 条不在当前库中的失效记录` : '当前没有失效记录'
              }
              title={
                staleCount > 0
                  ? `一键移除 ${staleCount} 条当前库中已不存在的失效足迹`
                  : '当前没有失效记录'
              }
              onClick={() => void handleCleanStale()}
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6h18" />
                <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11l4 4" />
                <path d="M14 11l-4 4" />
              </svg>
              <span>清理失效记录</span>
              {staleCount > 0 ? <span className="tpr-history-count-pill">{staleCount}</span> : null}
            </button>

            <span className="tpr-history-toolbar-divider" aria-hidden="true" />

            <button
              type="button"
              className="tpr-history-btn-clear"
              disabled={busy}
              onClick={() => setClearDialogOpen(true)}
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
              <span>清空足迹</span>
            </button>
          </fieldset>
        </section>
      ) : null}

      {/* 二、足迹列表主面板 / 筛选空态 / 无记录空态 */}
      {history.length === 0 ? (
        <section className="tpr-history-empty-panel" aria-label="暂无阅读足迹">
          <div className="tpr-history-empty-icon" aria-hidden="true">
            <svg
              className="h-6 w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
              <path d="M12 8v3l2 1.5" />
            </svg>
          </div>
          <h2 className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]">
            还没有阅读足迹
          </h2>
          <p className="mt-2 mb-6 max-w-[380px] text-[14px] leading-relaxed text-[var(--tpr-muted)]">
            打开任意文章后，这里会自动记录阅读时间与读到哪儿。
          </p>
          <Link to="/articles" className="tpr-btn-primary min-h-[38px] text-[13.5px]">
            <svg
              className="h-[15px] w-[15px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
            </svg>
            <span>去文章库</span>
          </Link>
        </section>
      ) : visibleItems.length === 0 ? (
        <section className="tpr-history-empty-panel" aria-label="没有未读完的阅读足迹">
          <div className="tpr-history-empty-icon" aria-hidden="true">
            <svg
              className="h-6 w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <h2 className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]">
            没有未读完的足迹
          </h2>
          <p className="mt-2 mb-6 max-w-[380px] text-[14px] leading-relaxed text-[var(--tpr-muted)]">
            当前记录中的文章均已读完，可切回查看全部阅读足迹。
          </p>
          <button
            type="button"
            className="tpr-history-btn-secondary"
            onClick={() => setOnlyUnread(false)}
          >
            查看全部足迹
          </button>
        </section>
      ) : (
        <section className="tpr-history-panel" aria-label="最近阅读记录列表">
          <ul className="tpr-history-list">
            {visibleItems.map((entry) => {
              const isStale = entry.to === null;
              const pct = toPercent(entry.progress);
              const isDone = pct >= 100;
              const isNear = !isDone && pct >= 80;
              const seriesText = entry.series
                ? `《${entry.series.title}》${entry.series.index === null ? '' : ` 第 ${entry.series.index} 篇`}`
                : '';

              const fillClass = isStale
                ? 'tpr-history-progress-fill tpr-history-progress-fill--stale'
                : isDone
                  ? 'tpr-history-progress-fill tpr-history-progress-fill--done'
                  : 'tpr-history-progress-fill';

              const pctClass = isStale
                ? 'tpr-history-progress-pct tpr-history-progress-pct--stale'
                : isDone
                  ? 'tpr-history-progress-pct tpr-history-progress-pct--done'
                  : isNear
                    ? 'tpr-history-progress-pct tpr-history-progress-pct--near'
                    : 'tpr-history-progress-pct';

              return (
                <li
                  key={entry.articleId}
                  className={`tpr-history-row${isStale ? ' tpr-history-row--stale' : ''}`}
                >
                  <div className="tpr-history-row-main">
                    {/* Line 1: R18Badge + Title + Series link + Stale badge */}
                    <div className="tpr-history-line-1">
                      <div className="tpr-history-title-wrap">
                        {entry.r18 ? (
                          <span className="tpr-badge-r18" title="含 R18 分级内容">
                            R18
                          </span>
                        ) : null}
                        {entry.to ? (
                          <Link
                            to={entry.to}
                            className="tpr-history-title-link tpr-truncate"
                            title={entry.title}
                          >
                            {entry.title}
                          </Link>
                        ) : (
                          <span
                            className="tpr-history-title-stale tpr-truncate"
                            title={`${entry.title}（不在当前库中）`}
                          >
                            {entry.title}
                          </span>
                        )}
                      </div>

                      {entry.series ? (
                        isStale ? (
                          <span
                            className="tpr-history-series-stale tpr-truncate"
                            title={seriesText}
                          >
                            {seriesText}
                          </span>
                        ) : (
                          <Link
                            to={`/series/${entry.series.id}`}
                            className="tpr-history-series-link tpr-truncate"
                            title={`查看系列：${entry.series.title}`}
                          >
                            {seriesText}
                          </Link>
                        )
                      ) : null}

                      {isStale ? (
                        <span className="tpr-history-badge-stale">当前库中未找到</span>
                      ) : null}
                    </div>

                    {/* Line 2: Last Read Time + Compact 128px Progress Bar */}
                    <div className="tpr-history-line-2">
                      <span className="tpr-history-time">
                        <svg
                          className="h-[13px] w-[13px] shrink-0"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <circle cx="12" cy="12" r="9" />
                          <polyline points="12 7 12 12 15 14" />
                        </svg>
                        <span>
                          上次阅读：
                          <span className="tpr-font-mono-num">{formatTime(entry.lastReadAt)}</span>
                        </span>
                      </span>

                      <div
                        className="tpr-history-progress"
                        role="progressbar"
                        aria-label="阅读进度"
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div className="tpr-history-progress-track">
                          <div className={fillClass} style={{ width: `${pct}%` }} />
                        </div>
                        <span className={pctClass}>{pct}%</span>
                        {!isStale && isDone ? (
                          <span className="tpr-history-state-label tpr-history-state-label--done">
                            <svg
                              className="h-[11px] w-[11px] shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                            <span>已读完</span>
                          </span>
                        ) : !isStale && isNear ? (
                          <span className="tpr-history-state-label tpr-history-state-label--near">
                            即将读完
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Line 3: Dual Tag Chips (character first, plot after, max 4) */}
                    {entry.tags.length > 0 ? (
                      <DualTagList tags={entry.tags} maxVisible={4} />
                    ) : null}
                  </div>

                  <div className="tpr-history-row-actions">
                    <button
                      type="button"
                      className="tpr-history-btn-remove"
                      disabled={busy}
                      aria-label={`将「${entry.title}」移出足迹`}
                      onClick={() => void handleRemoveSingle(entry)}
                    >
                      移出足迹
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* 清空足迹确认弹窗（全站统一实色纸感 <dialog>） */}
      {clearDialogOpen ? (
        <dialog
          ref={clearDialogRef}
          className="tpr-paper-dialog"
          aria-labelledby="clearHistoryDialogTitle"
          aria-describedby="clearHistoryDialogDesc"
          onClose={() => setClearDialogOpen(false)}
          onCancel={(e) => {
            e.preventDefault();
            setClearDialogOpen(false);
          }}
          onClick={(e) => {
            if (e.target === clearDialogRef.current) {
              setClearDialogOpen(false);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setClearDialogOpen(false);
            }
          }}
        >
          <div className="tpr-history-dialog-head">
            <h2
              id="clearHistoryDialogTitle"
              className="tpr-font-display m-0 text-[18px] font-bold leading-snug text-[var(--tpr-fg)]"
            >
              清空阅读足迹
            </h2>
            <button
              type="button"
              className="tpr-btn-icon-only h-[30px] w-[30px]"
              aria-label="关闭弹窗"
              onClick={() => setClearDialogOpen(false)}
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="tpr-history-dialog-body">
            <p id="clearHistoryDialogDesc" className="m-0 text-[var(--tpr-fg)]">
              确定清空全部阅读足迹？阅读位置与系列进度会保留。
            </p>
          </div>
          <div className="tpr-history-dialog-foot">
            <button
              type="button"
              className="tpr-btn-ghost"
              onClick={() => setClearDialogOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="tpr-btn-danger-solid"
              onClick={() => void handleConfirmClear()}
            >
              确认清空
            </button>
          </div>
        </dialog>
      ) : null}

      {/* 底部轻量操作反馈提示条 */}
      {toastMessage ? (
        <div className="tpr-toast-bar" role="status" aria-live="polite">
          <span className="min-w-0 flex-1 leading-snug">{toastMessage}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={dismissToast}
            className="inline-flex cursor-pointer border-0 bg-transparent p-1 text-inherit opacity-75 hover:opacity-100"
          >
            <svg
              className="h-[13px] w-[13px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ) : null}
    </div>
  );
}
