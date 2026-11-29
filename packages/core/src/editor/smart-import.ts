/**
 * AI 智能导入：把来源适配器输出的有序 block 转换成可预览的短篇/系列。
 *
 * 纯函数，不碰网络、文件与数据库；预览结果由用户在编辑器里确认后再交给
 * 书库编辑层一次提交。
 */

export type ImportBlock = {
  id: string;
  markdown: string;
  imageIds: string[];
  heading?: string;
};

export type ImportSource = {
  title: string;
  url?: string;
  authorName?: string;
  coverId?: string;
  blocks: ImportBlock[];
  warnings: string[];
};

export type ImportOptions = {
  mode: 'short' | 'series';
  content: 'text' | 'ocr' | 'images';
  ocrPlacement: 'before' | 'after' | 'only';
};

export type ImportChapter = {
  key: string;
  title: string;
  markdown: string;
  blockIds: string[];
  imageIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
};

export type ImportPlan = {
  title: string;
  sourceUrl?: string;
  authorName?: string;
  coverId?: string;
  mode: ImportOptions['mode'];
  chapters: ImportChapter[];
  warnings: string[];
};

/** 系列默认分章目标：以完整 block 为单位，超出后另起一章。 */
export const IMPORT_CHAPTER_TARGET_CHARS = 3000;
/** 图片合集每章上限，21 张无文字图 → 20 + 1 两章。 */
export const IMPORT_IMAGE_GROUP_SIZE = 20;

const TITLE_LIMIT = 300;

/** 按 Unicode 字符截断，避免代理对把标题切坏。 */
export function truncateChars(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit).join('');
}

function charCount(text: string): number {
  return Array.from(text).length;
}

type RenderedBlock = {
  id: string;
  markdown: string;
  imageIds: string[];
  heading?: string;
};

type ChapterGroup = {
  blocks: RenderedBlock[];
  heading?: string;
};

/** 把 OCR 文本按位置拼进 block 正文，并把已识别的图从插图里摘掉。 */
function renderBlock(
  block: ImportBlock,
  options: ImportOptions,
  ocrByImageId: ReadonlyMap<string, string>,
  warnings: string[],
): RenderedBlock {
  const original = block.markdown.trim();
  const imageIds: string[] = [];
  const ocrParts: string[] = [];

  for (const imageId of block.imageIds) {
    const recognized = options.content === 'ocr' ? ocrByImageId.get(imageId)?.trim() : undefined;
    if (recognized) {
      ocrParts.push(recognized);
      continue;
    }
    imageIds.push(imageId);
    if (options.content === 'ocr') {
      warnings.push('图片 ' + imageId + ' 未识别出文字，已保留原图');
    }
  }

  const ocrText = ocrParts.join('\n\n');
  let markdown: string;
  if (options.content !== 'ocr' || ocrText.length === 0) {
    markdown = original;
  } else if (options.ocrPlacement === 'only') {
    markdown = ocrText;
  } else if (options.ocrPlacement === 'before') {
    markdown = original.length === 0 ? ocrText : ocrText + '\n\n' + original;
  } else {
    markdown = original.length === 0 ? ocrText : original + '\n\n' + ocrText;
  }

  const rendered: RenderedBlock = { id: block.id, markdown, imageIds };
  if (block.heading !== undefined) rendered.heading = block.heading;
  return rendered;
}

/** 系列按约 3000 字分组；显式标题成为章节边界，超长单块单独成章。 */
function splitByLengthAndHeading(blocks: readonly RenderedBlock[]): ChapterGroup[] {
  const groups: ChapterGroup[] = [];
  let current: RenderedBlock[] = [];
  let length = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    const heading = current.find((block) => block.heading !== undefined)?.heading;
    groups.push(heading === undefined ? { blocks: current } : { blocks: current, heading });
    current = [];
    length = 0;
  };

  for (const block of blocks) {
    if (block.heading !== undefined && current.length > 0) flush();
    current.push(block);
    length += charCount(block.markdown);
    if (length >= IMPORT_CHAPTER_TARGET_CHARS) flush();
  }
  flush();
  return groups;
}

/** 纯图片合集：按图片张数分组，正文随所在 block 落入该章。 */
function splitByImageCount(blocks: readonly RenderedBlock[]): ChapterGroup[] {
  const groups: ChapterGroup[] = [];
  let current: RenderedBlock[] = [];
  let images = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    groups.push({ blocks: current });
    current = [];
    images = 0;
  };

  for (const block of blocks) {
    current.push(block);
    images += block.imageIds.length;
    if (images >= IMPORT_IMAGE_GROUP_SIZE) flush();
  }
  flush();
  return groups;
}

function toChapter(group: ChapterGroup, index: number, title: string, mode: ImportOptions['mode']): ImportChapter {
  const markdown = group.blocks
    .map((block) => block.markdown)
    .filter((part) => part.length > 0)
    .join('\n\n');
  const fallback = mode === 'short' ? title : title + ' 第' + String(index + 1) + '章';
  return {
    key: 'chapter-' + String(index + 1),
    title: truncateChars(group.heading ?? fallback, TITLE_LIMIT),
    markdown,
    blockIds: group.blocks.map((block) => block.id),
    imageIds: group.blocks.flatMap((block) => block.imageIds),
    characterTagIds: [],
    plotTagIds: [],
  };
}

/**
 * 生成导入预览。
 *
 * - 短篇永远只有一章；系列按显式标题、约 3000 字或每 20 张图分章。
 * - `content: 'ocr'` 时按 `ocrPlacement` 把识别文字拼进正文，已识别的图不再当插图；
 *   没有识别结果的图保留并写入警告。
 * - 全部正文为空且没有图片时抛错，避免提交一篇空文章。
 */
export function buildImportPlan(
  source: ImportSource,
  options: ImportOptions,
  ocrByImageId: ReadonlyMap<string, string> = new Map(),
): ImportPlan {
  const warnings = [...source.warnings];
  const blocks = source.blocks.map((block) => renderBlock(block, options, ocrByImageId, warnings));

  const hasText = blocks.some((block) => block.markdown.length > 0);
  const hasImages = blocks.some((block) => block.imageIds.length > 0);
  const hasCover = source.coverId !== undefined;
  if (!hasText && !hasImages && !hasCover) {
    throw new Error('没有可导入的内容：正文和图片都是空的');
  }

  const rawTitle = source.title.trim();
  const title = truncateChars(rawTitle.length > 0 ? rawTitle : '未命名导入', TITLE_LIMIT);

  let groups: ChapterGroup[];
  if (options.mode === 'short') {
    groups = [{ blocks }];
  } else if (options.content === 'images') {
    groups = splitByImageCount(blocks);
  } else {
    groups = splitByLengthAndHeading(blocks);
  }
  if (groups.length === 0) groups = [{ blocks }];

  const plan: ImportPlan = {
    title,
    mode: options.mode,
    chapters: groups.map((group, index) => toChapter(group, index, title, options.mode)),
    warnings,
  };
  if (source.url !== undefined) plan.sourceUrl = source.url;
  if (source.authorName !== undefined) plan.authorName = source.authorName;
  if (source.coverId !== undefined) plan.coverId = source.coverId;
  return plan;
}
