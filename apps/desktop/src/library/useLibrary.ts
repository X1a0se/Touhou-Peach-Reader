import {
  hasUnexportedLocalEdits as checkUnexportedLocalEdits,
  type DBSnapshot,
  type ExportSelection,
  type LocalEditState,
  type ProgressUpdate,
  type Services,
  suggestExportFileName,
} from '@tpr/core';
import type { Issue } from '@tpr/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  downloadTprFile,
  onTauriDrop,
  pickTprFile,
  pickTprSavePath,
  readFileBytes,
  stageTprFile,
} from '../platform/files.js';
import {
  dismissReceipt,
  EMPTY_RECEIPT_QUEUE,
  enqueueReceipt,
  exportReceiptText,
  importReceiptText,
  nextReceiptId,
  type OperationReceipt,
  promoteReceipt,
  type ReceiptKind,
  type ReceiptQueue,
  type ReceiptText,
} from './receipt.js';

export type LibraryStatus = 'loading' | 'empty' | 'ready';

/** importBytes 的结果：调用方需要据此判断是否真的导入成功（不再吞错） */
export type ImportBytesOutcome =
  | { readonly ok: true; readonly error: null }
  | { readonly ok: false; readonly error: string };

export interface OverwriteGuardRequest {
  /** 触发覆盖操作的来源描述，用于在确认弹窗中明确告知用户。 */
  readonly sourceLabel: string;
  /**
   * 为 true 时：只要当前已载入本地书库（即使尚未产生未导出编辑记录），也弹出覆盖确认弹窗；
   * 为 false 时：仅在检测到未导出本地编辑改动时拦截（如已在更新确认弹窗内的「立即更新」）。
   * 默认 `true`。
   */
  readonly requireConfirmWhenLoaded?: boolean;
  /** 用户明确选择「放弃本地改动并继续覆盖 / 确认继续覆盖导入」后执行的动作。 */
  readonly onProceed: () => unknown;
  /** 用户选择「改去合并数据库」时的附加回调（例如关闭上层弹窗）。 */
  readonly onGoMerge?: () => void;
  /** 用户取消/关闭拦截弹窗时的附加回调。 */
  readonly onCancel?: () => void;
}

export interface LibraryState {
  status: LibraryStatus;
  snapshot: DBSnapshot | null;
  busy: boolean;
  /** 当前本地书库的编辑/导出/导入时间戳元数据。 */
  localEditState: LocalEditState;
  /** 是否存在尚未全库导出的本地编辑改动。 */
  hasUnexportedLocalEdits: boolean;
  /** 当前被拦截、等待用户裁决的覆盖请求；无拦截时为 null。 */
  pendingOverwriteGuard: OverwriteGuardRequest | null;
  /** 正在进行的导入 / 导出进度（Goal 31）；空闲时为 null */
  progress: ProgressUpdate | null;
  /** 最近一次导入 / 导出 / 合并的完成回执，由 Layout 里唯一的回执组件消费 */
  receipt: OperationReceipt | null;
  error: string | null;
  warnings: Issue[];
  importBytes(bytes: Uint8Array): Promise<ImportBytesOutcome>;
  /** 直接导入已下载到 app data 内的 .tpr 文件（流式落盘路径，不经 JS Base64 往返），导入后自动清理临时文件 */
  importDownloadedFile(
    stagedPath: string,
    opts?: { sha256?: string | null; migrateUserDataFrom?: string | null; cleanup?: boolean },
  ): Promise<ImportBytesOutcome>;
  importPath(path: string): Promise<void>;
  exportAll(): Promise<boolean>;
  /** 导出单篇/选中（Goal 10）。返回是否成功写出文件。 */
  exportSelection(selection: ExportSelection): Promise<boolean>;
  pickAndImport(): Promise<void>;
  /**
   * 覆盖前强拦截护栏：
   * - 无未导出本地改动时直接执行 `request.onProceed()` 并返回 `true`；
   * - 存在未导出本地改动时弹出高优先级确认弹窗并返回 `false`。
   */
  guardOverwrite(request: OverwriteGuardRequest): boolean;
  dismissOverwriteGuard(): void;
  /** 编辑器写完内存后来刷新 Provider 里的 snapshot（不重读磁盘）。 */
  refresh(): Promise<void>;
  /** 发布完成回执：导入 / 导出在这里，合并等页面级操作也从同一队列发。 */
  publishReceipt(kind: ReceiptKind, text: ReceiptText): void;
  dismissReceipt(): void;
  /** 页面级后台任务（合并、在线下载）向全局右侧进度抽屉汇报进度；传 null 清空。 */
  reportProgress(progress: ProgressUpdate | null): void;
  /** 页面级拖拽接管（如合并页）：挂载期间优先接收原生拖入的 .tpr 路径，返回卸载清理函数。 */
  registerDropHandler(handler: (paths: string[]) => void): () => void;
  /** 由 LibraryProvider 调用：若存在页面级拖拽处理器则转发并返回 true，否则返回 false。 */
  dispatchDrop(paths: string[]): boolean;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function useLibrary(services: Services): LibraryState {
  const [status, setStatus] = useState<LibraryStatus>('loading');
  const [snapshot, setSnapshot] = useState<DBSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipts, setReceipts] = useState<ReceiptQueue>(EMPTY_RECEIPT_QUEUE);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Issue[]>([]);
  const [progress, setProgress] = useState<ProgressUpdate | null>(null);
  const [externalProgress, setExternalProgress] = useState<ProgressUpdate | null>(null);
  const [localEditState, setLocalEditState] = useState<LocalEditState>(() =>
    services.library.localEditState(),
  );
  const [pendingOverwriteGuard, setPendingOverwriteGuard] = useState<OverwriteGuardRequest | null>(
    null,
  );
  const effectiveProgress = progress ?? externalProgress;
  const hasUnexportedLocalEdits = checkUnexportedLocalEdits(localEditState);
  const imported = useRef(false);
  const receiptSeq = useRef(0);
  const dropHandlersRef = useRef<Array<(paths: string[]) => void>>([]);

  const registerDropHandler = useCallback((handler: (paths: string[]) => void): (() => void) => {
    dropHandlersRef.current.push(handler);
    return () => {
      const idx = dropHandlersRef.current.lastIndexOf(handler);
      if (idx >= 0) dropHandlersRef.current.splice(idx, 1);
    };
  }, []);

  const dispatchDrop = useCallback((paths: string[]): boolean => {
    const active = dropHandlersRef.current[dropHandlersRef.current.length - 1];
    if (!active) return false;
    active(paths);
    return true;
  }, []);

  // 订阅 @tpr/core 中的本地编辑状态，确保编辑器/导出/导入/合并任何写入后都能即时同步
  useEffect(() => {
    setLocalEditState(services.library.localEditState());
    return services.library.subscribeLocalEditState(() => {
      setLocalEditState(services.library.localEditState());
    });
  }, [services]);

  const reportProgress = useCallback((next: ProgressUpdate | null): void => {
    setExternalProgress(next);
  }, []);

  const publishReceipt = useCallback((kind: ReceiptKind, text: ReceiptText): void => {
    receiptSeq.current += 1;
    const receipt: OperationReceipt = {
      id: nextReceiptId(kind, receiptSeq.current),
      kind,
      title: text.title,
      detail: text.detail,
    };
    setReceipts((prev) => enqueueReceipt(prev, receipt));
  }, []);

  const dismiss = useCallback((): void => {
    setReceipts((prev) => dismissReceipt(prev));
  }, []);

  // 进度浮层还没退场时先不弹回执：等进度结束再展示，也不等固定时长。
  const progressActive = effectiveProgress !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: receipts 更新且无进度浮层时需立即提升展示
  useEffect(() => {
    if (progressActive) return;
    setReceipts((prev) => promoteReceipt(prev, false));
  }, [progressActive, receipts]);

  // 启动即恢复上次打开的库：这是"重启应用后数据还在"的验收路径
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const restored = await services.library.restore();
        if (cancelled) return;
        setSnapshot(restored);
        setStatus(restored ? 'ready' : 'empty');
      } catch (cause) {
        if (cancelled) return;
        setError(describe(cause));
        setStatus('empty');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [services]);

  // 书库就绪后在浏览器空闲时预热全文搜索索引，降低首次进入搜索页的冷启动等待。
  useEffect(() => {
    if (status !== 'ready' || !snapshot) return;
    let cancelled = false;
    const warm = () => {
      if (cancelled) return;
      void services.search.ready().catch(() => {
        // 预热失败不打扰用户；进入搜索页时仍会按需重试并报告错误。
      });
    };
    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === 'function') {
      const id = idleApi.requestIdleCallback(warm, { timeout: 1200 });
      return () => {
        cancelled = true;
        idleApi.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(warm, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [status, snapshot, services]);

  const importBytes = useCallback(
    async (bytes: Uint8Array): Promise<ImportBytesOutcome> => {
      if (busy) {
        return { ok: false, error: '正在导入另一个数据库，请稍候再试' };
      }
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        const outcome = await services.library.importBytes(bytes, { onProgress: setProgress });
        imported.current = true;
        setSnapshot(outcome.snapshot);
        setWarnings([...outcome.report.warnings]);
        setStatus('ready');
        publishReceipt(
          'import',
          importReceiptText(
            outcome.snapshot.manifest.name,
            outcome.snapshot.articles.length,
            outcome.snapshot.series.length,
            outcome.mergedTags,
          ),
        );
        return { ok: true, error: null };
      } catch (cause) {
        const message = describe(cause);
        setError(message);
        return { ok: false, error: message };
      } finally {
        setProgress(null);
        setBusy(false);
      }
    },
    [busy, publishReceipt, services],
  );

  const importDownloadedFile = useCallback(
    async (
      stagedPath: string,
      opts?: { sha256?: string | null; migrateUserDataFrom?: string | null; cleanup?: boolean },
    ): Promise<ImportBytesOutcome> => {
      if (busy) {
        return { ok: false, error: '正在导入另一个数据库，请稍候再试' };
      }
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        const outcome = await services.library.importZip(stagedPath, {
          onProgress: setProgress,
          ...(opts?.sha256 ? { sha256: opts.sha256 } : {}),
          ...(opts?.migrateUserDataFrom ? { migrateUserDataFrom: opts.migrateUserDataFrom } : {}),
        });
        imported.current = true;
        setSnapshot(outcome.snapshot);
        setWarnings([...outcome.report.warnings]);
        setStatus('ready');
        publishReceipt(
          'import',
          importReceiptText(
            outcome.snapshot.manifest.name,
            outcome.snapshot.articles.length,
            outcome.snapshot.series.length,
            outcome.mergedTags,
          ),
        );
        return { ok: true, error: null };
      } catch (cause) {
        const message = describe(cause);
        setError(message);
        return { ok: false, error: message };
      } finally {
        if (opts?.cleanup !== false) {
          await services.platform.fs.remove(stagedPath).catch(() => undefined);
        }
        setProgress(null);
        setBusy(false);
      }
    },
    [busy, publishReceipt, services],
  );

  const importPath = useCallback(
    async (path: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      setProgress(null);
      let staged: string | null = null;
      try {
        // 外部路径（桌面拖入 / 文件对话框）先复制进 app data，Rust 解压只认 app data 内的路径。
        staged = await stageTprFile(path);
        const outcome = await services.library.importZip(staged, { onProgress: setProgress });
        imported.current = true;
        setSnapshot(outcome.snapshot);
        setWarnings([...outcome.report.warnings]);
        setStatus('ready');
        publishReceipt(
          'import',
          importReceiptText(
            outcome.snapshot.manifest.name,
            outcome.snapshot.articles.length,
            outcome.snapshot.series.length,
            outcome.mergedTags,
          ),
        );
      } catch (cause) {
        setError(describe(cause));
      } finally {
        if (staged && staged !== path) {
          await services.platform.fs.remove(staged).catch(() => undefined);
        }
        setProgress(null);
        setBusy(false);
      }
    },
    [busy, publishReceipt, services],
  );

  const pickAndImport = useCallback(async () => {
    const path = await pickTprFile();
    if (path) await importPath(path);
  }, [importPath]);

  const exportSelection = useCallback(
    async (selection: ExportSelection): Promise<boolean> => {
      if (!snapshot) return false;
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        if (services.platform.kind === 'tauri') {
          // 桌面端：先选目标，再让 Rust 直接把工作目录写成 .tpr；ZIP 不进 JS。
          const target = await pickTprSavePath(suggestExportFileName(snapshot.manifest.name));
          if (!target) return false;
          const result = await services.library.exportToPath(selection, target, {
            onProgress: setProgress,
          });
          setWarnings((prev) => [...prev, ...result.warnings]);
          publishReceipt('export', exportReceiptText(true, target));
          return true;
        }
        // 浏览器预览：保留字节下载回退，只适合小库。
        const result = await services.library.export(selection, { onProgress: setProgress });
        const saved = await downloadTprFile(result.fileName, result.bytes);
        setWarnings((prev) => [...prev, ...result.warnings]);
        publishReceipt('export', exportReceiptText(false, saved));
        return true;
      } catch (cause) {
        setError(describe(cause));
        return false;
      } finally {
        setProgress(null);
        setBusy(false);
      }
    },
    [publishReceipt, services, snapshot],
  );

  const exportAll = useCallback(async (): Promise<boolean> => {
    return exportSelection({ all: true });
  }, [exportSelection]);

  const guardOverwrite = useCallback(
    (request: OverwriteGuardRequest): boolean => {
      const dirty = services.library.hasUnexportedLocalEdits();
      const hasLoadedLibrary = services.library.current() !== null;
      const shouldConfirm =
        dirty || (request.requireConfirmWhenLoaded !== false && hasLoadedLibrary);
      if (shouldConfirm) {
        setPendingOverwriteGuard(request);
        return false;
      }
      void request.onProceed();
      return true;
    },
    [services],
  );

  const dismissOverwriteGuard = useCallback((): void => {
    setPendingOverwriteGuard(null);
  }, []);

  const refresh = useCallback(async () => {
    setSnapshot(services.library.snapshot());
    setLocalEditState(services.library.localEditState());
  }, [services]);

  return useMemo<LibraryState>(
    () => ({
      status,
      snapshot,
      busy,
      localEditState,
      hasUnexportedLocalEdits,
      pendingOverwriteGuard,
      progress: effectiveProgress,
      receipt: receipts.current,
      error,
      warnings,
      importBytes,
      importDownloadedFile,
      importPath,
      exportAll,
      exportSelection,
      pickAndImport,
      guardOverwrite,
      dismissOverwriteGuard,
      refresh,
      publishReceipt,
      dismissReceipt: dismiss,
      reportProgress,
      registerDropHandler,
      dispatchDrop,
    }),
    [
      status,
      snapshot,
      busy,
      localEditState,
      hasUnexportedLocalEdits,
      pendingOverwriteGuard,
      effectiveProgress,
      receipts.current,
      error,
      warnings,
      importBytes,
      importDownloadedFile,
      importPath,
      exportAll,
      exportSelection,
      pickAndImport,
      guardOverwrite,
      dismissOverwriteGuard,
      refresh,
      publishReceipt,
      dismiss,
      reportProgress,
      registerDropHandler,
      dispatchDrop,
    ],
  );
}

/** 桌面端原生拖拽 → 路径导入（Tauri 拦截了 HTML5 drop）。 */
export function useNativeDrop(onPaths: (paths: string[]) => void): void {
  useEffect(() => onTauriDrop(onPaths), [onPaths]);
}

export { readFileBytes };
