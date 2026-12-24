/**
 * 应用诊断日志服务（运行在 @tpr/core，零 Tauri / Node / React 依赖）。
 *
 * - 内存保留最近 MAX_MEMORY_ENTRIES 条结构化日志，供设置页实时计数与预览；
 * - 通过 Platform.fs 持久化到 `$APPDATA/logs/current.log`，超过 MAX_FILE_BYTES 时自动轮转到 `previous.log`；
 * - 支持跨会话恢复：崩溃重启后依然可以把上一次会话的日志连同当前会话一起导出；
 * - 若桌面端写入了 `$APPDATA/logs/rust-panic.log`，导出诊断报告时会自动附带。
 */
import type { Platform } from '@tpr/platform';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  /** ISO 8601 UTC 时间戳 */
  readonly ts: string;
  readonly level: LogLevel;
  /** 来源模块，例如 'app' | 'window' | 'router' | 'console' | 'ipc' */
  readonly scope: string;
  readonly message: string;
  /** 可选错误堆栈或结构化上下文（已截断） */
  readonly detail?: string;
}

export interface LogExportDatabaseInfo {
  readonly loaded: boolean;
  readonly databaseId?: string | undefined;
  readonly name?: string | undefined;
  readonly version?: string | undefined;
  readonly schemaVersion?: number | undefined;
  readonly articles?: number | undefined;
  readonly series?: number | undefined;
  readonly tags?: number | undefined;
}

export interface LogExportSettingsInfo {
  readonly theme?: string | undefined;
  readonly uiStyle?: string | undefined;
  readonly readingFont?: string | undefined;
  readonly fontSize?: number | undefined;
  readonly autoCheckDatabaseUpdate?: boolean | undefined;
}

export interface LogExportContext {
  readonly appName: string;
  readonly appVersion: string;
  readonly platformKind: Platform['kind'];
  readonly runMode?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly database?: LogExportDatabaseInfo | undefined;
  readonly settings?: LogExportSettingsInfo | undefined;
}

export interface LogStats {
  /** 当前会话记录的日志总数 */
  readonly sessionCount: number;
  /** 当前会话 error 级别计数 */
  readonly errorCount: number;
  /** 当前会话 warn 级别计数 */
  readonly warnCount: number;
  /** 当前日志文件体积（字节估算） */
  readonly currentFileBytes: number;
  /** 是否存在上一轮转日志文件 */
  readonly hasPreviousFile: boolean;
  /** 日志目录绝对路径 */
  readonly logDir: string;
}

export interface LoggerOptions {
  /** 单个日志文件轮转阈值，默认 512 KB */
  readonly maxFileBytes?: number;
  /** 内存环形缓冲上限，默认 500 条 */
  readonly maxMemoryEntries?: number;
  /** 普通日志批量落盘延迟（毫秒），默认 1500 ms；测试可设为 0 */
  readonly flushDelayMs?: number;
  /** 自定义时钟，测试用 */
  readonly now?: () => Date;
}

export interface Logger {
  /** 从磁盘载入历史日志状态（幂等，不抛出） */
  init(): Promise<void>;
  log(level: LogLevel, scope: string, message: string, detail?: unknown): void;
  debug(scope: string, message: string, detail?: unknown): void;
  info(scope: string, message: string, detail?: unknown): void;
  warn(scope: string, message: string, detail?: unknown): void;
  error(scope: string, message: string, detail?: unknown): void;
  /** 强制把内存中的待写入内容刷到磁盘 */
  flush(): Promise<void>;
  /** 返回最近 N 条内存日志（按时间正序） */
  getRecent(limit?: number): readonly LogEntry[];
  /** 返回当前统计信息 */
  getStats(): LogStats;
  /** 组装完整的纯文本诊断报告（含环境摘要 + 历史日志 + 当前日志 + 可选 Rust panic 日志） */
  formatExportReport(context: LogExportContext): Promise<string>;
  /** 清空内存缓冲并删除磁盘上的日志文件 */
  clear(): Promise<void>;
  /** 订阅日志变化（用于设置页刷新统计与预览） */
  subscribe(listener: () => void): () => void;
}

export const LOG_DIR_NAME = 'logs';
export const CURRENT_LOG_FILE = 'current.log';
export const PREVIOUS_LOG_FILE = 'previous.log';
export const RUST_PANIC_LOG_FILE = 'rust-panic.log';

const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_MEMORY_ENTRIES = 500;
const DEFAULT_FLUSH_DELAY_MS = 1500;
const MAX_DETAIL_CHARS = 4000;
const MAX_MESSAGE_CHARS = 1000;

const textEncoder = new TextEncoder();

function byteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}… [truncated ${text.length - maxChars} chars]`;
}

/** 把任意错误对象或附加数据格式化为可读文本，绝不抛出。 */
export function formatLogDetail(detail: unknown): string | undefined {
  if (detail === undefined || detail === null) return undefined;
  if (typeof detail === 'string') {
    const trimmed = detail.trim();
    return trimmed.length > 0 ? truncate(trimmed, MAX_DETAIL_CHARS) : undefined;
  }
  if (detail instanceof Error) {
    const parts: string[] = [];
    parts.push(detail.stack ? detail.stack : `${detail.name}: ${detail.message}`);
    const withCause = detail as Error & { cause?: unknown };
    if (withCause.cause !== undefined) {
      const causeText = formatLogDetail(withCause.cause);
      if (causeText) parts.push(`Caused by: ${causeText}`);
    }
    return truncate(parts.join('\n'), MAX_DETAIL_CHARS);
  }
  try {
    return truncate(JSON.stringify(detail, null, 2), MAX_DETAIL_CHARS);
  } catch {
    return truncate(String(detail), MAX_DETAIL_CHARS);
  }
}

export function formatLogEntry(entry: LogEntry): string {
  const header = `[${entry.ts}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`;
  if (!entry.detail) return header;
  const indented = entry.detail
    .split(/\r?\n/)
    .map((line) => `  ${line}`)
    .join('\n');
  return `${header}\n${indented}`;
}

/** 生成带时间戳的导出文件名，例如 `tpr-log-20261215-155100.log`。 */
export function formatLogFileName(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const mo = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const s = pad(date.getSeconds());
  return `tpr-log-${y}${mo}${d}-${h}${mi}${s}.log`;
}

export function createLogger(platform: Platform, options: LoggerOptions = {}): Logger {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxMemoryEntries = options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES;
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const now = options.now ?? (() => new Date());

  const logDir = platform.paths.join(platform.paths.dataDir, LOG_DIR_NAME);
  const currentPath = platform.paths.join(logDir, CURRENT_LOG_FILE);
  const previousPath = platform.paths.join(logDir, PREVIOUS_LOG_FILE);
  const rustPanicPath = platform.paths.join(logDir, RUST_PANIC_LOG_FILE);

  const memoryEntries: LogEntry[] = [];
  const listeners = new Set<() => void>();

  let sessionCount = 0;
  let errorCount = 0;
  let warnCount = 0;
  let initialized = false;
  let initPromise: Promise<void> | null = null;

  /** 当前日志文件累计文本（含启动时从磁盘读回的历史内容 + 本会话新增内容） */
  let currentText = '';
  let previousText = '';
  let dirty = false;
  let persisting = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // 监听器异常不影响日志核心
      }
    }
  };

  const safeReadText = async (path: string): Promise<string> => {
    try {
      if (!(await platform.fs.exists(path))) return '';
      return await platform.fs.readText(path);
    } catch {
      return '';
    }
  };

  const safeRemove = async (path: string): Promise<void> => {
    try {
      if (await platform.fs.exists(path)) {
        await platform.fs.remove(path);
      }
    } catch {
      // 忽略清理失败
    }
  };

  const enqueueWrite = (task: () => Promise<void>): Promise<void> => {
    writeChain = writeChain.then(task, task).catch(() => undefined);
    return writeChain;
  };

  const rotateIfNeeded = (): boolean => {
    if (byteLength(currentText) <= maxFileBytes) return false;
    previousText = currentText;
    currentText = '';
    return true;
  };

  const persistNow = (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!dirty) return writeChain;
    dirty = false;
    const rotated = rotateIfNeeded();
    const snapshotCurrent = currentText;
    const snapshotPrevious = rotated ? previousText : null;

    return enqueueWrite(async () => {
      persisting = true;
      try {
        await platform.fs.mkdir(logDir);
        if (snapshotPrevious !== null) {
          await platform.fs.writeText(previousPath, snapshotPrevious);
        }
        await platform.fs.writeText(currentPath, snapshotCurrent);
      } catch {
        // 磁盘写入失败静默忽略，防止递归日志
      } finally {
        persisting = false;
      }
    });
  };

  const scheduleFlush = (immediate: boolean): void => {
    if (immediate || flushDelayMs <= 0) {
      void persistNow();
      return;
    }
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void persistNow();
    }, flushDelayMs);
  };

  const init = async (): Promise<void> => {
    if (initialized) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const [loadedPrev, loadedCurrent] = await Promise.all([
        safeReadText(previousPath),
        safeReadText(currentPath),
      ]);
      previousText = loadedPrev;
      if (loadedCurrent.length > 0) {
        const sep = loadedCurrent.endsWith('\n') ? '' : '\n';
        currentText =
          currentText.length > 0 ? `${loadedCurrent}${sep}${currentText}` : loadedCurrent;
        if (byteLength(currentText) > maxFileBytes) {
          previousText = loadedCurrent;
          // 保留本次会话新写入的部分在 currentText
          const sessionOnly = memoryEntries.map((entry) => `${formatLogEntry(entry)}\n`).join('');
          currentText = sessionOnly;
          dirty = true;
        }
      }
      initialized = true;
      notify();
      if (dirty) {
        await persistNow();
      }
    })();
    return initPromise;
  };

  const log = (level: LogLevel, scope: string, message: string, detail?: unknown): void => {
    const cleanScope = scope.trim() || 'app';
    const cleanMessage = truncate(String(message).replace(/\r?\n/g, ' '), MAX_MESSAGE_CHARS);
    const formattedDetail = formatLogDetail(detail);
    const entry: LogEntry =
      formattedDetail !== undefined
        ? {
            ts: now().toISOString(),
            level,
            scope: cleanScope,
            message: cleanMessage,
            detail: formattedDetail,
          }
        : {
            ts: now().toISOString(),
            level,
            scope: cleanScope,
            message: cleanMessage,
          };

    memoryEntries.push(entry);
    if (memoryEntries.length > maxMemoryEntries) {
      memoryEntries.splice(0, memoryEntries.length - maxMemoryEntries);
    }

    sessionCount += 1;
    if (level === 'error') errorCount += 1;
    else if (level === 'warn') warnCount += 1;

    if (persisting) {
      // 日志自身写盘过程中触发的 IPC 错误不再次触发落盘，避免 EACCES 时无限递归刷盘
      return;
    }

    currentText += `${formatLogEntry(entry)}\n`;
    dirty = true;
    notify();

    if (initialized) {
      scheduleFlush(level === 'error');
    }
  };

  const flush = async (): Promise<void> => {
    if (!initialized) {
      await init();
    }
    await persistNow();
  };

  const getRecent = (limit = 100): readonly LogEntry[] => {
    if (limit <= 0) return [];
    return memoryEntries.slice(-limit);
  };

  const getStats = (): LogStats => ({
    sessionCount,
    errorCount,
    warnCount,
    currentFileBytes: byteLength(currentText),
    hasPreviousFile: previousText.length > 0,
    logDir,
  });

  const formatExportReport = async (context: LogExportContext): Promise<string> => {
    await flush();
    const rustPanic = await safeReadText(rustPanicPath);
    const exportedAt = now();

    const headerLines: string[] = [
      `=== ${context.appName} 诊断日志 ===`,
      `导出时间 (UTC): ${exportedAt.toISOString()}`,
      `导出时间 (本地): ${exportedAt.toLocaleString('zh-CN', { hour12: false })}`,
      `程序版本: ${context.appVersion}`,
      `平台类型: ${context.platformKind}`,
    ];
    if (context.runMode) headerLines.push(`运行方式: ${context.runMode}`);
    if (context.userAgent) headerLines.push(`User-Agent: ${context.userAgent}`);

    if (context.database) {
      if (context.database.loaded) {
        headerLines.push(
          `当前数据库: ${context.database.name ?? '未命名'} (id=${context.database.databaseId ?? '—'}, schema=${context.database.schemaVersion ?? '—'}, pkg=${context.database.version ?? '—'})`,
        );
        headerLines.push(
          `书库统计: 文章 ${context.database.articles ?? 0} 篇 · 系列 ${context.database.series ?? 0} 个 · 标签 ${context.database.tags ?? 0} 个`,
        );
      } else {
        headerLines.push('当前数据库: 未加载');
      }
    }

    if (context.settings) {
      const parts: string[] = [];
      if (context.settings.theme) parts.push(`theme=${context.settings.theme}`);
      if (context.settings.uiStyle) parts.push(`uiStyle=${context.settings.uiStyle}`);
      if (context.settings.readingFont) parts.push(`font=${context.settings.readingFont}`);
      if (context.settings.fontSize !== undefined)
        parts.push(`fontSize=${context.settings.fontSize}`);
      if (context.settings.autoCheckDatabaseUpdate !== undefined) {
        parts.push(`autoCheckDb=${context.settings.autoCheckDatabaseUpdate}`);
      }
      if (parts.length > 0) headerLines.push(`关键设置: ${parts.join(', ')}`);
    }

    headerLines.push(
      `本会话日志统计: 共 ${sessionCount} 条（错误 ${errorCount} · 警告 ${warnCount}）`,
    );

    const sections: string[] = [headerLines.join('\n')];

    if (rustPanic.trim().length > 0) {
      sections.push(`=== Rust 崩溃记录 (${RUST_PANIC_LOG_FILE}) ===\n${rustPanic.trimEnd()}`);
    }

    if (previousText.trim().length > 0) {
      sections.push(`=== 历史轮转日志 (${PREVIOUS_LOG_FILE}) ===\n${previousText.trimEnd()}`);
    }

    const currentBody = currentText.trimEnd();
    sections.push(
      `=== 当前日志 (${CURRENT_LOG_FILE}) ===\n${currentBody.length > 0 ? currentBody : '（暂无日志记录）'}`,
    );

    return `${sections.join('\n\n')}\n`;
  };

  const clear = async (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    memoryEntries.length = 0;
    sessionCount = 0;
    errorCount = 0;
    warnCount = 0;
    currentText = '';
    previousText = '';
    dirty = false;
    notify();

    await enqueueWrite(async () => {
      await Promise.all([
        safeRemove(currentPath),
        safeRemove(previousPath),
        safeRemove(rustPanicPath),
      ]);
    });
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    init,
    log,
    debug: (scope, message, detail) => log('debug', scope, message, detail),
    info: (scope, message, detail) => log('info', scope, message, detail),
    warn: (scope, message, detail) => log('warn', scope, message, detail),
    error: (scope, message, detail) => log('error', scope, message, detail),
    flush,
    getRecent,
    getStats,
    formatExportReport,
    clear,
    subscribe,
  };
}
