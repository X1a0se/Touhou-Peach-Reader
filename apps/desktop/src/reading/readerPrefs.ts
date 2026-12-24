export type ColumnWidth = '34em' | '40em' | '46em';

export interface ReaderLayoutPrefs {
  columnWidth: ColumnWidth;
  textIndent: boolean;
}

export const DEFAULT_READER_LAYOUT_PREFS: ReaderLayoutPrefs = {
  columnWidth: '40em',
  textIndent: true,
};

/** 滚动进度达到 92% 即视为本章已读（与 reader.html 一致）。 */
export const CHAPTER_READ_THRESHOLD = 0.92;

const STORAGE_KEY = 'tpr_reader_layout_prefs_v1';

const VALID_WIDTHS: ReadonlySet<string> = new Set<ColumnWidth>(['34em', '40em', '46em']);

export function isColumnWidth(value: unknown): value is ColumnWidth {
  return typeof value === 'string' && VALID_WIDTHS.has(value);
}

export function loadReaderLayoutPrefs(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): ReaderLayoutPrefs {
  if (!storage) return DEFAULT_READER_LAYOUT_PREFS;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_READER_LAYOUT_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_READER_LAYOUT_PREFS;
    const obj = parsed as { columnWidth?: unknown; textIndent?: unknown };
    return {
      columnWidth: isColumnWidth(obj.columnWidth)
        ? obj.columnWidth
        : DEFAULT_READER_LAYOUT_PREFS.columnWidth,
      textIndent:
        typeof obj.textIndent === 'boolean'
          ? obj.textIndent
          : DEFAULT_READER_LAYOUT_PREFS.textIndent,
    };
  } catch {
    return DEFAULT_READER_LAYOUT_PREFS;
  }
}

export function saveReaderLayoutPrefs(
  prefs: ReaderLayoutPrefs,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 隐私模式或存储受限时静默降级，不中断阅读体验
  }
}

/**
 * 一次性读取并清除旧版 localStorage 中的栏宽/缩进偏好，供迁移收口到 settings.reading。
 * 若不存在旧键或解析失败，返回 null（不破坏当前设置）。
 */
export function consumeLegacyReaderLayoutPrefs(
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined = typeof window !==
  'undefined'
    ? window.localStorage
    : null,
): ReaderLayoutPrefs | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    storage.removeItem(STORAGE_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as { columnWidth?: unknown; textIndent?: unknown };
    return {
      columnWidth: isColumnWidth(obj.columnWidth)
        ? obj.columnWidth
        : DEFAULT_READER_LAYOUT_PREFS.columnWidth,
      textIndent:
        typeof obj.textIndent === 'boolean'
          ? obj.textIndent
          : DEFAULT_READER_LAYOUT_PREFS.textIndent,
    };
  } catch {
    return null;
  }
}

/** 中文阅读速度估算：约 600 字/分钟，至少 1 分钟。 */
export function estimateReadingMinutes(wordCount: number): number {
  if (!Number.isFinite(wordCount) || wordCount <= 0) return 1;
  return Math.max(1, Math.round(wordCount / 600));
}

/** 根据版心宽度估算每行汉字数（与 reader.html 保持一致）。 */
export function charsPerLineForWidth(columnWidth: ColumnWidth): number {
  return Number.parseInt(columnWidth, 10) - 2;
}

/** 末章或短篇的「下一话」禁用态文案。 */
export function nextChapterDisabledLabel(seriesStatus: 'ongoing' | 'completed' | null): string {
  if (seriesStatus === 'completed') return '已是最终话 · 全文完';
  if (seriesStatus === 'ongoing') return '已是最新一话 · 敬请期待';
  return '短篇 · 全文完';
}

const BACK_SOURCE_LABELS: Readonly<Record<string, string>> = {
  index: '返回首页',
  home: '返回首页',
  library: '返回文章库',
  articles: '返回文章库',
  favorites: '返回收藏夹',
  featured: '返回精选推荐',
  search: '返回搜索结果',
  reading: '返回阅读足迹',
};

/** 按来源参数或历史栈解析阅读器返回按钮文案（DESIGN.md §4.11）。 */
export function resolveReaderBackLabel(hasHistory: boolean, search = ''): string {
  const params = new URLSearchParams(search);
  const fromLabel = params.get('fromLabel')?.trim();
  if (fromLabel) return fromLabel.startsWith('返回') ? fromLabel : `返回${fromLabel}`;

  const fromKey = params.get('from')?.trim().toLowerCase();
  if (fromKey && BACK_SOURCE_LABELS[fromKey]) return BACK_SOURCE_LABELS[fromKey];

  return hasHistory ? '返回上一页' : '返回文章库';
}
