/**
 * 本机轻量书签与段落批注（用户态数据）。
 *
 * 与收藏、阅读进度一致：按 databaseId 隔离落在 `user/{databaseId}.annotations.json`，
 * 不进数据库包、不参与导出与合并。
 */
import type { Platform } from '@tpr/platform';
import { userPath } from './db/workspace.js';

export type AnnotationKind = 'bookmark' | 'note';

export interface AnnotationSelectionRange {
  /** 选区在对应块纯文本内的起始字符偏移（0 基，含） */
  start: number;
  /** 选区在对应块纯文本内的结束字符偏移（0 基，不含） */
  end: number;
}

export interface ArticleAnnotation {
  id: string;
  articleId: string;
  /** 段落/块索引（0 基）；null 表示锚定在整篇阅读进度百分比 */
  blockIndex: number | null;
  /** 划词选区在块文本内的字符范围；整段书签/批注为 null */
  selection?: AnnotationSelectionRange | null;
  /** 添加时的阅读进度（0..1） */
  progress: number;
  /** 段落或划词摘录（便于在侧边抽屉快速辨认位置） */
  excerpt: string;
  /** 批注正文；为空串时为纯书签 */
  note: string;
  kind: AnnotationKind;
  createdAt: string;
  updatedAt: string;
}

export interface AnnotationsState {
  version: 1;
  items: Record<string, ArticleAnnotation[]>;
}

export interface AddAnnotationInput {
  articleId: string;
  blockIndex?: number | null;
  selection?: AnnotationSelectionRange | null;
  progress?: number;
  excerpt?: string;
  note?: string;
}

export interface UpdateAnnotationPatch {
  note?: string;
  excerpt?: string;
}

export interface AnnotationsService {
  readonly revision: number;
  state(): AnnotationsState;
  load(): Promise<AnnotationsState>;
  list(articleId: string): ArticleAnnotation[];
  add(input: AddAnnotationInput): Promise<ArticleAnnotation>;
  update(
    articleId: string,
    id: string,
    patch: UpdateAnnotationPatch,
  ): Promise<ArticleAnnotation | null>;
  remove(articleId: string, id: string): Promise<boolean>;
  clearArticle(articleId: string): Promise<number>;
}

export const MAX_ANNOTATIONS_PER_ARTICLE = 200;
const MAX_EXCERPT_CHARS = 180;
const MAX_NOTE_CHARS = 2000;

const defaultMakeId = (): string =>
  `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
const defaultNow = (): string => new Date().toISOString();

const clampProgress = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
};

const normalizeBlockIndex = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
};

export function normalizeSelectionRange(value: unknown): AnnotationSelectionRange | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.start !== 'number' ||
    !Number.isFinite(raw.start) ||
    typeof raw.end !== 'number' ||
    !Number.isFinite(raw.end)
  ) {
    return null;
  }
  const start = Math.max(0, Math.floor(raw.start));
  const end = Math.max(0, Math.floor(raw.end));
  if (end <= start) return null;
  return { start, end };
}

const normalizeExcerpt = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT_CHARS);
};

const normalizeNote = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim().slice(0, MAX_NOTE_CHARS);
};

export function emptyAnnotationsState(): AnnotationsState {
  return { version: 1, items: {} };
}

/** 按正文位置排序：优先按段落索引升序，同段按选区起点升序，无段索引时按进度与创建时间升序。 */
export function sortAnnotations(items: readonly ArticleAnnotation[]): ArticleAnnotation[] {
  return items.slice().sort((a, b) => {
    if (a.blockIndex !== null && b.blockIndex !== null && a.blockIndex !== b.blockIndex) {
      return a.blockIndex - b.blockIndex;
    }
    if (a.blockIndex !== null && b.blockIndex !== null && a.blockIndex === b.blockIndex) {
      const aStart = a.selection?.start ?? -1;
      const bStart = b.selection?.start ?? -1;
      if (aStart !== bStart) return aStart - bStart;
    }
    if (a.progress !== b.progress) return a.progress - b.progress;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function normalizeEntry(value: unknown, articleId: string): ArticleAnnotation | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id === '') return null;
  const note = normalizeNote(raw.note);
  const kind: AnnotationKind = note.length > 0 ? 'note' : 'bookmark';
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt !== '' ? raw.updatedAt : createdAt;
  const blockIndex = normalizeBlockIndex(raw.blockIndex);
  const selection = blockIndex !== null ? normalizeSelectionRange(raw.selection) : null;
  return {
    id,
    articleId,
    blockIndex,
    selection,
    progress: clampProgress(raw.progress),
    excerpt: normalizeExcerpt(raw.excerpt),
    note,
    kind,
    createdAt,
    updatedAt,
  };
}

/** 宽容解析：坏条目丢弃，按文章去重并截断上限。 */
export function normalizeAnnotationsState(value: unknown): AnnotationsState {
  const raw =
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const items: Record<string, ArticleAnnotation[]> = {};
  if (raw.items !== null && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
    for (const [articleId, list] of Object.entries(raw.items as Record<string, unknown>)) {
      if (articleId.trim() === '' || !Array.isArray(list)) continue;
      const seen = new Set<string>();
      const normalized: ArticleAnnotation[] = [];
      for (const entry of list) {
        const parsed = normalizeEntry(entry, articleId);
        if (!parsed || seen.has(parsed.id)) continue;
        seen.add(parsed.id);
        normalized.push(parsed);
        if (normalized.length >= MAX_ANNOTATIONS_PER_ARTICLE) break;
      }
      if (normalized.length > 0) {
        items[articleId] = sortAnnotations(normalized);
      }
    }
  }
  return { version: 1, items };
}

/** 纯函数：向指定文章添加书签或批注，返回新状态与新建条目。 */
export function addAnnotation(
  state: AnnotationsState,
  input: AddAnnotationInput,
  now: () => string = defaultNow,
  makeId: () => string = defaultMakeId,
): { state: AnnotationsState; item: ArticleAnnotation } {
  const articleId = input.articleId.trim();
  const stamp = now();
  const note = normalizeNote(input.note);
  const blockIndex = normalizeBlockIndex(input.blockIndex);
  const selection = blockIndex !== null ? normalizeSelectionRange(input.selection) : null;
  const item: ArticleAnnotation = {
    id: makeId(),
    articleId,
    blockIndex,
    selection,
    progress: clampProgress(input.progress),
    excerpt: normalizeExcerpt(input.excerpt),
    note,
    kind: note.length > 0 ? 'note' : 'bookmark',
    createdAt: stamp,
    updatedAt: stamp,
  };
  const existing = state.items[articleId] ?? [];
  const nextList = sortAnnotations([...existing, item]).slice(0, MAX_ANNOTATIONS_PER_ARTICLE);
  return {
    state: {
      version: 1,
      items: {
        ...state.items,
        [articleId]: nextList,
      },
    },
    item,
  };
}

/** 纯函数：更新指定书签/批注的笔记或摘录（笔记清空后自动转为纯书签）。 */
export function updateAnnotation(
  state: AnnotationsState,
  articleId: string,
  id: string,
  patch: UpdateAnnotationPatch,
  now: () => string = defaultNow,
): { state: AnnotationsState; item: ArticleAnnotation | null } {
  const existing = state.items[articleId];
  if (!existing || existing.length === 0) return { state, item: null };
  let updated: ArticleAnnotation | null = null;
  const nextList = existing.map((entry) => {
    if (entry.id !== id) return entry;
    const note = patch.note !== undefined ? normalizeNote(patch.note) : entry.note;
    const excerpt = patch.excerpt !== undefined ? normalizeExcerpt(patch.excerpt) : entry.excerpt;
    updated = {
      ...entry,
      note,
      excerpt,
      kind: note.length > 0 ? 'note' : 'bookmark',
      updatedAt: now(),
    };
    return updated;
  });
  if (updated === null) return { state, item: null };
  return {
    state: {
      version: 1,
      items: {
        ...state.items,
        [articleId]: sortAnnotations(nextList),
      },
    },
    item: updated,
  };
}

/** 纯函数：删除指定文章的一条书签/批注。 */
export function removeAnnotation(
  state: AnnotationsState,
  articleId: string,
  id: string,
): { state: AnnotationsState; removed: boolean } {
  const existing = state.items[articleId];
  if (!existing || existing.length === 0) return { state, removed: false };
  const nextList = existing.filter((entry) => entry.id !== id);
  if (nextList.length === existing.length) return { state, removed: false };
  const nextItems = { ...state.items };
  if (nextList.length === 0) {
    delete nextItems[articleId];
  } else {
    nextItems[articleId] = nextList;
  }
  return {
    state: { version: 1, items: nextItems },
    removed: true,
  };
}

function annotationsFilePath(platform: Platform, databaseId: string): string {
  const file = userPath(platform, databaseId);
  return platform.paths.join(platform.paths.dirname(file), `${databaseId}.annotations.json`);
}

export function createAnnotations(
  platform: Platform,
  databaseId: () => string | null,
): AnnotationsService {
  let state = emptyAnnotationsState();
  let loadedFor: string | null = null;
  let revision = 0;
  let persistQueue: Promise<void> = Promise.resolve();

  async function writeNow(targetDbId: string, snapshot: AnnotationsState): Promise<void> {
    const file = annotationsFilePath(platform, targetDbId);
    await platform.fs.mkdir(platform.paths.dirname(file));
    const tmp = `${file}.tmp`;
    await platform.fs.writeText(tmp, `${JSON.stringify(snapshot, null, 2)}\n`);
    await platform.fs.rename(tmp, file);
    revision += 1;
  }

  function persist(targetDbId: string | null): Promise<void> {
    if (targetDbId === null) {
      revision += 1;
      return Promise.resolve();
    }
    const snapshot = state;
    const task = persistQueue.then(() => writeNow(targetDbId, snapshot));
    persistQueue = task.catch(() => undefined);
    return task;
  }

  async function ensureLoaded(): Promise<void> {
    const id = databaseId();
    if (!id) {
      state = emptyAnnotationsState();
      loadedFor = null;
      return;
    }
    if (loadedFor === id) return;
    loadedFor = id;
    const file = annotationsFilePath(platform, id);
    if (!(await platform.fs.exists(file))) {
      state = emptyAnnotationsState();
      return;
    }
    try {
      state = normalizeAnnotationsState(JSON.parse(await platform.fs.readText(file)));
    } catch {
      state = emptyAnnotationsState();
    }
  }

  return {
    get revision() {
      return revision;
    },

    state: () => state,

    async load() {
      await ensureLoaded();
      revision += 1;
      return state;
    },

    list(articleId) {
      return state.items[articleId] ?? [];
    },

    async add(input) {
      await ensureLoaded();
      const result = addAnnotation(state, input);
      state = result.state;
      await persist(loadedFor);
      return result.item;
    },

    async update(articleId, id, patch) {
      await ensureLoaded();
      const result = updateAnnotation(state, articleId, id, patch);
      if (result.item === null) return null;
      state = result.state;
      await persist(loadedFor);
      return result.item;
    },

    async remove(articleId, id) {
      await ensureLoaded();
      const result = removeAnnotation(state, articleId, id);
      if (!result.removed) return false;
      state = result.state;
      await persist(loadedFor);
      return true;
    },

    async clearArticle(articleId) {
      await ensureLoaded();
      const count = state.items[articleId]?.length ?? 0;
      if (count === 0) return 0;
      const nextItems = { ...state.items };
      delete nextItems[articleId];
      state = { version: 1, items: nextItems };
      await persist(loadedFor);
      return count;
    },
  };
}
