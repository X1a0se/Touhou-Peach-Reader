/**
 * 「AI 智能导入」的公开网页来源适配器。
 *
 * 把文章页抓成有序正文块与图片素材。安全边界由两层保证：
 * - 前端逐跳校验协议 / 凭据 / 主机地址（本机、私网、链路本地、保留段一律拒绝）；
 * - Rust 命令再解析一次 DNS，只允许公网地址，最多 3 次跳转，正文 5 MiB、单图 20 MiB。
 *
 * 正文提取用 @mozilla/readability（成熟的可读性算法），DOM 用 linkedom 提供，
 * 因此在 node 测试环境里也能跑。
 */

import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { type ImportBlock, type ImportOptions, type ImportSource } from '@tpr/core';
import { invoke } from '@tauri-apps/api/core';
import type { ImportAsset, ResolvedImport } from './import-file.js';
import { isTiebaThreadUrl, readTiebaImport } from './import-tieba.js';

/** 正文 HTML 上限：与 Rust 的 MAX_HTML_BYTES 一致。 */
export const MAX_URL_HTML_BYTES = 5 * 1024 * 1024;
/** 单张图片上限。 */
export const MAX_URL_IMAGE_BYTES = 20 * 1024 * 1024;
/** 单次导入图片合计上限：与文件导入一致。 */
export const MAX_URL_TOTAL_BYTES = 100 * 1024 * 1024;
/** 单页最多抓取的图片数，避免一个长页面拖垮导入。 */
export const MAX_URL_IMAGES = 100;

/** 一次抓取的结果；bytes 是原始字节，contentType 可能为空。 */
export interface UrlFetchResult {
  url: string;
  contentType: string;
  bytes: Uint8Array;
}

/** 网络层可注入，测试用假对象替换，不真的联网。 */
export interface UrlFetcher {
  page(url: string, signal: AbortSignal): Promise<UrlFetchResult>;
  image(url: string, signal: AbortSignal): Promise<UrlFetchResult>;
}

let fetcher: UrlFetcher | null = null;

export function setUrlFetcher(next: UrlFetcher | null): void {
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

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

const tauriFetcher: UrlFetcher = {
  async page(url, signal) {
    const result = await invoke<{ url: string; contentType: string; base64: string }>(
      'import_url_page',
      { url },
    );
    abortIfNeeded(signal);
    return {
      url: result.url,
      contentType: result.contentType,
      bytes: base64ToBytes(result.base64),
    };
  },
  async image(url, signal) {
    const raw = await invoke<ArrayBuffer>('import_url_image', { url });
    abortIfNeeded(signal);
    return { url, contentType: '', bytes: new Uint8Array(raw) };
  },
};

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.localdomain'];

function isPublicIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return true;
  const octets = parts.map((part) => Number(part));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 192 && b === 0) return false;
  if (a === 192 && b === 88) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIpv6(host: string): boolean {
  const text = host.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  if (text === '::1' || text === '::') return false;
  if (text.startsWith('fe8') || text.startsWith('fe9') || text.startsWith('fea') || text.startsWith('feb')) {
    return false;
  }
  if (text.startsWith('fc') || text.startsWith('fd')) return false;
  if (text.startsWith('::ffff:')) return isPublicIpv4(text.slice(7));
  return true;
}

function isPublicHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (host === '') return false;
  if (BLOCKED_HOSTS.has(host)) return false;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  if (host.startsWith('[')) return isPublicIpv6(host);
  if (/^[0-9.]+$/.test(host)) return isPublicIpv4(host);
  return true;
}

/**
 * 逐跳校验一个地址：只允许 http/https、不带凭据、主机是公网地址。
 *
 * 抛出的文案直接给用户看，所以都带「请保存成文件后再导入」的回退指引。
 */
export function assertPublicUrl(raw: string, base?: string): URL {
  let url: URL;
  try {
    url = base === undefined ? new URL(raw) : new URL(raw, base);
  } catch {
    throw new Error('这个地址看起来不像链接，请检查后重试');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http 或 https 的网页地址');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('地址里不能带账号密码，请去掉后重试');
  }
  if (!isPublicHost(url.hostname)) {
    throw new Error('不允许访问本机或内网地址（' + url.hostname + '），请保存成文件后再导入');
  }
  return url;
}

function charsetOf(contentType: string): string | null {
  const index = contentType.toLowerCase().indexOf('charset=');
  if (index < 0) return null;
  const raw = contentType.slice(index + 8).split(';')[0];
  const value = raw === undefined ? '' : raw.trim().replace(/^"|"$/g, '').toLowerCase();
  return value === '' ? null : value;
}

function sniffCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096)).toLowerCase();
  const index = head.indexOf('charset=');
  if (index < 0) return null;
  const value = head.slice(index + 8).split(/["'>; \t\n]/)[0];
  return value === undefined || value === '' ? null : value.trim();
}

/** 按 content-type / meta 声明解码；没有声明时先试严格 UTF-8，再退回 GB18030。 */
export function decodeHtmlText(bytes: Uint8Array, contentType: string): string {
  const declared = charsetOf(contentType) ?? sniffCharset(bytes);
  if (declared !== null) {
    try {
      return new TextDecoder(declared).decode(bytes);
    } catch {
      // 不认识的 charset 标签，继续按下面顺序猜
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}


/** 把相对地址补全成绝对地址，Readability 之后也要能直接抓图。 */
function absolutize(document: Document, base: string): void {
  const images = document.querySelectorAll('img');
  for (const image of Array.from(images)) {
    const src = image.getAttribute('src');
    if (src === null || src.startsWith('data:')) continue;
    try {
      image.setAttribute('src', new URL(src, base).toString());
    } catch {
      image.removeAttribute('src');
    }
  }
  const anchors = document.querySelectorAll('a');
  for (const anchor of Array.from(anchors)) {
    const href = anchor.getAttribute('href');
    if (href === null || href.startsWith('#') || href.startsWith('javascript:')) continue;
    try {
      anchor.setAttribute('href', new URL(href, base).toString());
    } catch {
      anchor.removeAttribute('href');
    }
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'FIGURE',
  'UL',
  'OL',
  'BLOCKQUOTE',
  'PRE',
  'TABLE',
]);

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/** 极简 markdown：保留段落文字与链接，丢掉样式类噪音。 */
function inlineMarkdown(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue === null ? '' : node.nodeValue;
  if (node.nodeType !== 1) return '';
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return '';
  if (tag === 'BR') return '\n';
  if (tag === 'IMG') return '';
  const inner = Array.from(element.childNodes)
    .map((child) => inlineMarkdown(child))
    .join('');
  if (tag === 'A') {
    const href = element.getAttribute('href');
    const label = collapse(inner);
    if (label === '') return '';
    return href === null ? label : '[' + label + '](' + href + ')';
  }
  if (tag === 'CODE') {
    const code = collapse(inner);
    return code === '' ? '' : '\u0060' + code + '\u0060';
  }
  return inner;
}

type RenderState = {
  images: { id: string; url: string }[];
  ids: Map<Element, string>;
};

function registerImages(element: Element, state: RenderState): string[] {
  const found: string[] = [];
  const nodes: Element[] = Array.from(element.querySelectorAll('img'));
  if (element.tagName.toUpperCase() === 'IMG') nodes.unshift(element);
  for (const image of nodes) {
    const known = state.ids.get(image);
    if (known !== undefined) {
      found.push(known);
      continue;
    }
    const src = image.getAttribute('src');
    if (src === null || src === '') continue;
    const id = 'url-image-' + String(state.images.length + 1);
    state.ids.set(image, id);
    state.images.push({ id, url: src });
    found.push(id);
  }
  return found;
}

/** 把一个 DOM 子树摊平成有序 block：标题单独成块，图片单独成块。 */
function renderBlocks(root: Element, state: RenderState): ImportBlock[] {
  const blocks: ImportBlock[] = [];

  const pushText = (text: string, imageIds: string[], heading?: string): void => {
    const markdown = text.trim();
    if (markdown === '' && imageIds.length === 0) return;
    const block: ImportBlock = {
      id: 'url-block-' + String(blocks.length + 1),
      markdown,
      imageIds,
    };
    if (heading !== undefined && heading !== '') block.heading = heading;
    blocks.push(block);
  };

  const visit = (element: Element): void => {
    const tag = element.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'FORM') return;
    if (tag === 'IMG') {
      pushText('', registerImages(element, state));
      return;
    }
    if (HEADING_TAGS.has(tag)) {
      const heading = collapse(inlineMarkdown(element));
      pushText('', registerImages(element, state), heading === '' ? undefined : heading);
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      const imageIds = registerImages(element, state);
      const items = Array.from(element.children)
        .filter((child) => child.tagName.toUpperCase() === 'LI')
        .map((child, index) => {
          const text = collapse(inlineMarkdown(child));
          if (text === '') return '';
          return (tag === 'OL' ? String(index + 1) + '. ' : '- ') + text;
        })
        .filter((line) => line !== '');
      pushText(items.join('\n'), imageIds);
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      const imageIds = registerImages(element, state);
      const text = collapse(inlineMarkdown(element));
      pushText(text === '' ? '' : '> ' + text, imageIds);
      return;
    }
    if (tag === 'PRE') {
      const imageIds = registerImages(element, state);
      pushText(collapse(element.textContent === null ? '' : element.textContent), imageIds);
      return;
    }
    if (tag === 'FIGURE') {
      const imageIds = registerImages(element, state);
      const caption = element.querySelector('figcaption');
      const text = caption === null ? '' : collapse(inlineMarkdown(caption));
      pushText(text, imageIds);
      return;
    }
    if (BLOCK_TAGS.has(tag)) {
      const children = Array.from(element.children);
      const directImages = registerImages(element, state);
      const text = children.length === 0 ? collapse(inlineMarkdown(element)) : '';
      if (text !== '') {
        pushText(text, directImages);
        return;
      }
      for (const child of children) visit(child);
      if (directImages.length > 0 && text === '' && children.length === 0) {
        pushText('', directImages);
      }
      return;
    }
    const text = collapse(inlineMarkdown(element));
    pushText(text, registerImages(element, state));
  };

  for (const child of Array.from(root.children)) visit(child);
  return blocks;
}


function sniffExtension(bytes: Uint8Array): string | null {
  const first = bytes[0];
  const second = bytes[1];
  if (first === 0x89 && second === 0x50) return 'png';
  if (first === 0xff && second === 0xd8) return 'jpg';
  if (first === 0x47 && second === 0x49) return 'gif';
  if (first === 0x52 && second === 0x49) return 'webp';
  if (first === 0x42 && second === 0x4d) return 'bmp';
  return null;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

function extensionFromUrl(url: string): string | null {
  try {
    const path = new URL(url).pathname;
    const index = path.lastIndexOf('.');
    if (index < 0) return null;
    const ext = path.slice(index + 1).toLowerCase();
    return MIME_BY_EXT[ext] === undefined ? null : ext === 'jpeg' ? 'jpg' : ext;
  } catch {
    return null;
  }
}

function mimeFromContentType(contentType: string): string | null {
  if (!contentType.toLowerCase().startsWith('image/')) return null;
  const bare = contentType.split(';')[0];
  return bare === undefined ? null : bare.trim().toLowerCase();
}

function decodeDataUrl(url: string): Uint8Array | null {
  const index = url.indexOf(',');
  if (index < 0) return null;
  const head = url.slice(0, index);
  if (!head.includes('base64')) return null;
  try {
    return base64ToBytes(url.slice(index + 1));
  } catch {
    return null;
  }
}

type DownloadedImages = {
  assets: ImportAsset[];
  warnings: string[];
  available: Set<string>;
};

async function downloadImages(
  images: { id: string; url: string }[],
  pageUrl: string,
  signal: AbortSignal,
): Promise<DownloadedImages> {
  const assets: ImportAsset[] = [];
  const warnings: string[] = [];
  const available = new Set<string>();
  let total = 0;

  for (const [index, image] of images.entries()) {
    abortIfNeeded(signal);
    if (index >= MAX_URL_IMAGES) {
      warnings.push('只抓取了前 ' + String(MAX_URL_IMAGES) + ' 张图片，其余请手动补充');
      break;
    }

    let bytes: Uint8Array | null = null;
    let contentType = '';
    try {
      if (image.url.startsWith('data:')) {
        bytes = decodeDataUrl(image.url);
      } else {
        const target = assertPublicUrl(image.url, pageUrl);
        const result = await activePageFetcher().image(target.toString(), signal);
        abortIfNeeded(signal);
        bytes = result.bytes;
        contentType = result.contentType;
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      bytes = null;
    }

    if (bytes === null || bytes.length === 0) {
      warnings.push('第 ' + String(index + 1) + ' 张图片没有抓到，已跳过');
      continue;
    }
    if (bytes.length > MAX_URL_IMAGE_BYTES) {
      warnings.push('第 ' + String(index + 1) + ' 张图片超过 20 MB，已跳过');
      continue;
    }
    if (total + bytes.length > MAX_URL_TOTAL_BYTES) {
      warnings.push('图片合计超过 100 MB，后面 ' + String(images.length - index) + ' 张已跳过');
      break;
    }
    total += bytes.length;

    const ext = sniffExtension(bytes) ?? extensionFromUrl(image.url) ?? 'png';
    const type = mimeFromContentType(contentType) ?? MIME_BY_EXT[ext] ?? 'image/png';
    const file = new File([bytes as unknown as BlobPart], image.id + '.' + ext, { type });
    assets.push({ id: image.id, file });
    available.add(image.id);
  }

  return { assets, warnings, available };
}

function activePageFetcher(): UrlFetcher {
  return fetcher ?? tauriFetcher;
}

type ExtractedArticle = {
  title: string;
  authorName: string | undefined;
  html: string;
};

function extractArticle(html: string, pageUrl: string): ExtractedArticle {
  const parsed = parseHTML(html);
  const document = parsed.document as unknown as Document;
  absolutize(document, pageUrl);

  const fallbackTitle = collapse(document.title === undefined ? '' : document.title);
  let article:
    | {
        title?: string | null | undefined;
        byline?: string | null | undefined;
        content?: string | null | undefined;
      }
    | null = null;
  try {
    const reader = new Readability(document, { charThreshold: 0, keepClasses: false });
    article = reader.parse();
  } catch {
    article = null;
  }

  const content = article?.content ?? null;
  if (content === null || content.trim() === '') {
    throw new Error('这个页面没有提取到正文，请保存成文件后再导入');
  }
  const title = collapse(article?.title ?? '');
  const byline = collapse(article?.byline ?? '');
  return {
    title: title === '' ? fallbackTitle : title,
    authorName: byline === '' ? undefined : byline,
    html: content,
  };
}

/**
 * 读取一个公开网页：正文 → 有序 block，图片 → 素材。
 *
 * 任何一步失败都提示「保存成文件后再导入」，因为用户手里通常已经有网页文件。
 */
export async function readImportUrl(
  url: string,
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  if (content === 'images') {
    throw new Error('网页导入不支持纯图片模式，请先把图片保存到本地再导入');
  }
  if (isTiebaThreadUrl(url)) {
    return readTiebaImport(url, content, signal);
  }

  const target = assertPublicUrl(url.trim());
  const page = await activePageFetcher().page(target.toString(), signal);
  abortIfNeeded(signal);

  // Rust 已经限制过一次，这里再守一层，注入的抓取器也要受同一约束。
  if (page.bytes.length > MAX_URL_HTML_BYTES) {
    throw new Error('这个页面超过 5 MB，请保存成文件后再导入');
  }
  const finalUrl = assertPublicUrl(page.url, target.toString());
  if (
    page.contentType !== '' &&
    !page.contentType.toLowerCase().startsWith('text/html') &&
    !page.contentType.toLowerCase().startsWith('application/xhtml')
  ) {
    throw new Error('这个地址不是网页（' + page.contentType + '），请保存成文件后再导入');
  }

  const html = decodeHtmlText(page.bytes, page.contentType);
  const article = extractArticle(html, finalUrl.toString());

  const parsed = parseHTML('<html><body>' + article.html + '</body></html>');
  const body = (parsed.document as unknown as Document).body;
  const state: RenderState = { images: [], ids: new Map() };
  const blocks = renderBlocks(body as unknown as Element, state);

  const downloaded = await downloadImages(state.images, finalUrl.toString(), signal);
  abortIfNeeded(signal);

  const kept = blocks
    .map((block) => ({
      ...block,
      imageIds: block.imageIds.filter((id) => downloaded.available.has(id)),
    }))
    .filter((block) => block.markdown !== '' || block.imageIds.length > 0);

  if (kept.length === 0) {
    throw new Error('这个页面没有可导入的正文，请保存成文件后再导入');
  }

  const warnings = [...downloaded.warnings];
  if (content === 'ocr') {
    warnings.push('网页导入按文字层处理，没有对图片里的文字做识别');
  }
  if (article.authorName === undefined) {
    warnings.push('没有识别出作者，请在预览里补充');
  }

  const firstImage = downloaded.assets[0];
  const source: ImportSource = {
    title: article.title === '' ? finalUrl.hostname : article.title,
    url: finalUrl.toString(),
    blocks: kept,
    warnings,
  };
  if (article.authorName !== undefined) source.authorName = article.authorName;
  if (firstImage !== undefined) source.coverId = firstImage.id;

  return { source, assets: downloaded.assets };
}

