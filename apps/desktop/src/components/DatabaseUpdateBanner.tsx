import type { UpdateCheck } from '@tpr/core';
import { useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const AUTO_CHECK_DELAY_MS = 1500;

/** 本次应用会话是否已完成启动自动检查（避免进入/退出阅读页导致组件重挂载后重复弹窗）。 */
let sessionAutoChecked = false;

function downloadSource(update: UpdateCheck): string {
  // 优先用检查结果里的资产直链，避免下载前再请求一次 API（也避开 API 限额）。
  if (update.assetUrl !== null) return update.assetUrl;
  // 没有资产直链时退回 release/tag 地址；中文标签需要转义，url.ts 会解码。
  return `https://github.com/${update.owner}/${update.repo}/releases/tag/${encodeURIComponent(update.tag)}`;
}

function formatPublishedDate(publishedAt: string | null): string | null {
  if (!publishedAt) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(publishedAt.trim());
  return match?.[1] ?? publishedAt;
}

interface ProgressState {
  text: string;
  percent: number | null;
  phaseLabel: string | null;
}

/**
 * 启动后自动检查数据库更新，并以居中纸感弹窗提示。
 *
 * 每次打开应用只自动检查并最多弹出一次（模块级会话标记 + StrictMode 下清理定时器去重）；
 * 检查失败静默，不打断阅读。开启「自动导入」时会直接下载并覆盖当前库。
 */
export function DatabaseUpdateBanner() {
  const services = useServices();
  const library = useLibraryContext();
  const { settings, ready } = useSettingsContext();
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const safetyNoteId = useId();

  const source = settings.defaultSource.trim();
  const current = library.snapshot;

  const dismiss = useCallback((): void => {
    if (updating) return;
    setDismissed(true);
    setError(null);
    setProgress(null);
  }, [updating]);

  const applyUpdate = useCallback(
    async (candidate: UpdateCheck): Promise<void> => {
      if (updating) return;
      setUpdating(true);
      setError(null);
      setProgress({ text: '正在下载…', percent: null, phaseLabel: null });
      try {
        const result = await services.github.download(downloadSource(candidate), {
          onProgress: (received, total) => {
            const mb = (received / 1024 / 1024).toFixed(1);
            if (total && total > 0) {
              const pct = Math.min(100, Math.round((received / total) * 100));
              setProgress({
                text: `正在下载 ${mb} / ${(total / 1024 / 1024).toFixed(1)} MB…`,
                percent: pct,
                phaseLabel: `${pct}%`,
              });
            } else {
              setProgress({
                text: `正在下载 ${mb} MB…`,
                percent: null,
                phaseLabel: null,
              });
            }
          },
        });
        setProgress({ text: '正在导入…', percent: null, phaseLabel: '写入索引' });
        const outcome = await library.importBytes(result.bytes);
        if (!outcome.ok) {
          setError(outcome.error);
          return;
        }
        setUpdate(null);
      } catch (cause) {
        setError(describe(cause));
      } finally {
        setUpdating(false);
        setProgress(null);
      }
    },
    [library, services, updating],
  );

  useEffect(() => {
    if (sessionAutoChecked) return;
    if (!ready || !settings.autoCheckDatabaseUpdate) return;
    if (source.length === 0) return;
    if (library.status !== 'ready' || current === null || library.busy) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || sessionAutoChecked) return;
      sessionAutoChecked = true;
      void (async () => {
        try {
          const result = await services.github.checkUpdate(source, current.manifest.version, {
            localUpdatedAt: current.manifest.updatedAt,
          });
          if (cancelled) return;
          if (result.upToDate || result.assetName === null) return;
          setUpdate(result);
          if (settings.autoImportDatabaseUpdate) {
            await applyUpdate(result);
          }
        } catch (cause) {
          // 自动检查失败不打断启动；设置页仍可手动检查。
          console.warn('[database-update] 自动检查失败', cause);
        }
      })();
    }, AUTO_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    ready,
    settings.autoCheckDatabaseUpdate,
    settings.autoImportDatabaseUpdate,
    source,
    current,
    library.status,
    library.busy,
    services,
    applyUpdate,
  ]);

  const visible = update !== null && !dismissed && !update.upToDate && update.assetName !== null;

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !updating) {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, updating, dismiss]);

  if (!visible || update === null || update.assetName === null) return null;

  const publishedDate = formatPublishedDate(update.publishedAt);

  const modal = (
    <div className="tpr-update-modal-layer">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭更新弹窗"
        disabled={updating}
        onClick={dismiss}
        className="tpr-update-modal-scrim cursor-default border-0 p-0"
      />

      <section
        className="tpr-update-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={safetyNoteId}
      >
        {/* 1. 顶部标题区：轻量更新图标 + 宋体标题 + 关闭按钮（更新中禁用） */}
        <header className="tpr-update-modal-head">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="tpr-update-modal-icon-box" aria-hidden="true">
              <svg
                className="h-[17px] w-[17px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </div>
            <h2
              id={titleId}
              className="tpr-font-display tpr-truncate m-0 text-[18px] leading-snug font-bold text-[var(--tpr-fg)]"
            >
              数据库有更新
            </h2>
          </div>

          <button
            type="button"
            className="tpr-update-modal-close"
            disabled={updating}
            aria-label="关闭更新弹窗"
            title={updating ? '更新进行中，暂不可关闭' : '关闭'}
            onClick={dismiss}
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

        {/* 2. 正文内容区：版本对比与包信息卡 + 动态状态区 + 安心小提示 */}
        <div className="tpr-update-modal-body">
          <div className="tpr-update-version-card">
            <div className="tpr-update-version-compare">
              <span
                className={
                  update.current === null
                    ? 'tpr-update-version-old is-empty'
                    : 'tpr-update-version-old'
                }
              >
                {update.current ?? '未导入'}
              </span>
              <svg
                className="h-4 w-4 shrink-0 text-[var(--tpr-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="13 6 19 12 13 18" />
              </svg>
              <span className="tpr-update-version-new">{update.latest}</span>
            </div>

            <div className="tpr-update-version-divider" aria-hidden="true" />

            <div className="tpr-update-asset-row">
              <div className="flex min-w-0 items-center gap-2">
                <svg
                  className="h-[14px] w-[14px] shrink-0 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="8" y1="13" x2="16" y2="13" />
                  <line x1="8" y1="17" x2="13" y2="17" />
                </svg>
                <span
                  className="tpr-font-mono-num tpr-truncate text-[12.5px] text-[var(--tpr-fg-2)]"
                  title={update.assetName}
                >
                  {update.assetName}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 pl-[22px] text-[11.5px] text-[var(--tpr-muted)]">
                <span className="tpr-font-mono-num tpr-truncate">
                  GitHub · {update.owner}/{update.repo}
                </span>
                {publishedDate !== null ? (
                  <span className="tpr-font-mono-num shrink-0 whitespace-nowrap">
                    {publishedDate}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {/* 下载 / 导入中进度区 */}
          {progress !== null ? (
            <div className="tpr-update-progress-box" role="status" aria-live="polite">
              <div className="flex items-center justify-between gap-3">
                <span className="tpr-font-mono-num text-[13px] font-medium text-[var(--tpr-fg)]">
                  {progress.text}
                </span>
                {progress.phaseLabel !== null ? (
                  <span className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-muted)]">
                    {progress.phaseLabel}
                  </span>
                ) : null}
              </div>
              <div
                className="tpr-update-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                {...(progress.percent !== null ? { 'aria-valuenow': progress.percent } : {})}
              >
                <div
                  className={
                    progress.percent === null
                      ? 'tpr-update-progress-fill is-indeterminate'
                      : 'tpr-update-progress-fill'
                  }
                  style={progress.percent !== null ? { width: `${progress.percent}%` } : undefined}
                />
              </div>
            </div>
          ) : null}

          {/* 更新失败错误提示框 */}
          {error !== null ? (
            <div className="tpr-update-error-box" role="alert">
              <svg
                className="mt-[2px] h-4 w-4 shrink-0 text-[var(--tpr-danger)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div className="min-w-0">
                <p className="m-0 break-words font-medium">{error}</p>
              </div>
            </div>
          ) : null}

          {/* 3. 安心小提示 */}
          <div
            id={safetyNoteId}
            className="flex items-start gap-2 px-0.5 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]"
          >
            <svg
              className="mt-[3px] h-[14px] w-[14px] shrink-0 text-[var(--tpr-success)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <polyline points="9 12 11 14 15 10" />
            </svg>
            <p className="m-0">本地收藏夹与阅读足迹独立保存，更新数据库不会丢失</p>
          </div>
        </div>

        {/* 4. 底部操作栏：次按钮（Ghost）+ 主按钮（绯桃强调色） */}
        <footer className="tpr-update-modal-foot">
          <button
            type="button"
            className="tpr-update-btn-ghost"
            disabled={updating}
            onClick={dismiss}
          >
            稍后
          </button>
          <button
            type="button"
            className="tpr-update-btn-primary"
            disabled={updating || library.busy}
            onClick={() => void applyUpdate(update)}
          >
            {updating ? (
              <svg
                className="tpr-spin h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.22-8.56" />
              </svg>
            ) : null}
            <span>{updating ? '更新中…' : error === null ? '立即更新' : '重试更新'}</span>
          </button>
        </footer>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
