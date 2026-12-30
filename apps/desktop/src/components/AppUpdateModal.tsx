import { type AppUpdateAsset, type AppUpdateCheck, DB_LAYOUT, REPOSITORY_URL } from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useServices } from '../context.js';
import { type AppRuntimeInfo, getAppRuntimeInfo } from '../platform/app-info.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const APP_AUTO_CHECK_DELAY_MS = 3500;
let sessionAppAutoChecked = false;

export type AppUpdateModalStatus = 'available' | 'downloading' | 'applying' | 'error';

export interface AppUpdateProgress {
  readonly text: string;
  readonly percent: number | null;
  readonly phaseLabel: string | null;
}

export interface AppUpdateController {
  readonly canReopen: boolean;
  readonly reopenLabel: string;
  readonly reopenModal: () => void;
  readonly openAppUpdate: (result: AppUpdateCheck) => void;
  readonly checkAndOpen: () => Promise<AppUpdateCheck | null>;
}

const AppUpdateContext = createContext<AppUpdateController | null>(null);

export function useAppUpdate(): AppUpdateController | null {
  return useContext(AppUpdateContext);
}

function pickPreferredAsset(
  update: AppUpdateCheck,
  mode: 'installed' | 'portable',
): AppUpdateAsset | null {
  if (mode === 'installed') return update.setup ?? update.portable;
  return update.portable ?? update.setup;
}

function formatPublishedDate(publishedAt: string | null): string | null {
  if (!publishedAt) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(publishedAt.trim());
  return match?.[1] ?? publishedAt;
}

export function AppUpdateProvider({ children }: { readonly children: ReactNode }) {
  const services = useServices();
  const { settings, ready } = useSettingsContext();

  const [runtime, setRuntime] = useState<AppRuntimeInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AppUpdateModalStatus>('available');
  const [update, setUpdate] = useState<AppUpdateCheck | null>(null);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const downloadIdRef = useRef<string | null>(null);
  const titleId = useId();

  useEffect(() => {
    let alive = true;
    void getAppRuntimeInfo().then((info) => {
      if (alive && info) setRuntime(info);
    });
    return () => {
      alive = false;
    };
  }, []);

  const currentVersion = runtime?.version ?? services.app.getVersion();
  const runtimeMode: 'installed' | 'portable' = runtime?.mode ?? 'portable';

  // 启动后延迟 3.5s 静默检查一次程序本体更新（与数据库 1.5s 检查错峰）
  useEffect(() => {
    if (sessionAppAutoChecked) return;
    if (!ready || !settings.autoCheckAppUpdate) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || sessionAppAutoChecked) return;
      sessionAppAutoChecked = true;
      void (async () => {
        try {
          const result = await services.github.checkAppUpdate(REPOSITORY_URL, currentVersion, {
            mirrorUrl: settings.mirrorUrl,
          });
          if (cancelled || result.upToDate) return;
          setUpdate(result);
          setStatus('available');
          setErrorMessage(null);
          setOpen(true);
        } catch (cause) {
          console.warn('[app-update] 启动自动检查失败', cause);
        }
      })();
    }, APP_AUTO_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [currentVersion, ready, services, settings.autoCheckAppUpdate, settings.mirrorUrl]);

  const cancelActiveDownload = useCallback(async (): Promise<void> => {
    const id = downloadIdRef.current;
    if (!id) return;
    await services.github.cancelDownload(id).catch(() => undefined);
  }, [services]);

  const startInAppUpdate = useCallback(
    async (candidate: AppUpdateCheck): Promise<void> => {
      if (status === 'downloading' || status === 'applying') return;
      const asset = pickPreferredAsset(candidate, runtimeMode);
      if (!asset) {
        await services.platform.opener.openExternal(candidate.releaseUrl).catch(() => undefined);
        return;
      }

      if (!services.platform.updater) {
        await services.platform.opener.openExternal(asset.url).catch(() => undefined);
        return;
      }

      const downloadId = `app-${Date.now()}`;
      downloadIdRef.current = downloadId;
      setStatus('downloading');
      setErrorMessage(null);
      setProgress({ text: '正在连接更新源…', percent: null, phaseLabel: null });

      const destPath = services.platform.paths.join(
        services.platform.paths.dataDir,
        DB_LAYOUT.updatesDir,
        asset.name,
      );

      try {
        const downloaded = await services.github.downloadAppAsset(asset, destPath, {
          downloadId,
          mirrorUrl: settings.mirrorUrl,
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
        downloadIdRef.current = null;
        setStatus('applying');
        setProgress({
          text:
            runtimeMode === 'installed'
              ? '校验通过，正在启动安装程序…'
              : '校验通过，正在准备原地替换并重启…',
          percent: 100,
          phaseLabel: '校验通过',
        });
        await services.platform.updater.applyUpdate(downloaded.path, runtimeMode);
      } catch (cause) {
        downloadIdRef.current = null;
        const message = describe(cause);
        setProgress(null);
        if (message.includes('已取消')) {
          setStatus('available');
          setErrorMessage(null);
          return;
        }
        setErrorMessage(message);
        setStatus('error');
      }
    },
    [runtimeMode, services, settings.mirrorUrl, status],
  );

  const openAppUpdate = useCallback((result: AppUpdateCheck): void => {
    setUpdate(result);
    setErrorMessage(null);
    setProgress(null);
    setStatus('available');
    setOpen(true);
  }, []);

  const checkAndOpen = useCallback(async (): Promise<AppUpdateCheck | null> => {
    const result = await services.github.checkAppUpdate(REPOSITORY_URL, currentVersion, {
      mirrorUrl: settings.mirrorUrl,
    });
    if (!result.upToDate) {
      openAppUpdate(result);
    }
    return result;
  }, [currentVersion, openAppUpdate, services, settings.mirrorUrl]);

  const dismiss = useCallback((): void => {
    if (status === 'downloading' || status === 'applying') return;
    setOpen(false);
    setProgress(null);
  }, [status]);

  const reopenModal = useCallback((): void => {
    setOpen(true);
  }, []);

  const canReopen = !open && update !== null && !update.upToDate;
  const reopenLabel = update ? `新版程序 v${update.latest}` : '程序有更新';

  const controller = useMemo<AppUpdateController>(
    () => ({
      canReopen,
      reopenLabel,
      reopenModal,
      openAppUpdate,
      checkAndOpen,
    }),
    [canReopen, checkAndOpen, openAppUpdate, reopenLabel, reopenModal],
  );

  const preferredAsset = update ? pickPreferredAsset(update, runtimeMode) : null;
  const isBusy = status === 'downloading' || status === 'applying';
  const publishedDate = update ? formatPublishedDate(update.publishedAt) : null;

  const modalNode =
    open && update !== null ? (
      <div className="tpr-update-modal-layer">
        <button
          type="button"
          tabIndex={-1}
          aria-label="关闭程序更新弹窗"
          disabled={isBusy}
          onClick={dismiss}
          className="tpr-update-modal-scrim cursor-default border-0 p-0"
        />

        <section
          className="tpr-update-modal-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <header className="tpr-update-modal-head">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="tpr-update-modal-icon-box" aria-hidden="true">
                <svg
                  className="h-[17px] w-[17px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </div>
              <h2
                id={titleId}
                className="tpr-font-display tpr-truncate m-0 text-[18px] leading-snug font-bold text-[var(--tpr-fg)]"
              >
                发现新版本程序
              </h2>
            </div>

            <button
              type="button"
              className="tpr-update-modal-close"
              disabled={isBusy}
              aria-label="关闭程序更新弹窗"
              onClick={dismiss}
            >
              ×
            </button>
          </header>

          <div className="tpr-update-modal-body">
            <div className="tpr-update-version-card">
              <div className="tpr-update-version-compare">
                <span className="tpr-update-version-old">v{update.current ?? currentVersion}</span>
                <span className="text-[var(--tpr-muted)]" aria-hidden="true">
                  →
                </span>
                <span className="tpr-update-version-new">v{update.latest}</span>
              </div>

              <div className="tpr-update-version-divider" aria-hidden="true" />

              <div className="tpr-update-asset-row">
                <div className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--tpr-fg-2)]">
                  <span className="tpr-font-mono-num tpr-truncate">
                    {preferredAsset?.name ?? '未找到安装包'}
                  </span>
                  <span className="shrink-0 rounded bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-muted)]">
                    {runtimeMode === 'installed' ? '安装版' : '免安装版'}
                  </span>
                </div>
                {publishedDate !== null ? (
                  <div className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                    发布日期：{publishedDate}
                    {preferredAsset?.sha256 ? ' · 支持 SHA-256 校验' : ''}
                  </div>
                ) : null}
              </div>
            </div>

            {update.notes ? (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-[var(--tpr-fg-2)]">
                {update.notes}
              </div>
            ) : null}

            {isBusy && progress !== null ? (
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
                    style={
                      progress.percent !== null ? { width: `${progress.percent}%` } : undefined
                    }
                  />
                </div>
              </div>
            ) : null}

            {status === 'error' && errorMessage ? (
              <div className="tpr-update-error-box" role="alert">
                <p className="m-0 break-words text-[13px] font-medium">{errorMessage}</p>
              </div>
            ) : null}

            <p className="m-0 text-[12px] leading-relaxed text-[var(--tpr-muted)]">
              升级程序不会影响本地书库、收藏夹与阅读足迹。
              {runtimeMode === 'portable'
                ? '免安装版将在下载校验完成后自动退出、替换可执行文件并重启。'
                : '安装版将在下载校验完成后自动拉起新版安装向导。'}
            </p>
          </div>

          <footer className="tpr-update-modal-foot">
            {status === 'downloading' ? (
              <button
                type="button"
                className="tpr-update-btn-ghost"
                onClick={() => void cancelActiveDownload()}
              >
                取消下载
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="tpr-update-btn-ghost"
                  disabled={isBusy}
                  onClick={dismiss}
                >
                  稍后
                </button>
                <button
                  type="button"
                  className="tpr-update-btn-ghost"
                  disabled={isBusy}
                  onClick={() =>
                    void services.platform.opener
                      .openExternal(update.releaseUrl)
                      .catch(() => undefined)
                  }
                >
                  打开发布页
                </button>
              </>
            )}
            <button
              type="button"
              className="tpr-update-btn-primary"
              disabled={isBusy || preferredAsset === null}
              onClick={() => void startInAppUpdate(update)}
            >
              <span>
                {status === 'downloading'
                  ? '下载中…'
                  : status === 'applying'
                    ? '正在重启更新…'
                    : status === 'error'
                      ? '重试更新'
                      : services.platform.updater
                        ? '立即下载并更新'
                        : '前往下载'}
              </span>
            </button>
          </footer>
        </section>
      </div>
    ) : null;

  const canPortal = typeof document !== 'undefined';

  return (
    <AppUpdateContext.Provider value={controller}>
      {children}
      {modalNode !== null ? (canPortal ? createPortal(modalNode, document.body) : modalNode) : null}
    </AppUpdateContext.Provider>
  );
}
