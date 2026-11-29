/**
 * 「AI 智能导入」的本地文件来源适配器。
 *
 * 把用户选中的 TXT/Markdown/DOCX/PDF/图片变成有序正文块与图片素材：
 * 解析全部在本地完成，不发起任何网络请求。取消（AbortSignal）在每段异步之间检查。
 */

import {
  MAX_DOCUMENT_BYTES,
  decodeText,
  docxToContent,
  encodingLabel,
  imageContentType,
  imageExtensionOf,
  textToMarkdown,
  type ImageExt,
  type ImportBlock,
  type ImportOptions,
  type ImportSource,
} from '@tpr/core';
import { extractPdfText, openPdf, renderPdfPages } from './pdf.js';

export interface ImportAsset {
  id: string;
  file: File;
}

export interface ResolvedImport {
  source: ImportSource;
  assets: ImportAsset[];
  /** 只拿到部分内容（缺页/缺图）时，预览要让用户明确确认后才能入库。 */
  needsConfirmation?: string;
}

/** 多选图片上限：与导入矩阵一致 */
export const MAX_IMPORT_IMAGES = 100;

/** 单次导入暂存总量上限 */
export const MAX_IMPORT_TOTAL_BYTES = 100 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown']);

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index + 1).toLowerCase();
}

function titleOf(name: string): string {
  const index = name.lastIndexOf('.');
  const base = index <= 0 ? name : name.slice(0, index);
  return base.trim() === '' ? name : base.trim();
}

function cancelled(): Error {
  const error = new Error('已取消导入');
  error.name = 'AbortError';
  return error;
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

function toFile(bytes: Uint8Array, name: string, type: string): File {
  return new File([bytes as unknown as BlobPart], name, { type });
}

function textBlocks(text: string): ImportBlock[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');

  return paragraphs.map((paragraph, index) => {
    const heading = /^#{1,6}\s+(.+)$/.exec(paragraph)?.[1];
    const block: ImportBlock = {
      id: `text-block-${index + 1}`,
      markdown: heading === undefined ? paragraph : '',
      imageIds: [],
    };
    if (heading !== undefined) block.heading = heading;
    return block;
  });
}

function imageAssets(files: readonly File[], content: ImportOptions['content']): ResolvedImport {
  if (content === 'text') {
    throw new Error('图片没有文字层，请改用「图片识别文本」或「纯图片」模式');
  }
  if (files.length > MAX_IMPORT_IMAGES) {
    throw new Error(`一次最多导入 ${MAX_IMPORT_IMAGES} 张图片，请分批导入`);
  }

  const assets: ImportAsset[] = [];
  const blocks: ImportBlock[] = [];
  const warnings: string[] = [];

  files.forEach((file, index) => {
    const ext = imageExtensionOf(file.name);
    if (ext === null) {
      throw new Error(`不支持的文件类型：${file.name}`);
    }
    const id = `import-image-${index + 1}`;
    assets.push({ id, file });
    blocks.push({ id: `image-block-${index + 1}`, markdown: '', imageIds: [id] });
  });

  const source: ImportSource = {
    title: titleOf(files[0]?.name ?? '图片合集'),
    blocks,
    warnings,
  };
  const coverId = assets[0]?.id;
  if (coverId !== undefined) source.coverId = coverId;
  return { source, assets };
}

async function readTextFile(file: File, signal: AbortSignal): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  abortIfNeeded(signal);

  const decoded = decodeText(bytes);
  const converted = textToMarkdown(decoded.text);
  if (converted.text === '') throw new Error('这个文件没有可导入的文字');

  const warnings =
    decoded.encoding === 'utf-8' ? [] : [`已按 ${encodingLabel(decoded.encoding)} 解码`];
  return {
    source: {
      title: titleOf(file.name),
      blocks: textBlocks(converted.text),
      warnings,
    },
    assets: [],
  };
}

async function readDocxFile(file: File, signal: AbortSignal): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  abortIfNeeded(signal);

  const content = await docxToContent(bytes);
  abortIfNeeded(signal);

  const assets: ImportAsset[] = content.images.map((image) => ({
    id: image.id,
    file: toFile(image.bytes, `${image.id}.${image.ext}`, image.contentType),
  }));

  return {
    source: {
      title: titleOf(file.name),
      blocks: content.blocks,
      warnings: content.notices,
    },
    assets,
  };
}

async function readPdfFile(
  file: File,
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  abortIfNeeded(signal);

  const document = await openPdf(bytes);
  try {
    if (content === 'text') {
      const result = await extractPdfText(document, signal);
      const blocks: ImportBlock[] = [];
      for (const page of result.pages) {
        if (page.blank) continue;
        blocks.push({
          id: `page-${page.pageNumber}`,
          markdown: page.text,
          imageIds: [],
        });
      }
      if (blocks.length === 0) {
        throw new Error('这个 PDF 没有可导入的文字层，请改用「图片识别文本」或「纯图片」模式');
      }
      return {
        source: { title: titleOf(file.name), blocks, warnings: result.notices },
        assets: [],
      };
    }

    const rendered = await renderPdfPages(document, signal);
    abortIfNeeded(signal);
    const assets: ImportAsset[] = rendered.map((page) => ({
      id: `pdf-page-${page.pageNumber}`,
      file: toFile(page.bytes, `page-${page.pageNumber}.png`, page.contentType),
    }));
    const blocks: ImportBlock[] = rendered.map((page) => ({
      id: `pdf-page-${page.pageNumber}`,
      markdown: '',
      imageIds: [`pdf-page-${page.pageNumber}`],
    }));
    const source: ImportSource = { title: titleOf(file.name), blocks, warnings: [] };
    const coverId = assets[0]?.id;
    if (coverId !== undefined) source.coverId = coverId;
    return { source, assets };
  } finally {
    await document.destroy();
  }
}

/**
 * 读取本地文件。单个文本类文件走「一篇文章」，多选图片走「图片合集」；
 * 不支持一次混选文字与图片，避免正文顺序无从判断。
 */
export async function readImportFiles(
  files: readonly File[],
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport> {
  if (files.length === 0) throw new Error('请选择要导入的文件');
  abortIfNeeded(signal);

  let totalBytes = 0;
  for (const file of files) {
    if (file.size <= 0) throw new Error(`文件为空：${file.name}`);
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new Error(`文件不能超过 20 MB：${file.name}`);
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
    throw new Error('这次导入的文件合计超过 100 MB，请分批导入');
  }

  const images = files.filter((file) => imageExtensionOf(file.name) !== null);
  if (images.length > 0) {
    if (files.length !== images.length) {
      throw new Error('请分开导入文字与图片：一次导入要么是文档，要么是图片');
    }
    return imageAssets(files, content);
  }

  if (files.length > 1) {
    throw new Error('一次只能导入一个文档；系列请在预览里拆分章节');
  }

  const file = files[0]!;
  const extension = extensionOf(file.name);
  if (extension === 'docx') return readDocxFile(file, signal);
  if (extension === 'pdf') return readPdfFile(file, content, signal);
  if (TEXT_EXTENSIONS.has(extension)) return readTextFile(file, signal);

  throw new Error(`不支持的文件类型：${file.name}`);
}

export type { ImageExt };
