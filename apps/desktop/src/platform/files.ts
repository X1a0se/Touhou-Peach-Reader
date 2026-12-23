import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { Platform } from '@tpr/platform';
import { isTauri } from './index.js';

/**
 * 文件选择/保存对话框与拖拽订阅（Goal 3）。
 * 这是除 `tauri.ts` 之外第二处允许 import @tauri-apps/* 的文件 —— 都在 apps/desktop 内，
 * core / ui / schema 仍然零 Tauri 依赖（scripts/check-no-tauri.mjs 会守住）。
 */

export const TPR_FILTER = [{ name: '东方桃图吧大书库数据库', extensions: ['tpr'] }];

export const WALLPAPER_FILTER = [
  { name: '图片（PNG / JPEG / WebP）', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
];

export const LOG_FILTER = [{ name: '诊断日志文件', extensions: ['log', 'txt'] }];

export const JSON_BACKUP_FILTER = [{ name: '个人数据备份文件（JSON）', extensions: ['json'] }];

/** 选一张壁纸；返回绝对路径，取消则 null（Goal 14）。 */
export async function pickWallpaperFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({ multiple: false, directory: false, filters: WALLPAPER_FILTER });
  return typeof selected === 'string' ? selected : null;
}

/** 选一个 .tpr；返回绝对路径，取消则 null。 */
export async function pickTprFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({ multiple: false, directory: false, filters: TPR_FILTER });
  return typeof selected === 'string' ? selected : null;
}

/** 只弹保存对话框，返回目标路径；取消则 null（实际写入由 zip_create_from_dir_to 完成）。 */
export async function pickTprSavePath(fileName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const target = await save({ defaultPath: fileName, filters: TPR_FILTER });
  return target === null ? null : target;
}

/** 浏览器预览的下载回退；返回下载文件名。 */
export async function downloadTprFile(fileName: string, bytes: Uint8Array): Promise<string> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  return fileName;
}

/** 弹保存对话框选择日志导出路径；取消或非 Tauri 环境返回 null。 */
export async function pickLogSavePath(fileName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const target = await save({ defaultPath: fileName, filters: LOG_FILTER });
  return target === null ? null : target;
}

/**
 * 导出纯文本诊断日志：
 * - Tauri 桌面端：弹原生保存对话框，再通过受限命令 `export_log_text` 原子写入；
 * - 浏览器预览：直接触发 UTF-8 文本下载。
 * 用户取消保存返回 null，成功返回保存路径或下载文件名。
 */
export async function saveLogFile(fileName: string, text: string): Promise<string | null> {
  if (isTauri()) {
    const targetPath = await pickLogSavePath(fileName);
    if (targetPath === null) return null;
    await invoke<void>('export_log_text', { targetPath, text });
    return targetPath;
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  return fileName;
}

/**
 * 订阅窗口拖拽：Tauri 会拦截原生 drop，HTML5 的 onDrop 不会触发。
 * 返回取消订阅函数。
 */
export function onTauriDrop(handler: (paths: string[]) => void): () => void {
  if (!isTauri()) return () => undefined;
  let disposed = false;
  const pending = getCurrentWebview().onDragDropEvent((event) => {
    if (disposed) return;
    if (event.payload.type === 'drop') {
      const paths = event.payload.paths.filter((p) => p.toLowerCase().endsWith('.tpr'));
      if (paths.length > 0) handler(paths);
    }
  });
  return () => {
    disposed = true;
    void pending.then((unlisten) => unlisten()).catch(() => undefined);
  };
}

/** 读取 File 的字节（浏览器拖拽回退路径）。 */
export async function readFileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** 读取用户通过文件选择器选中的 UTF-8 文本文件（兼容桌面端 WebView2 与浏览器预览）。 */
export async function readTextFile(file: File): Promise<string> {
  return file.text();
}

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<{
    name: string;
    createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
  }>;
}

/**
 * 导出个人数据备份 `.json` 文件：
 * - 优先调用原生保存对话框（File System Access API，WebView2 与现代浏览器均支持）；
 * - 若环境不支持则回退为 UTF-8 Blob 下载；
 * - 同时通过 `@tpr/platform` 在 `$APPDATA/backups/` 下留存一份最近备份副本。
 * 用户取消返回 `null`，成功返回保存的文件名。
 */
export async function saveJsonBackupFile(
  platform: Platform,
  fileName: string,
  jsonText: string,
): Promise<string | null> {
  const pickerWindow =
    typeof window !== 'undefined' ? (window as unknown as SaveFilePickerWindow) : null;

  let savedName: string | null = null;
  if (typeof pickerWindow?.showSaveFilePicker === 'function') {
    try {
      const handle = await pickerWindow.showSaveFilePicker({
        suggestedName: fileName,
        types: [
          {
            description: '东方桃图吧大书库个人数据备份 (.json)',
            accept: { 'application/json': ['.json'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonText);
      await writable.close();
      savedName = handle.name || fileName;
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') {
        return null;
      }
      // 部分受限环境抛安全异常时自动降级到 Blob 下载
      savedName = null;
    }
  }

  if (savedName === null) {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    savedName = fileName;
  }

  // 同步经由 @tpr/platform 写一份副本到应用数据目录的 backups/ 下，便于排查与恢复
  try {
    const backupsDir = platform.paths.join(platform.paths.dataDir, 'backups');
    await platform.fs.mkdir(backupsDir);
    await platform.fs.writeText(platform.paths.join(backupsDir, fileName), jsonText);
  } catch {
    // 副本写入失败不影响已导出的主文件
  }

  return savedName;
}

/**
 * 把外部 `.tpr` 复制进 app data（Goal 18）。
 *
 * 拖入 / 对话框选中的路径在 app data 之外，而 Rust 侧的解压、合并命令只接受 app data 内的
 * 路径；这里先让 Rust 复制一份到 `imports/staged-*.tpr`，用完由调用方删除。
 * 浏览器预览没有原生路径，原样返回（走 `importBytes` 分支）。
 */
export async function stageTprFile(sourcePath: string): Promise<string> {
  if (!isTauri()) return sourcePath;
  return invoke<string>('stage_import', { sourcePath });
}
