import type { LogExportContext, Logger } from '@tpr/core';
import { formatLogFileName } from '@tpr/core';
import { saveLogFile } from '../platform/files.js';

function summarizeConsoleArgs(args: readonly unknown[]): { message: string; detail?: unknown } {
  if (args.length === 0) return { message: '(empty console call)' };
  const [first, ...rest] = args;
  const message =
    first instanceof Error
      ? first.message || first.name
      : typeof first === 'string'
        ? first
        : safeStringify(first);

  if (first instanceof Error) {
    return rest.length > 0 ? { message, detail: [first, ...rest] } : { message, detail: first };
  }
  if (rest.length === 0) return { message };
  if (rest.length === 1) return { message, detail: rest[0] };
  return { message, detail: rest };
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface GlobalCaptureMeta {
  readonly appVersion: string;
  readonly platformKind: string;
}

/**
 * 注册全局异常捕获与 console.warn / console.error 镜像转发。
 * 返回清理函数（测试或卸载时可还原）。
 */
export function installGlobalLogCapture(logger: Logger, meta: GlobalCaptureMeta): () => void {
  logger.info('boot', `应用启动（version=${meta.appVersion}, platform=${meta.platformKind}）`);

  const originalWarn = console.warn;
  const originalError = console.error;
  let insideConsoleHook = false;

  console.warn = (...args: unknown[]) => {
    originalWarn.apply(console, args);
    if (insideConsoleHook) return;
    insideConsoleHook = true;
    try {
      const { message, detail } = summarizeConsoleArgs(args);
      logger.warn('console', message, detail);
    } finally {
      insideConsoleHook = false;
    }
  };

  console.error = (...args: unknown[]) => {
    originalError.apply(console, args);
    if (insideConsoleHook) return;
    insideConsoleHook = true;
    try {
      const { message, detail } = summarizeConsoleArgs(args);
      logger.error('console', message, detail);
    } finally {
      insideConsoleHook = false;
    }
  };

  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';

  const onError = (event: ErrorEvent): void => {
    const location =
      event.filename && event.lineno
        ? `${event.filename}:${event.lineno}:${event.colno}`
        : undefined;
    const message = event.message || '未捕获的运行时错误';
    const detail = event.error ?? (location ? { location } : undefined);
    logger.error('window', location ? `${message} (${location})` : message, detail);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason;
    const message =
      reason instanceof Error
        ? `未处理的 Promise 异常：${reason.message}`
        : `未处理的 Promise 异常：${safeStringify(reason)}`;
    logger.error('window', message, reason);
  };

  if (hasWindow) {
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
  }

  return () => {
    console.warn = originalWarn;
    console.error = originalError;
    if (hasWindow) {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    }
  };
}

/** 生成诊断报告并调用平台保存对话框 / 浏览器下载。取消返回 null。 */
export async function exportDiagnosticLog(
  logger: Logger,
  context: LogExportContext,
): Promise<string | null> {
  const report = await logger.formatExportReport(context);
  const fileName = formatLogFileName();
  return saveLogFile(fileName, report);
}
