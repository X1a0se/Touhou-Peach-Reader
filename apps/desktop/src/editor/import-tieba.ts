/**
 * 「AI 智能导入」的百度贴吧来源适配器。
 *
 * 数据形状与 tieba-peach-import 技能的 thread.json 一致（crawl.mjs 产出），
 * 这样抓取仍由技能脚本 / 浏览器协助完成，应用只负责把楼层变成正文块：
 * 只留楼主的楼、按楼层排序去重、图片按出现顺序共享封面、缺页明确告知。
 *
 * 本文件同时提供采集文件（import-tieba-bundle.ts）复用的纯函数：
 * 楼层筛选、thread.json 解析、以及「楼层 + 素材 → ImportSource」的转换。
 *
 * 为什么没有默认联网实现：贴吧 PC 页是虚拟列表，纯 HTTP 一律 403，
 * 正文只能从带 sign 的 POST /c/f/pb/page_pc 响应里截获，那需要浏览器协助。
 * 因此直链入口在面板里保持关闭，用户仍可把正文存成文件走本地导入。
 */

import { type ImportBlock, type ImportOptions, type ImportSource } from '@tpr/core';
import { invoke } from '@tauri-apps/api/core';
import type { ImportAsset, ResolvedImport } from './import-file.js';
/** 与网页导入共享同一组图片上限（这里复制一份，避免与 import-url 形成循环依赖）。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

/** 贴吧图片域名：只在技能脚本已经抓到图片地址后用来取字节。 */
const TIEBA_HOSTS = new Set(['tieba.baidu.com', 'www.tieba.baidu.com']);

export interface TiebaFloorImage {
  url: string;
  /** 抓取机器上的绝对路径；只用于取末尾文件名，应用不会读写这个路径。 */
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
  /** 采集文件可选记录「具体抓了哪几页」；存在时才能算出准确缺页。 */
  capturedPages?: readonly number[];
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

export function abortIfNeeded(signal: AbortSignal): void {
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

function idOf(value: string | number | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return String(value);
}

export interface TiebaOpFilter {
  /** 按楼层号去重、升序、剔除已知非楼主楼层后的楼层。 */
  floors: TiebaFloor[];
  /** 有明确作者 ID、但作者不是楼主的楼层号。 */
  dropped: number[];
  /** 没有作者 ID、无法核对是否楼主的楼层号（保留但需要提示）。 */
  unattributed: number[];
  /** 要求核对作者时，因没有作者 ID 而被跳过的楼层号。 */
  unverified: number[];
  /** 采集文件是否逐楼记录了作者 ID；旧归档常常没有。 */
  hadAuthorIds: boolean;
}

/**
 * 只留楼主的楼：按一楼作者推定楼主，按楼层号去重并按楼层升序。
 *
 * 已知作者 ID 不是楼主的楼层直接剔除；没有作者 ID 的楼层保留，
 * 由调用方决定提示「身份未知」还是「筛选来自采集文件」。
 */
export function filterOriginalPosterFloors(
  thread: TiebaThread,
  options: { requireVerified?: boolean } = {},
): TiebaOpFilter {
  const requireVerified = options.requireVerified === true;
  const all = Array.isArray(thread.floors) ? thread.floors : [];
  const first = all[0];
  const opId = idOf(thread.authorId) ?? idOf(first?.authorId);
  const opName = (thread.authorName ?? '').trim();
  const hadAuthorIds = all.some((floor) => idOf(floor.authorId) !== null);

  const seen = new Set<number>();
  const floors: TiebaFloor[] = [];
  const dropped: number[] = [];
  const unattributed: number[] = [];
  const unverified: number[] = [];
  for (const floor of all) {
    const no = Number(floor.floor);
    if (!Number.isFinite(no) || seen.has(no)) continue;

    const authorId = idOf(floor.authorId);
    if (opId !== null && authorId !== null && authorId !== opId) {
      dropped.push(no);
      continue;
    }
    if (opId === null && opName !== '' && floor.authorName !== undefined) {
      if (floor.authorName.trim() !== opName) {
        dropped.push(no);
        continue;
      }
    }

    const text = normalizeTiebaText(floor.text ?? '');
    if (text.includes('\uFFFD')) {
      throw new Error('抓到的正文里有乱码字符（U+FFFD），请重新抓取后再导入');
    }
    const images = (floor.images ?? []).filter(
      (image) => typeof image.url === 'string' && image.url.trim() !== '',
    );
    if (text === '' && images.length === 0) {
      seen.add(no);
      continue;
    }
    seen.add(no);
    if (authorId === null) {
      unattributed.push(no);
      if (requireVerified && opId !== null) {
        unverified.push(no);
        continue;
      }
    }
    floors.push({ ...floor, floor: no, text, images });
  }
  floors.sort((left, right) => left.floor - right.floor);
  return { floors, dropped, unattributed, unverified, hadAuthorIds };
}

/**
 * 浏览器协助采集（在线）的筛选：只留能核对作者的楼主楼。
 *
 * 在线窗口能拿到每楼作者 ID，所以身份未知的楼先跳过，由预览提示用户核对；
 * 采集文件走的路径保留这些楼层（旧归档本来就没有作者 ID）。
 */
export function onlineOpFilter(thread: TiebaThread): TiebaOpFilter {
  return filterOriginalPosterFloors(thread, { requireVerified: true });
}

/** 在线筛选的提示文案：作者未知楼层跳过、已知非楼主剔除。 */
export function onlineIdentityWarnings(filter: TiebaOpFilter): string[] {
  const warnings: string[] = [];
  if (!filter.hadAuthorIds) {
    warnings.push('贴吧窗口没有拿到作者 ID，无法确认哪些楼层是楼主，请核对后导入');
    return warnings;
  }
  if (filter.unverified.length > 0) {
    warnings.push(
      '有 ' +
        String(filter.unverified.length) +
        ' 层没有记录作者 ID，无法核对是否楼主，已跳过（第 ' +
        filter.unverified.map((floor) => String(floor)).join('、') +
        ' 楼）',
    );
  }
  if (filter.dropped.length > 0) {
    warnings.push(
      '有 ' +
        String(filter.dropped.length) +
        ' 层作者不是楼主，已剔除（第 ' +
        filter.dropped.map((floor) => String(floor)).join('、') +
        ' 楼）',
    );
  }
  return warnings;
}

function normalizeFloorImage(raw: unknown): TiebaFloorImage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const url = typeof record.url === 'string' ? record.url.trim() : '';
  if (url === '') return null;
  const image: TiebaFloorImage = { url };
  if (typeof record.local === 'string' && record.local.trim() !== '') image.local = record.local;
  else if (record.local === null) image.local = null;
  if (typeof record.error === 'string' && record.error !== '') image.error = record.error;
  return image;
}

function normalizeFloor(raw: unknown): TiebaFloor | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const floorNo = Number(record.floor);
  if (!Number.isFinite(floorNo)) return null;

  const floor: TiebaFloor = {
    floor: floorNo,
    text: typeof record.text === 'string' ? record.text : '',
  };
  if (typeof record.time === 'string') floor.time = record.time;
  if (Array.isArray(record.images)) {
    const images = record.images
      .map(normalizeFloorImage)
      .filter((image): image is TiebaFloorImage => image !== null);
    if (images.length > 0) floor.images = images;
  }
  if (typeof record.authorName === 'string') floor.authorName = record.authorName;
  if (typeof record.authorId === 'number' || typeof record.authorId === 'string') {
    floor.authorId = record.authorId;
  } else if (record.authorId === null) {
    floor.authorId = null;
  }
  return floor;
}

function finiteNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** 解析 crawl.mjs 产出的 thread.json；只保留导入需要的字段，宽容对待缺失项。 */
export function parseTiebaThreadJson(raw: string): TiebaThread {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('采集文件不是合法的 JSON，请选择 crawl.mjs 产出的 thread.json');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('采集文件的内容不像 thread.json，请确认选对了文件');
  }
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.floors)) {
    throw new Error('采集文件里没有楼层列表（floors），请确认选对了 thread.json');
  }

  const thread: TiebaThread = {
    tid: typeof record.tid === 'number' || typeof record.tid === 'string' ? record.tid : '',
    url: typeof record.url === 'string' ? record.url.trim() : '',
    floors: record.floors
      .map(normalizeFloor)
      .filter((floor): floor is TiebaFloor => floor !== null),
  };
  if (typeof record.title === 'string') thread.title = record.title;
  if (typeof record.authorName === 'string') thread.authorName = record.authorName;
  if (typeof record.authorId === 'number' || typeof record.authorId === 'string') {
    thread.authorId = record.authorId;
  } else if (record.authorId === null) {
    thread.authorId = null;
  }
  const totalPages = finiteNumber(record.totalPages);
  if (totalPages !== undefined) thread.totalPages = totalPages;
  const crawledPages = finiteNumber(record.crawledPages);
  if (crawledPages !== undefined) thread.crawledPages = crawledPages;
  if (Array.isArray(record.capturedPages)) {
    const pages = record.capturedPages
      .map((page) => finiteNumber(page))
      .filter((page): page is number => page !== undefined && page > 0)
      .map((page) => Math.trunc(page));
    thread.capturedPages = pages;
  }
  return thread;
}

/** 在线抓取按「抓到几页 / 共几页」推断缺页；采集文件有自己的准确缺页逻辑。 */
export function tiebaPageWarnings(thread: TiebaThread): string[] {
  const total = thread.totalPages === undefined ? undefined : Number(thread.totalPages);
  const crawled = thread.crawledPages === undefined ? total : Number(thread.crawledPages);
  if (total === undefined || crawled === undefined || crawled >= total) return [];
  const missing: string[] = [];
  for (let page = crawled + 1; page <= total; page += 1) missing.push(String(page));
  return [
    '帖子共 ' +
      String(total) +
      ' 页，只抓到 ' +
      String(crawled) +
      ' 页，缺少第 ' +
      missing.join('、') +
      ' 页；确认后可以只导入当前内容',
  ];
}

export interface TiebaImportInput {
  thread: TiebaThread;
  floors: readonly TiebaFloor[];
  assets: readonly ImportAsset[];
  /** 把楼层里的一张图绑定到一个素材 id；null 表示这张图取不到。 */
  resolve: (floor: TiebaFloor, image: TiebaFloorImage) => string | null;
  /** 素材匹配过程会往里追加提示，因此传可变数组并原样复用。 */
  warnings?: string[];
}

/**
 * 楼层 + 素材 → ImportSource：在线直链与采集文件共用的来源转换。
 * 每层一个 block（id 带楼层号），首张素材作封面，缺作者时补一条提示。
 */
export function buildTiebaImport(input: TiebaImportInput): ImportSource {
  const warnings: string[] = input.warnings ?? [];
  const blocks: ImportBlock[] = [];
  for (const floor of input.floors) {
    const imageIds: string[] = [];
    for (const image of floor.images ?? []) {
      const id = input.resolve(floor, image);
      if (id !== null && !imageIds.includes(id)) imageIds.push(id);
    }
    if (floor.text === '' && imageIds.length === 0) continue;
    blocks.push({
      id: 'tieba-floor-' + String(floor.floor),
      markdown: floor.text,
      imageIds,
    });
  }
  if (blocks.length === 0) {
    throw new Error('这个帖子里没有可导入的正文，请检查链接或换一个帖子');
  }

  const tid = String(input.thread.tid ?? '');
  const title = (input.thread.title ?? '').trim();
  const authorName = (input.thread.authorName ?? '').trim();
  if (authorName === '') warnings.push('没有识别出作者，请在预览里补充');
  const rawUrl = (input.thread.url ?? '').trim();

  const source: ImportSource = {
    title: title === '' ? '贴吧帖子 ' + tid : title,
    url: rawUrl === '' ? 'https://tieba.baidu.com/p/' + tid : rawUrl,
    blocks,
    warnings,
  };
  if (authorName !== '') source.authorName = authorName;
  const cover = input.assets[0];
  if (cover !== undefined) source.coverId = cover.id;
  return source;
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
  const ocrMode = content === 'ocr';

  const thread = await activeFetcher().thread(tid, signal);
  abortIfNeeded(signal);

  const filter = filterOriginalPosterFloors(thread);
  if (filter.floors.length === 0) {
    throw new Error('这个帖子里没有可导入的正文，请检查链接或换一个帖子');
  }

  const downloaded = await downloadTiebaImages(filter.floors, signal);
  abortIfNeeded(signal);

  const pageIssues = tiebaPageWarnings(thread);
  const warnings: string[] = [...downloaded.warnings, ...pageIssues];
  if (ocrMode && downloaded.assets.length > 0) {
    warnings.push('采集到的图片会按「图片识别文本」流程逐张识别，可能产生识别费用');
  }

  const source = buildTiebaImport({
    thread,
    floors: filter.floors,
    assets: downloaded.assets,
    warnings,
    resolve: (_floor, image) => downloaded.ids.get(image.url.trim()) ?? null,
  });

  const resolved: ResolvedImport = { source, assets: downloaded.assets };
  if (pageIssues.length > 0) resolved.needsConfirmation = pageIssues.join('；');
  return resolved;
}
