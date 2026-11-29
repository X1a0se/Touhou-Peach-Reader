/**
 * 智能导入的会话状态机（纯函数）。
 *
 * 页面只负责发事件，状态怎么变都在这里决定：过期回调按 taskId 丢弃，
 * 提交期间不接受第二次确认，换库就直接清空预览。
 */
import type { ImportOptions, ImportPlan } from '@tpr/core';
import type { ImportAsset, ResolvedImport } from './import-file.js';

export type ImportPhase = 'idle' | 'resolving' | 'preview' | 'committing' | 'done';

export interface ImportReceiptView {
  articleIds: string[];
  seriesId?: string;
  imageCount: number;
}

export interface ImportSession {
  phase: ImportPhase;
  /** 当前任务代号：解析与提交各用一次，过期事件按它丢弃。 */
  taskId: number;
  databaseId: string | null;
  options: ImportOptions;
  source: ResolvedImport['source'] | null;
  plan: ImportPlan | null;
  assets: ImportAsset[];
  /** 已识别的 OCR 文本，按图片 id 索引。 */
  ocr: Readonly<Record<string, string>>;
  warnings: string[];
  error: string | null;
  importId: string | null;
  receipt: ImportReceiptView | null;
}

export type ImportEvent =
  | { type: 'start'; taskId: number; options: ImportOptions }
  | {
      type: 'resolved';
      taskId: number;
      source: ResolvedImport['source'];
      plan: ImportPlan;
      assets: readonly ImportAsset[];
      warnings?: readonly string[];
    }
  | { type: 'failed'; taskId: number; message: string }
  | { type: 'api-failed'; message: string }
  | { type: 'cancel' }
  | { type: 'plan'; plan: ImportPlan }
  | { type: 'ocr'; imageId: string; text: string }
  | { type: 'confirm'; taskId: number; importId: string }
  | { type: 'committed'; taskId: number; receipt: ImportReceiptView }
  | { type: 'library'; databaseId: string | null }
  | { type: 'reset' };

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  mode: 'short',
  content: 'text',
  ocrPlacement: 'after',
};

export function createImportSession(databaseId: string | null): ImportSession {
  return {
    phase: 'idle',
    taskId: 0,
    databaseId,
    options: DEFAULT_IMPORT_OPTIONS,
    source: null,
    plan: null,
    assets: [],
    ocr: {},
    warnings: [],
    error: null,
    importId: null,
    receipt: null,
  };
}

const reset = (session: ImportSession): ImportSession => ({
  ...createImportSession(session.databaseId),
  options: session.options,
  taskId: session.taskId,
});

export function reduceImportSession(session: ImportSession, event: ImportEvent): ImportSession {
  switch (event.type) {
    case 'start':
      return {
        ...reset(session),
        phase: 'resolving',
        taskId: event.taskId,
        options: event.options,
      };

    case 'resolved': {
      if (event.taskId !== session.taskId) return session;
      return {
        ...session,
        phase: 'preview',
        source: event.source,
        plan: event.plan,
        assets: [...event.assets],
        warnings: [...(event.warnings ?? [])],
        error: null,
        receipt: null,
        importId: null,
      };
    }

    case 'failed': {
      if (event.taskId !== session.taskId) return session;
      return {
        ...session,
        phase: session.plan ? 'preview' : 'idle',
        error: event.message,
      };
    }

    case 'api-failed':
      // AI 只是建议：失败不动预览，用户可以继续手工填。
      return { ...session, error: event.message };

    case 'cancel':
      return {
        ...session,
        phase: session.plan ? 'preview' : 'idle',
        taskId: session.taskId + 1,
        error: null,
      };

    case 'plan':
      return { ...session, plan: event.plan };

    case 'ocr':
      return { ...session, ocr: { ...session.ocr, [event.imageId]: event.text } };

    case 'confirm':
      // 已经在提交：第二次确认既不换任务，也不换幂等键。
      if (session.phase !== 'preview' || !session.plan) return session;
      return {
        ...session,
        phase: 'committing',
        taskId: event.taskId,
        importId: event.importId,
        error: null,
      };

    case 'committed': {
      if (event.taskId !== session.taskId) return session;
      return { ...session, phase: 'done', receipt: event.receipt, error: null };
    }

    case 'library': {
      if (event.databaseId === session.databaseId) return session;
      return {
        ...reset(session),
        databaseId: event.databaseId,
        options: session.options,
        taskId: session.taskId + 1,
      };
    }

    case 'reset':
      return { ...reset(session), taskId: session.taskId + 1 };

    default:
      return session;
  }
}
