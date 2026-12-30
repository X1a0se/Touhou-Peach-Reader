/**
 * 本地编辑脏状态追踪：持久化在 `user/{databaseId}.edits.json`，不进 `.tpr` 导出包。
 *
 * 用于防止维护者在本地编辑器修改文章/系列/元数据后，误触发整库导入或在线自动更新
 * 导致未导出的本地改动被静默覆盖。
 */
import type { Platform } from '@tpr/platform';
import { userPath } from './workspace.js';

export interface LocalEditState {
  readonly lastEditedAt: string | null;
  readonly lastExportedAt: string | null;
  readonly lastImportedAt: string | null;
  /** 最近一次整库导入包的 SHA-256 指纹（用于精确去重与原地替换感知） */
  readonly lastImportedSha256?: string | null;
}

export const EMPTY_LOCAL_EDIT_STATE: LocalEditState = {
  lastEditedAt: null,
  lastExportedAt: null,
  lastImportedAt: null,
};

export type AutoUpdateAction = 'none' | 'prompt' | 'auto-import' | 'prompt-dirty-guard';

export interface AutoUpdatePolicyInput {
  readonly hasUpdate: boolean;
  readonly autoImportEnabled: boolean;
  readonly hasUnexportedLocalEdits: boolean;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeIso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return parseTimestamp(trimmed) !== null ? trimmed : null;
}

function normalizeSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

/** 宽容解析本地持久化文件：缺失或损坏字段一律安全回退为 null。 */
export function normalizeLocalEditState(value: unknown): LocalEditState {
  if (typeof value !== 'object' || value === null) return EMPTY_LOCAL_EDIT_STATE;
  const raw = value as Partial<Record<keyof LocalEditState, unknown>>;
  const sha = normalizeSha256(raw.lastImportedSha256);
  return {
    lastEditedAt: normalizeIso(raw.lastEditedAt),
    lastExportedAt: normalizeIso(raw.lastExportedAt),
    lastImportedAt: normalizeIso(raw.lastImportedAt),
    ...(sha !== null ? { lastImportedSha256: sha } : {}),
  };
}

/**
 * 判断当前本地书库是否存在尚未导出的本地编辑改动：
 * - 从未通过编辑器/本地写入改动过：`false`
 * - 最近一次全库导出时间 >= 最近一次编辑时间：`false`
 * - 最近一次整库导入时间 >= 最近一次编辑时间：`false`
 * - 其余情况（编辑后未全库导出，或编辑晚于最近一次导入）：`true`
 */
export function hasUnexportedLocalEdits(state: LocalEditState): boolean {
  const editedMs = parseTimestamp(state.lastEditedAt);
  if (editedMs === null) return false;
  const exportedMs = parseTimestamp(state.lastExportedAt);
  if (exportedMs !== null && exportedMs >= editedMs) return false;
  const importedMs = parseTimestamp(state.lastImportedAt);
  if (importedMs !== null && importedMs >= editedMs) return false;
  return true;
}

/** 记录一次本地编辑写入，确保时间戳严格晚于既有导出/导入基线（避免同毫秒误判）。 */
export function recordLocalEdit(state: LocalEditState, at: string): LocalEditState {
  const atMs = parseTimestamp(at);
  if (atMs === null) return state;
  const baselineMs = Math.max(
    parseTimestamp(state.lastExportedAt) ?? Number.NEGATIVE_INFINITY,
    parseTimestamp(state.lastImportedAt) ?? Number.NEGATIVE_INFINITY,
  );
  const nextIso = atMs <= baselineMs ? new Date(baselineMs + 1).toISOString() : at;
  return {
    ...state,
    lastEditedAt: nextIso,
  };
}

/** 记录一次全库导出成功，清除未导出警告标记。 */
export function recordFullExport(state: LocalEditState, at: string): LocalEditState {
  const atMs = parseTimestamp(at);
  if (atMs === null) return state;
  const editedMs = parseTimestamp(state.lastEditedAt);
  const nextIso = editedMs !== null && atMs < editedMs ? new Date(editedMs).toISOString() : at;
  return {
    ...state,
    lastExportedAt: nextIso,
  };
}

/** 记录一次整库导入成功（覆盖本地书库后重置未导出警告标记，并可选记录 SHA-256 指纹）。 */
export function recordFullImport(
  state: LocalEditState,
  at: string,
  sha256?: string | null,
): LocalEditState {
  const atMs = parseTimestamp(at);
  if (atMs === null) return state;
  const editedMs = parseTimestamp(state.lastEditedAt);
  const nextIso = editedMs !== null && atMs < editedMs ? new Date(editedMs).toISOString() : at;
  const normalizedSha = normalizeSha256(sha256) ?? normalizeSha256(state.lastImportedSha256);
  return {
    ...state,
    lastImportedAt: nextIso,
    ...(normalizedSha !== null ? { lastImportedSha256: normalizedSha } : {}),
  };
}

/**
 * 决定启动自动检查发现新版本时的动作：
 * - 若本地存在未导出的编辑改动，即使开启了「启动自动导入更新」，也强制降级为弹窗拦截提醒。
 */
export function resolveAutoUpdateAction(input: AutoUpdatePolicyInput): AutoUpdateAction {
  if (!input.hasUpdate) return 'none';
  if (input.autoImportEnabled) {
    return input.hasUnexportedLocalEdits ? 'prompt-dirty-guard' : 'auto-import';
  }
  return 'prompt';
}

/** 将 ISO 时间戳格式化为便于阅读的本地时间（YYYY-MM-DD HH:mm:ss）。 */
export function formatLocalEditTime(iso: string | null): string {
  const ms = parseTimestamp(iso);
  if (ms === null) return '未知时间';
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function localEditStatePath(platform: Platform, databaseId: string): string {
  return userPath(platform, databaseId).replace(/\.json$/, '.edits.json');
}

export async function readLocalEditState(
  platform: Platform,
  databaseId: string,
): Promise<LocalEditState> {
  const file = localEditStatePath(platform, databaseId);
  if (!(await platform.fs.exists(file))) return EMPTY_LOCAL_EDIT_STATE;
  try {
    return normalizeLocalEditState(JSON.parse(await platform.fs.readText(file)));
  } catch {
    return EMPTY_LOCAL_EDIT_STATE;
  }
}

export async function writeLocalEditState(
  platform: Platform,
  databaseId: string,
  state: LocalEditState,
): Promise<void> {
  const file = localEditStatePath(platform, databaseId);
  await platform.fs.mkdir(platform.paths.dirname(file));
  const tmp = `${file}.tmp`;
  await platform.fs.writeText(tmp, `${JSON.stringify(state, null, 2)}\n`);
  await platform.fs.rename(tmp, file);
}
