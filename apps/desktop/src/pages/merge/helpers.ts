import {
  type CollectionKey,
  type Conflict,
  countWords,
  type DBSnapshot,
  type DuplicateReason,
  formatWordCount,
  type LineDiffResult,
} from '@tpr/core';
import type { ArticleMeta, Author, Series, Tag } from '@tpr/schema';

export const COLLECTIONS: ReadonlyArray<{ key: CollectionKey; label: string }> = [
  { key: 'articles', label: '文章' },
  { key: 'series', label: '系列' },
  { key: 'authors', label: '作者与译者' },
  { key: 'tags', label: '标签' },
  { key: 'images', label: '图片' },
  { key: 'featured', label: '精选推荐' },
  { key: 'credits', label: '鸣谢' },
];

export const collectionLabel = (key: CollectionKey): string =>
  COLLECTIONS.find((item) => item.key === key)?.label ?? key;

const FIELD_LABEL_MAP: Record<string, string> = {
  title: '标题',
  summary: '简介',
  content: '正文',
  contentHash: '正文',
  contentFile: '正文',
  authorIds: '作者',
  translatorIds: '译者',
  characterTagIds: '角色标签',
  plotTagIds: '剧情标签',
  coverImageId: '封面图',
  illustrationImageIds: '插图',
  seriesId: '所属系列',
  articleIds: '章节目录',
  status: '连载状态',
  type: '作品形态',
  sourceUrl: '原出处',
  canonicalName: '名称',
  name: '名称',
  category: '标签分类',
  aliases: '别名',
  notes: '备注',
  note: '说明',
  caption: '配文',
  kind: '图片分类',
  file: '图片内容',
  binary: '图片内容',
  byteSize: '图片内容',
  mime: '图片格式',
  order: '排列顺序',
  recommendation: '推荐语',
  reason: '推荐语',
  updatedAt: '修改时间',
};

/** 将内部英文字段名列表翻译并去重为人类可读的中文差异项。 */
export function humanFieldLabels(fields: readonly string[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const field of fields) {
    const label = FIELD_LABEL_MAP[field] ?? field;
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels.length > 0 ? labels : ['内容有差异'];
}

/** 面向普通读者的冲突原因说明。 */
export function conflictReason(kind: Conflict['kind']): string {
  switch (kind) {
    case 'missing-timestamp-different-content':
      return '其中一方缺少修改时间记录，无法自动判断哪个版本更新，请直接对比两侧内容后选择。';
    case 'binary-different':
      return '两边的图片画面不同，无法自动合并，请对照下方预览图选择要保留的一张。';
    case 'note-different':
      return '两侧的鸣谢说明文字不一致，请选择要保留的版本。';
    case 'order-different':
      return '两侧的排列顺序不同，请选择要采用的顺序。';
    default:
      return '两侧修改时间相同但内容存在差异，无法自动决定，请对比后选择要保留的版本。';
  }
}

export function duplicateReasonLabel(reason: DuplicateReason): string {
  switch (reason) {
    case 'title':
      return '标题相同';
    case 'sourceUrl':
      return '出处链接相同';
    case 'contentHash':
      return '正文内容一致';
    case 'author':
      return '作者相同';
    default:
      return '名称相同';
  }
}

export function duplicateCollectionLabel(
  collection: 'authors' | 'tags' | 'articles' | 'series',
): string {
  switch (collection) {
    case 'articles':
      return '文章';
    case 'series':
      return '系列';
    case 'authors':
      return '作者';
    default:
      return '标签';
  }
}

export function timeLabel(value: string | undefined): string {
  if (!value) return '未记录时间';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未记录时间';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatFileSize(bytes: number | undefined): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ConflictSideSummary {
  readonly title: string;
  readonly updatedAt: string;
  readonly wordCountLabel?: string;
  readonly creators?: string;
  readonly seriesName?: string;
  readonly statusLabel?: string;
  readonly tags?: readonly string[];
  readonly extraTagCount?: number;
  readonly summary?: string;
  readonly metaNote?: string;
  readonly fileSizeLabel?: string;
}

function resolveNames<T>(
  ids: readonly string[] | undefined,
  map: ReadonlyMap<string, T> | undefined,
  pick: (item: T) => string,
): string[] {
  if (!ids || !map) return [];
  const out: string[] = [];
  for (const id of ids) {
    const found = map.get(id);
    if (found) out.push(pick(found));
  }
  return out;
}

function formatPeopleLine(
  authorIds: readonly string[] | undefined,
  translatorIds: readonly string[] | undefined,
  snapshot: DBSnapshot | null | undefined,
): string | undefined {
  const authors = resolveNames(authorIds, snapshot?.maps.authors, (a) => a.canonicalName);
  const translators = resolveNames(translatorIds, snapshot?.maps.authors, (a) => a.canonicalName);
  const parts: string[] = [];
  if (authors.length > 0) parts.push(`作者：${authors.join(' / ')}`);
  if (translators.length > 0) parts.push(`译者：${translators.join(' / ')}`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function formatTagPreview(
  charIds: readonly string[] | undefined,
  plotIds: readonly string[] | undefined,
  snapshot: DBSnapshot | null | undefined,
  maxVisible = 6,
): { tags: string[]; extra: number } {
  const all = [
    ...resolveNames(charIds, snapshot?.maps.tags, (t) => t.name),
    ...resolveNames(plotIds, snapshot?.maps.tags, (t) => t.name),
  ];
  if (all.length <= maxVisible) return { tags: all, extra: 0 };
  return { tags: all.slice(0, maxVisible), extra: all.length - maxVisible };
}

/** 从冲突单侧实体提取面向人类的简洁对比摘要（无 ID / 哈希）。 */
export function buildConflictSideSummary(params: {
  collection: CollectionKey;
  fallbackLabel: string;
  updatedAt: string | undefined;
  entity: unknown;
  snapshot: DBSnapshot | null | undefined;
  markdown?: string | undefined;
  fileSizeBytes?: number | undefined;
}): ConflictSideSummary {
  const { collection, fallbackLabel, updatedAt, entity, snapshot, markdown, fileSizeBytes } =
    params;
  const base: ConflictSideSummary = {
    title: fallbackLabel,
    updatedAt: timeLabel(updatedAt),
  };

  if (!entity || typeof entity !== 'object') return base;

  if (collection === 'articles') {
    const article = entity as Partial<ArticleMeta>;
    const creators = formatPeopleLine(article.authorIds, article.translatorIds, snapshot);
    const { tags, extra } = formatTagPreview(article.characterTagIds, article.plotTagIds, snapshot);
    const seriesName = article.seriesId
      ? snapshot?.maps.series.get(article.seriesId)?.title
      : undefined;
    const wordCountLabel =
      markdown !== undefined ? `${formatWordCount(countWords(markdown))} 字` : undefined;
    return {
      title: article.title?.trim() || fallbackLabel,
      updatedAt: timeLabel(updatedAt ?? article.updatedAt),
      ...(wordCountLabel ? { wordCountLabel } : {}),
      ...(creators ? { creators } : {}),
      ...(seriesName ? { seriesName: `所属系列：《${seriesName}》` } : {}),
      ...(tags.length > 0 ? { tags, extraTagCount: extra } : {}),
      ...(article.summary?.trim() ? { summary: article.summary.trim() } : {}),
    };
  }

  if (collection === 'series') {
    const series = entity as Partial<Series>;
    const creators = formatPeopleLine(series.authorIds, series.translatorIds, snapshot);
    const { tags, extra } = formatTagPreview(series.characterTagIds, series.plotTagIds, snapshot);
    const chapterCount = series.articleIds?.length;
    const statusText = series.status === 'completed' ? '已完结' : '连载中';
    const statusLabel =
      chapterCount !== undefined ? `${statusText} · 共 ${chapterCount} 话` : statusText;
    return {
      title: series.title?.trim() || fallbackLabel,
      updatedAt: timeLabel(updatedAt ?? series.updatedAt),
      statusLabel,
      ...(creators ? { creators } : {}),
      ...(tags.length > 0 ? { tags, extraTagCount: extra } : {}),
      ...(series.summary?.trim() ? { summary: series.summary.trim() } : {}),
    };
  }

  if (collection === 'authors') {
    const author = entity as Partial<Author>;
    const aliases =
      author.aliases && author.aliases.length > 0
        ? `别名：${author.aliases.join('、')}`
        : undefined;
    return {
      title: author.canonicalName?.trim() || fallbackLabel,
      updatedAt: timeLabel(updatedAt ?? author.updatedAt),
      ...(aliases ? { metaNote: aliases } : {}),
      ...(author.notes?.trim() ? { summary: author.notes.trim() } : {}),
    };
  }

  if (collection === 'tags') {
    const tag = entity as Partial<Tag>;
    const catLabel =
      tag.category === 'character' ? '角色标签' : tag.category === 'plot' ? '剧情标签' : '通用标签';
    const aliases =
      tag.aliases && tag.aliases.length > 0 ? `别名：${tag.aliases.join('、')}` : undefined;
    return {
      title: tag.name?.trim() || fallbackLabel,
      updatedAt: timeLabel(updatedAt ?? tag.updatedAt),
      statusLabel: catLabel,
      ...(aliases ? { metaNote: aliases } : {}),
    };
  }

  if (collection === 'images') {
    const img = entity as Partial<DBSnapshot['images'][number]>;
    const kindLabel = img.kind === 'cover' ? '封面图' : '插图';
    const sizeText = formatFileSize(fileSizeBytes);
    return {
      title: img.caption?.trim() || `${kindLabel}`,
      updatedAt: timeLabel(updatedAt ?? img.updatedAt),
      statusLabel: kindLabel,
      ...(sizeText ? { fileSizeLabel: sizeText } : {}),
    };
  }

  const record = entity as Record<string, unknown>;
  const noteText =
    typeof record.note === 'string' && record.note.trim()
      ? record.note.trim()
      : typeof record.recommendation === 'string' && record.recommendation.trim()
        ? record.recommendation.trim()
        : undefined;
  return {
    ...base,
    ...(noteText ? { summary: noteText } : {}),
  };
}

export interface ReadableDiffBlock {
  readonly kind: 'context' | 'local-only' | 'incoming-only';
  readonly text: string;
}

/** 将行级 Diff 合并为面向普通读者的段落块（去掉行号和 +/- 程序员符号）。 */
export function groupDiffIntoReadableBlocks(diff: LineDiffResult): ReadableDiffBlock[][] {
  return diff.hunks.map((hunk) => {
    const blocks: ReadableDiffBlock[] = [];
    for (const line of hunk.lines) {
      const kind: ReadableDiffBlock['kind'] =
        line.kind === 'removed'
          ? 'local-only'
          : line.kind === 'added'
            ? 'incoming-only'
            : 'context';
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === kind) {
        blocks[blocks.length - 1] = { kind, text: `${prev.text}\n${line.text}` };
      } else {
        blocks.push({ kind, text: line.text });
      }
    }
    return blocks;
  });
}

/** 计算某个文本字段两侧的字数变化描述（如“字数 +320 字” / “字数 -45 字”）。 */
export function wordDeltaLabel(
  baseText: string | undefined,
  incomingText: string | undefined,
): string | null {
  if (baseText === undefined && incomingText === undefined) return null;
  const baseCount = countWords(baseText ?? '');
  const incomingCount = countWords(incomingText ?? '');
  const delta = incomingCount - baseCount;
  if (delta > 0) return `导入包多 ${delta} 字`;
  if (delta < 0) return `导入包少 ${Math.abs(delta)} 字`;
  return `字数相同（${formatWordCount(incomingCount)} 字）`;
}
