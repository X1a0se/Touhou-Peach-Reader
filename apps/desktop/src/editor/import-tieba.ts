/**
 * 「AI 智能导入」的百度贴吧来源适配器。
 *
 * 数据形状与 tieba-peach-import 技能的 thread.json 一致（crawl.mjs 产出），
 * 这样抓取仍由技能脚本 / 浏览器协助完成，应用只负责把楼层变成正文块：
 * 只留楼主的楼、按楼层排序去重、图片按出现顺序共享封面、缺页明确告知。
 *
 * 为什么没有默认联网实现：贴吧 PC 页是虚拟列表，纯 HTTP 一律 403，
 * 正文只能从带 sign 的 POST /c/f/pb/page_pc 响应里截获，那需要浏览器协助。
 * 因此直链入口在面板里保持关闭，用户仍可把正文存成文件走本地导入。
 */

import { type ImportBlock, type ImportOptions, type ImportSource } from '@tpr/core';
import { invoke } from '@tauri-apps/api/core';
import type { ImportAsset, ResolvedImport } from './import-file.js';
/** 与网页导入共享同一组图片上限（这里复制一份，避免与 import-url 形成循环依赖）。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

/** 贴吧图片域名：只在技能脚本已经抓到图片地址后用来取字节。 */
const TIEBA_HOSTS = new Set(['tieba.baidu.com', 'www.tieba.baidu.com']);

export interface TiebaFloorImage {
  url: string;
  local?: string | null;
  error?: string;
}

export interface TiebaFloor {
  floor: number;
  time?: string;
  text: string;
  images?: TiebaFloorImage[];
  /** crawl.mjs 已经过滤过，这里保留字段以便测试与未来的直抓实现。 */
  authorId?: string | number | null;
  authorName?: string;
}

export interface TiebaThread {
  tid: string | number;
  url: string;
  title?: string;
  authorName?: string;
  authorId?: string | number | null;
  totalPages?: number;
  crawledPages?: number;
  floors: TiebaFloor[];
}

/** 抓取层可注入：测试用假对象，桌面端可接浏览器协助的实现。 */
export interface TiebaFetcher {
  thread(tid: string, signal: AbortSignal): Promise<TiebaThread>;
  image(url: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; contentType: string }>;
}

let fetcher: TiebaFetcher | null = null;

export function setTiebaFetcher(next: TiebaFetcher | null): void {
  fetcher = next;
}

function cancelled(): Error {
  const error = new Error('已取消导入');
  error.name = 'AbortError';
  return error;
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

const NO_FETCHER =
  '贴吧直链导入需要浏览器协助抓取，当前版本未启用；请把帖子正文存成文件后再导入';

const defaultFetcher: TiebaFetcher = {
  async thread() {
    throw new Error(NO_FETCHER);
  },
  async image(url, signal) {
    const raw = await invoke<ArrayBuffer>('import_url_image', { url });
    abortIfNeeded(signal);
    return { bytes: new Uint8Array(raw), contentType: '' };
  },
};

function activeFetcher(): TiebaFetcher {
  return fetcher ?? defaultFetcher;
}

/** 从链接里取出帖子号；只认贴吧自己的 /p/<数字> 路径。 */
/** 判断一个地址是不是贴吧帖子链接（用于入口提示与分派）。 */
export function isTiebaThreadUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase();
    const tieba = host === 'tieba.baidu.com' || host === 'www.tieba.baidu.com';
    return tieba && /^\/p\/\d+/.test(url.pathname);
  } catch {
    return false;
  }
}

export function parseTiebaUrl(raw: string): { tid: string; url: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('这个地址看起来不像贴吧链接');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http 或 https 的贴吧链接');
  }
  if (!TIEBA_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error('只支持 tieba.baidu.com 的帖子链接');
  }
  const match = /^\/p\/(\d+)/.exec(url.pathname);
  const tid = match?.[1];
  if (tid === undefined) {
    throw new Error('这个链接里没有帖子号，请用 tieba.baidu.com/p/ 开头的地址');
  }
  return { tid, url: 'https://tieba.baidu.com/p/' + tid };
}

const ZERO_WIDTH = /[\u200b\u200c\u200d\ufeff\u00ad]/g;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
  mdash: '\u2014',
};

function fromCodePointSafe(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return '';
  return String.fromCodePoint(value);
}

/** 贴吧正文里常见的 HTML 实体；不引入解析库，保持纯函数可测。 */
export function decodeTiebaEntities(text: string): string {
  return text.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return fromCodePointSafe(Number.parseInt(body.slice(2), 16));
    }
    if (body.startsWith('#')) {
      return fromCodePointSafe(Number.parseInt(body.slice(1), 10));
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** 统一换行、解实体、去零宽字符；乱码（U+FFFD）说明抓取被截断，调用方要报错。 */
export function normalizeTiebaText(raw: string): string {
  const text = decodeTiebaEntities(raw.replace(/\r\n?/g, '\n').replace(/\0/g, ''));
  return text
    .replace(ZERO_WIDTH, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 只留楼主的楼：按一楼作者推定楼主，按楼层号去重并按楼层升序。 */
function originalPosterFloors(thread: TiebaThread): TiebaFloor[] {
  const floors = Array.isArray(thread.floors) ? thread.floors : [];
  const first = floors[0];
  const declared = thread.authorId === undefined || thread.authorId === null ? null : String(thread.authorId);
  const inferred = first?.authorId === undefined || first.authorId === null ? null : String(first.authorId);
  const opId = declared ?? inferred;
  const opName = thread.authorName === undefined ? '' : thread.authorName.trim();

  const seen = new Set<number>();
  const kept: TiebaFloor[] = [];
  for (const floor of floors) {
    const no = Number(floor.floor);
    if (!Number.isFinite(no) || seen.has(no)) continue;

    const authorId = floor.authorId === undefined || floor.authorId === null ? null : String(floor.authorId);
    if (opId !== null && authorId !== null && authorId !== opId) continue;
    if (opId === null && opName !== '' && floor.authorName !== undefined) {
      if (floor.authorName.trim() !== opName) continue;
    }

    const text = normalizeTiebaText(floor.text ?? '');
    if (text.includes('\uFFFD')) {
      throw new Error('抓到的正文里有乱码字符（U+FFFD），请重新抓取后再导入');
    }
    const images = (floor.images ?? []).filter((image) => typeof image.url === 'string' && image.url.trim() !== '');
    if (text === '' && images.length === 0) {
      seen.add(no);
      continue;
    }
    seen.add(no);
    kept.push({ ...floor, floor: no, text, images });
  }
  kept.sort((left, right) => left.floor - right.floor);
  return kept;
}

type DownloadedTiebaImages = {
  assets: ImportAsset[];
  ids: Map<string, string>;
  warnings: string[];
};

async function downloadTiebaImages(
  floors: readonly TiebaFloor[],
  signal: AbortSignal,
): Promise<DownloadedTiebaImages> {
  const ids = new Map<string, string>();
  const assets: ImportAsset[] = [];
  const warnings: string[] = [];
  let total = 0;
  let index = 0;

  for (const floor of floors) {
    for (const image of floor.images ?? []) {
      const url = image.url.trim();
      if (ids.has(url)) continue;
      abortIfNeeded(signal);
      index += 1;

      let bytes: Uint8Array | null = null;
      let contentType = '';
      try {
        const result = await activeFetcher().image(url, signal);
        bytes = result.bytes;
        contentType = result.contentType;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        bytes = null;
      }

      if (bytes === null || bytes.length === 0) {
        warnings.push('第 ' + String(index) + ' 张图片没有抓到，已跳过');
        continue;
      }
      if (bytes.length > MAX_IMAGE_BYTES) {
        warnings.push('第 ' + String(index) + ' 张图片超过 20 MB，已跳过');
        continue;
      }
      if (total + bytes.length > MAX_TOTAL_BYTES) {
        warnings.push('图片合计超过 100 MB，后面的图片已跳过');
        break;
      }
      total += bytes.length;

      const id = 'tieba-image-' + String(ids.size + 1);
      ids.set(url, id);
      const ext = extensionOf(url);
      const type = contentType === '' ? mimeOf(ext) : contentType;
      const file = new File([bytes as unknown as BlobPart], id + '.' + ext, { type });
      assets.push({ id, file });
    }
  }

  return { assets, ids, warnings };
}

function extensionOf(url: string): string {
  const match = /\.(jpg|jpeg|png|gif|webp|bmp)\b/i.exec(url.split('?')[0] ?? url);
  const ext = (match?.[1] ?? 'jpg').toLowerCase();
  return ext === 'jpeg' ? 'jpg' : ext;
}

function mimeOf(ext: string): string {
  if (ext === 'png') return 'image/png';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

/**
 * 读取一个贴吧帖子：只保留楼主的楼，每层一个 block，图片按出现顺序共享封面。
 *
 * 缺页时仍然返回能抓到的内容，但会在 warnings 里列出缺哪几页，由用户决定是否导入。
 */
export async function readTiebaImport(
  url: string,
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  const { tid } = parseTiebaUrl(url);
  if (content === 'ocr') {
    throw new Error('贴吧图片识别暂未接入；请把图片保存到本地后用「图片识别文本」导入');
  }

  const thread = await activeFetcher().thread(tid, signal);
  abortIfNeeded(signal);

  const floors = originalPosterFloors(thread);
  if (floors.length === 0) {
    throw new Error('这个帖子里没有可导入的正文，请检查链接或换一个帖子');
  }

  const warnings: string[] = [];
  const downloaded = await downloadTiebaImages(floors, signal);
  abortIfNeeded(signal);
  warnings.push(...downloaded.warnings);

  const blocks: ImportBlock[] = [];
  for (const floor of floors) {
    const imageIds: string[] = [];
    for (const image of floor.images ?? []) {
      const id = downloaded.ids.get(image.url.trim());
      if (id !== undefined && !imageIds.includes(id)) imageIds.push(id);
    }
    if (floor.text === '' && imageIds.length === 0) continue;
    const block: ImportBlock = {
      id: 'tieba-floor-' + String(floor.floor),
      markdown: floor.text,
      imageIds,
    };
    blocks.push(block);
  }
  if (blocks.length === 0) {
    throw new Error('这个帖子里没有可导入的正文，请检查链接或换一个帖子');
  }

  const total = thread.totalPages === undefined ? undefined : Number(thread.totalPages);
  const crawled = thread.crawledPages === undefined ? total : Number(thread.crawledPages);
  if (total !== undefined && crawled !== undefined && crawled < total) {
    const missing: string[] = [];
    for (let page = crawled + 1; page <= total; page += 1) missing.push(String(page));
    warnings.push(
      '帖子共 ' +
        String(total) +
        ' 页，只抓到 ' +
        String(crawled) +
        ' 页，缺少第 ' +
        missing.join('、') +
        ' 页；确认后可以只导入当前内容',
    );
  }

  const title = (thread.title ?? '').trim();
  const authorName = (thread.authorName ?? '').trim();
  if (authorName === '') warnings.push('没有识别出作者，请在预览里补充');

  const source: ImportSource = {
    title: title === '' ? '贴吧帖子 ' + tid : title,
    url: 'https://tieba.baidu.com/p/' + tid,
    blocks,
    warnings,
  };
  if (authorName !== '') source.authorName = authorName;
  const firstAsset = downloaded.assets[0];
  if (firstAsset !== undefined) source.coverId = firstAsset.id;

  return { source, assets: downloaded.assets };
}

