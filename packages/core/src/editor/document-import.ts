/**
 * 正文导入、自然排序与长文拆章：把外部 .txt / .md / .docx 变成编辑器正文（Markdown）与内嵌插图。
 *
 * 纯函数模块，不碰文件系统、平台层与 DOM 事件：
 * - `.txt` / `.md` / `.markdown` 按 BOM → 严格 UTF-8 → GB18030（GBK / GB2312 的超集）的顺序解码，
 *   再统一换行；`.md` 首行为 `# 标题` 时可选提取为建议标题；
 * - `.docx` 用自带的极小 ZIP 读取器取出 `word/document.xml`、`word/_rels/document.xml.rels` 与
 *   `word/media/*`（解压交给运行时的 `DecompressionStream('deflate-raw')`），抽取段落、标题、
 *   无序列表、粗体/斜体、段内换行以及内嵌图片字节列表；
 * - 提供文件名自然排序（支持阿拉伯数字与常见中文数字序号）与按正则拆分长文本为有序章节列表。
 *
 * 本模块不引入任何第三方依赖：桌面端（WebView2）与 Node 测试环境都自带 `DecompressionStream`。
 */

import { countWords } from '../text/word-count.js';

/** 与图片上限保持一致：更大的正文会让受控 textarea 明显变慢 */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

/** docx 正文 XML 解压后的上限；先看 ZIP 里记录的原始大小，避免压缩炸弹 */
export const MAX_DOCX_XML_BYTES = 32 * 1024 * 1024;

/** 单个 docx 最多提取的内嵌图片数，避免恶意包耗尽内存 */
export const MAX_DOCX_IMAGES = 100;

/** `<input type="file">` 的 accept：扩展名与 MIME 都给，避免不同系统下过滤器不一致 */
export const DOCUMENT_ACCEPT =
  '.txt,.md,.markdown,.docx,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 仅限纯文本 / Markdown 的 accept（用于长文拆章模式） */
export const TEXT_DOCUMENT_ACCEPT = '.txt,.md,.markdown,text/plain,text/markdown';

export type DocumentFormat = 'txt' | 'md' | 'docx';

export interface DocumentFileMeta {
  name: string;
  size: number;
}

/** `File` 里本节真正用到的那部分，方便测试传入假对象 */
export interface ImportableFile extends DocumentFileMeta {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface DecodedText {
  text: string;
  encoding: string;
}

export interface ConvertedText {
  /** 规范化后的 Markdown：LF 换行、结尾单个换行 */
  text: string;
  /** 空行分隔的块数 */
  paragraphs: number;
}

export interface ExtractedDocumentImage {
  /** ZIP 内原始路径，例如 word/media/image1.png */
  name: string;
  /** 不带点的扩展名：png / jpg / webp / gif */
  ext: string;
  /** 原始图片字节 */
  bytes: Uint8Array;
  /** 文档中附带的替代文字或图片说明（若有） */
  alt?: string;
}

export interface ConvertedDocx extends ConvertedText {
  /** 从 word/media/* 提取出的有效内嵌图片（仅在存在图片时附带） */
  images?: ExtractedDocumentImage[];
  /** 非致命提示（例如跳过不支持的图片格式） */
  notices?: string[];
}

export interface ImportedDocument extends ConvertedText {
  format: DocumentFormat;
  /** 原文件字节数 */
  bytes: number;
  /** 非致命提示，例如「已按 GB18030（兼容 GBK/GB2312） 解码」 */
  notices: string[];
  /** 若首行为 `# 标题`（如 .md 文件），提取为建议标题 */
  suggestedTitle?: string;
  /** 从 .docx 提取出的内嵌图片列表（仅在存在有效图片时附带） */
  images?: ExtractedDocumentImage[];
}

export interface ChapterSplitPreset {
  readonly id: string;
  readonly label: string;
  readonly pattern: string;
  readonly description: string;
}

export const CHAPTER_SPLIT_PRESETS: readonly ChapterSplitPreset[] = [
  {
    id: 'cn-chapter',
    label: '中文章节（第X章/话/节/回）',
    pattern:
      '^(?:序章|楔子|引子|尾声|后记|番外.*|第\\s*[零〇一二两三四五六七八九十百千0-9]+\\s*[章话节回篇卷集部])(?:[\\s：:、·—\\-].*)?$',
    description: '匹配行首的「第一章」「第 10 话」「序章」「尾声」等常见中文小说章节头',
  },
  {
    id: 'md-heading',
    label: 'Markdown 标题（# / ##）',
    pattern: '^#{1,2}\\s+.+$',
    description: '按 Markdown 一级或二级标题拆分章节',
  },
  {
    id: 'en-chapter',
    label: '英文章节（Chapter / Episode / Part）',
    pattern: '^(?:chapter|episode|part|ep\\.?)\\s*[0-9ivxlcdm]+(?:[\\s:：.\\-—].*)?$',
    description: '匹配行首的 Chapter 1、Episode 02、Part III 等',
  },
  {
    id: 'numeric-heading',
    label: '数字编号（01 / 1. / 2、）',
    pattern: '^[0-9]{1,4}[.、．\\s]+\\S.*$',
    description: '匹配行首的「01 标题」「1. 标题」「2、标题」',
  },
];

export const DEFAULT_CHAPTER_SPLIT_PATTERN = CHAPTER_SPLIT_PRESETS[0]?.pattern ?? '';

export interface SplitChapter {
  /** 从 1 开始的有序章节序号 */
  index: number;
  /** 章节标题（已去除首尾空白及 Markdown # 前缀） */
  title: string;
  /** 规范化后的章节正文（LF 换行） */
  content: string;
  /** 按 countWords 计算的正文字数 */
  wordCount: number;
}

const CORRUPT_DOCX = '无法解析 .docx：文件可能已损坏或不是 Word 文档';
const UNSUPPORTED_ZIP = '无法解析 .docx：不支持的压缩方式';
const DOCX_DOCUMENT_ENTRY = 'word/document.xml';
const DOCX_RELS_ENTRY = 'word/_rels/document.xml.rels';

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_EOCD_BYTES = 22;
const ZIP_CENTRAL_HEADER_BYTES = 46;
const ZIP_LOCAL_HEADER_BYTES = 30;

const UTF8_BOM: readonly number[] = [0xef, 0xbb, 0xbf];
const UTF16_LE_BOM: readonly number[] = [0xff, 0xfe];
const UTF16_BE_BOM: readonly number[] = [0xfe, 0xff];

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index + 1).toLowerCase();
}

/** 从文件名推导默认文章/系列标题：去掉路径前缀与扩展名。 */
export function deriveTitleFromFilename(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').trim();
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.trim() || base || '未命名文章';
}

/** 只按扩展名判断格式：txt / md / docx，其余返回 null。 */
export function documentFormatOf(name: string): DocumentFormat | null {
  const extension = extensionOf(name);
  if (extension === 'txt') return 'txt';
  if (extension === 'md' || extension === 'markdown') return 'md';
  if (extension === 'docx') return 'docx';
  return null;
}

/** 返回中文错误文案；合法返回 null。`.doc` 给单独提示，避免被当成"格式不对"含糊带过。 */
export function validateDocumentFile(file: DocumentFileMeta): string | null {
  const extension = extensionOf(file.name);
  if (extension === 'doc') return '暂不支持旧版 .doc，请用 Word 另存为 .docx 后再导入';
  if (documentFormatOf(file.name) === null) return '请选择 .txt、.md 或 .docx 文件';
  if (file.size <= 0) return '文件为空';
  if (file.size > MAX_DOCUMENT_BYTES) return '文件不能超过 20 MB';
  return null;
}

function startsWithPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

function tryDecode(bytes: Uint8Array, encoding: string, fatal = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    // 未知编码或严格解码失败：交给调用方换下一种编码
    return null;
  }
}

function finishDecoding(text: string, encoding: string): DecodedText {
  // 记事本导出的文本偶尔带 NUL；留着会让渲染与搜索都变怪
  return { text: text.replaceAll('\0', ''), encoding };
}

/**
 * 解码纯文本 / Markdown：BOM 优先，其次严格 UTF-8，再退回 GB18030，最后用宽松 UTF-8 兜底。
 * 返回实际使用的编码，供导入提示告诉用户"按 GBK 解出来了"。
 */
export function decodeText(bytes: Uint8Array): DecodedText {
  if (startsWithPrefix(bytes, UTF8_BOM)) {
    return finishDecoding(new TextDecoder('utf-8').decode(bytes.subarray(3)), 'utf-8');
  }
  if (startsWithPrefix(bytes, UTF16_LE_BOM)) {
    return finishDecoding(new TextDecoder('utf-16le').decode(bytes.subarray(2)), 'utf-16le');
  }
  if (startsWithPrefix(bytes, UTF16_BE_BOM)) {
    return finishDecoding(new TextDecoder('utf-16be').decode(bytes.subarray(2)), 'utf-16be');
  }

  const strictUtf8 = tryDecode(bytes, 'utf-8', true);
  if (strictUtf8 !== null) return finishDecoding(strictUtf8, 'utf-8');

  // 中文 txt 常见 GBK/GB2312，用 GB18030 这个超集兜底
  const gb18030 = tryDecode(bytes, 'gb18030');
  if (gb18030 !== null) return finishDecoding(gb18030, 'gb18030');

  return finishDecoding(new TextDecoder('utf-8').decode(bytes), 'utf-8');
}

/**
 * txt / md → Markdown：统一换行为 LF、去掉行尾空白、连续空行压成一个空行、去掉首尾空行。
 * 保留原有断行——阅读器把段内换行渲染成 <br/>，所以一行的换行不会被合并掉。
 */
export function textToMarkdown(raw: string): ConvertedText {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+$/, '');
    if (trimmed === '') {
      if (current.length > 0) {
        blocks.push(current.join('\n'));
        current = [];
      }
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) blocks.push(current.join('\n'));

  if (blocks.length === 0) return { text: '', paragraphs: 0 };
  return { text: `${blocks.join('\n\n')}\n`, paragraphs: blocks.length };
}

/** 若首条非空行是 Markdown 一级标题 `# 标题`，提取出干净标题作为建议标题。 */
export function extractMarkdownTitle(markdown: string): string | undefined {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const match = /^#[ \t]+(.+?)(?:[ \t]+#+)?$/.exec(trimmed);
    const title = match?.[1]?.trim();
    return title ? title : undefined;
  }
  return undefined;
}

function decodeEntities(text: string): string {
  const pattern = /&(amp|lt|gt|quot|apos|#\d+|#[xX][0-9a-fA-F]+);/g;
  return text.replace(pattern, (match, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return match;
      // 单独的代理项不是合法字符，保持原样
      if (code >= 0xd800 && code <= 0xdfff) return match;
      return String.fromCodePoint(code);
    }
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return match;
    }
  });
}

/** 读 <w:b/> / <w:i/>：没有 w:val 或 w:val 不是 0/false/off 时都算开启 */
function formatFlag(properties: string, tag: 'b' | 'i'): boolean {
  const property = new RegExp(`<w:${tag}\\b([^>]*)>`).exec(properties);
  if (!property) return false;
  const value = /w:val="([^"]*)"/.exec(property[1] ?? '')?.[1];
  if (value === undefined) return true;
  return value !== '0' && value !== 'false' && value !== 'off';
}

/** 一个 run 里的文字：<w:t> 取文本，<w:br/> 变换行、<w:tab/> 变制表符 */
function runText(inner: string): string {
  const tokens = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:br\b[^>]*\/?>|<w:tab\b[^>]*\/?>/g;
  let text = '';
  for (const match of inner.matchAll(tokens)) {
    if (match[1] !== undefined) {
      text += decodeEntities(match[1]);
      continue;
    }
    text += (match[0] ?? '').startsWith('<w:br') ? '\n' : '\t';
  }
  return text;
}

interface Segment {
  text: string;
  bold: boolean;
  italic: boolean;
}

/**
 * 段落内的 run 拼成一行 Markdown：粗体 **、斜体 *，粗体优先（渲染器的行内正则
 * 处理不了 ***粗斜***）。相邻同样式 run 先合并，避免出现 **a****b**。
 */
function runsToMarkdown(body: string): string {
  const segments: Segment[] = [];
  const runs = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;

  for (const match of body.matchAll(runs)) {
    const inner = match[1] ?? '';
    const text = runText(inner);
    if (text === '') continue;
    const properties = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(inner)?.[1] ?? '';
    segments.push({ text, bold: formatFlag(properties, 'b'), italic: formatFlag(properties, 'i') });
  }
  if (segments.length === 0) return '';

  // 去掉段首段尾的空白 run，避免产出 "** 正文 **" 这种把空格包进粗体的结果
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (first) first.text = first.text.replace(/^\s+/, '');
  if (last) last.text = last.text.replace(/\s+$/, '');

  const merged: Segment[] = [];
  for (const segment of segments) {
    const previous = merged[merged.length - 1];
    if (previous && previous.bold === segment.bold && previous.italic === segment.italic) {
      previous.text += segment.text;
      continue;
    }
    merged.push({ ...segment });
  }

  return merged
    .filter((segment) => segment.text !== '')
    .map((segment) => {
      if (segment.bold) return `**${segment.text}**`;
      if (segment.italic) return `*${segment.text}*`;
      return segment.text;
    })
    .join('');
}

/** w:pStyle 是 Heading1..6 或中文 Word 的 "1".."6" 时返回标题级别，否则 0 */
function headingLevel(properties: string): number {
  const style = /<w:pStyle\b[^>]*w:val="([^"]*)"/.exec(properties)?.[1];
  if (!style) return 0;
  const level = /^(?:heading\s*)?([1-6])$/i.exec(style)?.[1];
  if (!level) return 0;
  return Number.parseInt(level, 10);
}

function paragraphToBlock(body: string): string {
  const text = runsToMarkdown(body).trim();
  if (text === '') return '';
  const properties = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(body)?.[1] ?? '';
  const level = headingLevel(properties);
  if (level > 0) return `${'#'.repeat(level)} ${text}`;
  if (/<w:numPr\b/.test(properties)) return `- ${text}`;
  return text;
}

/** 去掉不进入正文的内容：注释、修订删除、域代码、段落属性变更 */
function cleanDocumentXml(xml: string): string {
  return xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g, '')
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:pPrChange\b[^>]*>[\s\S]*?<\/w:pPrChange>/g, '');
}

interface ZipEntry {
  method: number;
  compressedSize: number;
  originalSize: number;
  localOffset: number;
}

function findEndOfCentralDirectory(view: DataView): number {
  for (let offset = view.byteLength - ZIP_EOCD_BYTES; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === ZIP_EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function entryNameAt(view: DataView, start: number, length: number): string {
  const slice = new Uint8Array(view.buffer, view.byteOffset + start, length);
  return new TextDecoder('utf-8').decode(slice);
}

/** 一次性扫描中央目录，返回条目名 → 条目头的映射；ZIP 结构损坏时抛错。 */
function listZipEntries(view: DataView): Map<string, ZipEntry> {
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) throw new Error(CORRUPT_DOCX);

  const entries = new Map<string, ZipEntry>();
  let offset = view.getUint32(eocd + 16, true);
  while (
    offset + ZIP_CENTRAL_HEADER_BYTES <= view.byteLength &&
    view.getUint32(offset, true) === ZIP_CENTRAL_SIGNATURE
  ) {
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const dataStart = offset + ZIP_CENTRAL_HEADER_BYTES;
    if (dataStart + nameLength > view.byteLength) throw new Error(CORRUPT_DOCX);
    const name = entryNameAt(view, dataStart, nameLength);
    entries.set(name, {
      method: view.getUint16(offset + 10, true),
      compressedSize: view.getUint32(offset + 20, true),
      originalSize: view.getUint32(offset + 24, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset = dataStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** 按本地文件头切出条目的压缩字节；不校验 CRC（Word 自己写的数据，坏了会解压失败） */
function readZipEntryRaw(bytes: Uint8Array, view: DataView, entry: ZipEntry): Uint8Array {
  const start = entry.localOffset;
  if (
    start + ZIP_LOCAL_HEADER_BYTES > view.byteLength ||
    view.getUint32(start, true) !== ZIP_LOCAL_SIGNATURE
  ) {
    throw new Error(CORRUPT_DOCX);
  }
  const nameLength = view.getUint16(start + 26, true);
  const extraLength = view.getUint16(start + 28, true);
  const dataStart = start + ZIP_LOCAL_HEADER_BYTES + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > view.byteLength || dataEnd > view.byteLength) throw new Error(CORRUPT_DOCX);
  return bytes.subarray(dataStart, dataEnd);
}

async function inflateRaw(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as unknown as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 按条目记录的压缩方式取出完整字节（存储 / deflate-raw） */
async function readZipBytes(
  bytes: Uint8Array,
  view: DataView,
  entry: ZipEntry,
): Promise<Uint8Array> {
  const raw = readZipEntryRaw(bytes, view, entry);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    try {
      return await inflateRaw(raw);
    } catch (cause) {
      throw new Error(CORRUPT_DOCX, { cause });
    }
  }
  throw new Error(UNSUPPORTED_ZIP);
}

/** 按文件头魔数识别书库支持的图片格式（与 validateDatabase 的 E_IMAGE_FORMAT 保持一致） */
function detectImageExt(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | 'gif' | null {
  if (bytes.byteLength >= 8) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'png';
    }
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'gif';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

function readXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\b${escaped}="([^"]*)"`).exec(attrs);
  return match?.[1] !== undefined ? decodeEntities(match[1]) : undefined;
}

/** 把 `word/_rels/document.xml.rels` 中的 Target 规范化为 ZIP 根相对路径 */
function normalizeDocxTarget(target: string): string | null {
  const cleaned = target.replace(/\\/g, '/').trim();
  if (!cleaned || cleaned.includes('\0')) return null;
  const parts = (cleaned.startsWith('/') ? cleaned.slice(1) : `word/${cleaned}`).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.length > 0 ? resolved.join('/') : null;
}

/** 解析 `word/_rels/document.xml.rels`，返回 rId → ZIP 内路径（仅保留指向本地资源的非外链关系） */
function parseDocxRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  const pattern = /<Relationship\b([^>]*?)\/?>/g;
  for (const match of xml.matchAll(pattern)) {
    const attrs = match[1] ?? '';
    const targetMode = readXmlAttr(attrs, 'TargetMode');
    if (targetMode?.toLowerCase() === 'external') continue;
    const id = readXmlAttr(attrs, 'Id');
    const target = readXmlAttr(attrs, 'Target');
    if (!id || !target) continue;
    const normalized = normalizeDocxTarget(target);
    if (normalized) rels.set(id, normalized);
  }
  return rels;
}

interface DocxImageRef {
  relId: string;
  alt?: string;
}

/** 按正文阅读顺序收集 `word/document.xml` 中的图片关系 ID 与替代说明 */
function collectDocxImageRefs(xml: string): DocxImageRef[] {
  const refs: DocxImageRef[] = [];
  const tokenPattern =
    /<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>|<w:pict\b[^>]*>[\s\S]*?<\/w:pict>|<a:blip\b[^>]*\/?>|<v:imagedata\b[^>]*\/?>/g;
  for (const match of xml.matchAll(tokenPattern)) {
    const block = match[0] ?? '';
    if (block.startsWith('<w:drawing')) {
      const docPr = /<wp:docPr\b([^>]*?)\/?>/.exec(block)?.[1] ?? '';
      const descr = readXmlAttr(docPr, 'descr')?.trim();
      const name = readXmlAttr(docPr, 'name')?.trim();
      const alt = descr || (name && !/^Picture\s+\d+$/i.test(name) ? name : undefined);
      for (const blip of block.matchAll(/<a:blip\b([^>]*?)\/?>/g)) {
        const relId = readXmlAttr(blip[1] ?? '', 'r:embed');
        if (relId) refs.push({ relId, ...(alt ? { alt } : {}) });
      }
      continue;
    }
    if (block.startsWith('<w:pict')) {
      for (const img of block.matchAll(/<v:imagedata\b([^>]*?)\/?>/g)) {
        const attrs = img[1] ?? '';
        const relId = readXmlAttr(attrs, 'r:id');
        const alt = readXmlAttr(attrs, 'o:title')?.trim();
        if (relId) refs.push({ relId, ...(alt ? { alt } : {}) });
      }
      continue;
    }
    if (block.startsWith('<a:blip')) {
      const relId = readXmlAttr(block, 'r:embed');
      if (relId) refs.push({ relId });
      continue;
    }
    const relId = readXmlAttr(block, 'r:id');
    const alt = readXmlAttr(block, 'o:title')?.trim();
    if (relId) refs.push({ relId, ...(alt ? { alt } : {}) });
  }
  return refs;
}

async function extractDocxImages(
  bytes: Uint8Array,
  view: DataView,
  entries: ReadonlyMap<string, ZipEntry>,
  documentXml: string,
): Promise<{ images: ExtractedDocumentImage[]; notices: string[] }> {
  const notices: string[] = [];
  const relsEntry = entries.get(DOCX_RELS_ENTRY);
  const rels = new Map<string, string>();
  if (relsEntry && relsEntry.originalSize <= MAX_DOCX_XML_BYTES) {
    try {
      const relsBytes = await readZipBytes(bytes, view, relsEntry);
      for (const [id, target] of parseDocxRels(new TextDecoder('utf-8').decode(relsBytes))) {
        rels.set(id, target);
      }
    } catch {
      // 关系文件损坏时不阻断正文导入，后续退回扫描 word/media/*
    }
  }

  // 1. 按 document.xml 中的出现顺序收集已引用的图片
  const orderedTargets: Array<{ path: string; alt?: string }> = [];
  const seen = new Set<string>();
  for (const ref of collectDocxImageRefs(documentXml)) {
    const path = rels.get(ref.relId);
    if (!path?.startsWith('word/media/') || seen.has(path)) continue;
    seen.add(path);
    orderedTargets.push({ path, ...(ref.alt ? { alt: ref.alt } : {}) });
  }

  // 2. 补充 rels 里指向 word/media/* 但未在主循环匹配到的图片；若无 rels 则兜底扫描 word/media/*
  const extraPaths: string[] = [];
  if (rels.size > 0) {
    for (const target of rels.values()) {
      if (target.startsWith('word/media/') && !seen.has(target)) {
        seen.add(target);
        extraPaths.push(target);
      }
    }
  } else {
    for (const name of entries.keys()) {
      if (name.startsWith('word/media/') && !name.endsWith('/') && !seen.has(name)) {
        seen.add(name);
        extraPaths.push(name);
      }
    }
  }
  for (const path of sortNaturally(extraPaths, (item) => item)) {
    orderedTargets.push({ path });
  }

  const images: ExtractedDocumentImage[] = [];
  let skippedUnsupported = 0;
  let skippedOversize = 0;
  let truncatedByCount = 0;

  for (const target of orderedTargets) {
    const entry = entries.get(target.path);
    if (!entry) continue;
    if (images.length >= MAX_DOCX_IMAGES) {
      truncatedByCount += 1;
      continue;
    }
    if (entry.originalSize > MAX_DOCUMENT_BYTES) {
      skippedOversize += 1;
      continue;
    }
    let imgBytes: Uint8Array;
    try {
      imgBytes = await readZipBytes(bytes, view, entry);
    } catch {
      continue;
    }
    if (imgBytes.byteLength === 0) continue;
    if (imgBytes.byteLength > MAX_DOCUMENT_BYTES) {
      skippedOversize += 1;
      continue;
    }
    const ext = detectImageExt(imgBytes);
    if (!ext) {
      skippedUnsupported += 1;
      continue;
    }
    images.push({
      name: target.path,
      ext,
      bytes: imgBytes,
      ...(target.alt ? { alt: target.alt } : {}),
    });
  }

  if (skippedUnsupported > 0) {
    notices.push(`已跳过 ${skippedUnsupported} 张不支持格式的内嵌图片（仅支持 PNG/JPG/WebP/GIF）`);
  }
  if (skippedOversize > 0) {
    notices.push(`已跳过 ${skippedOversize} 张超过 20 MB 的内嵌图片`);
  }
  if (truncatedByCount > 0) {
    notices.push(`内嵌图片超过 ${MAX_DOCX_IMAGES} 张，已截取前 ${MAX_DOCX_IMAGES} 张`);
  }

  return { images, notices };
}

/**
 * docx → Markdown + 内嵌图片：每个 <w:p> 一个块，块之间空一行。
 * 表格按阅读顺序摊平成段落（没有 | 表格语法）；同步解析 `word/_rels/document.xml.rels` 与
 * `word/media/*`，按出现顺序返回有效内嵌图片字节列表。
 */
export async function docxToMarkdown(bytes: Uint8Array): Promise<ConvertedDocx> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持解压，无法解析 .docx');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = listZipEntries(view);
  const entry = entries.get(DOCX_DOCUMENT_ENTRY);
  if (!entry) throw new Error('这个 .docx 里没有正文（word/document.xml）');
  if (entry.originalSize > MAX_DOCX_XML_BYTES) throw new Error('文档正文过大（超过 32 MB）');

  const xmlBytes = await readZipBytes(bytes, view, entry);
  if (xmlBytes.byteLength > MAX_DOCX_XML_BYTES) throw new Error('文档正文过大（超过 32 MB）');

  const xml = cleanDocumentXml(new TextDecoder('utf-8').decode(xmlBytes));
  const blocks: string[] = [];
  const paragraphs = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  for (const match of xml.matchAll(paragraphs)) {
    const block = paragraphToBlock(match[1] ?? '');
    if (block !== '') blocks.push(block);
  }

  const { images, notices } = await extractDocxImages(bytes, view, entries, xml);

  if (blocks.length === 0 && images.length === 0) {
    throw new Error('这个 .docx 没有可导入的文字（可能是纯图片文档）');
  }

  const text = blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '';
  return {
    text,
    paragraphs: blocks.length,
    ...(images.length > 0 ? { images } : {}),
    ...(notices.length > 0 ? { notices } : {}),
  };
}

/** 编码名 → 界面提示用的中文标签 */
export function encodingLabel(encoding: string): string {
  switch (encoding) {
    case 'gb18030':
      return 'GB18030（兼容 GBK/GB2312）';
    case 'utf-16le':
      return 'UTF-16 LE';
    case 'utf-16be':
      return 'UTF-16 BE';
    default:
      return encoding.toUpperCase();
  }
}

/**
 * 导入入口：校验 → 读字节 → 解码/解析。
 * 失败一律抛带中文文案的 Error，由界面原样展示。
 */
export async function importDocument(file: ImportableFile): Promise<ImportedDocument> {
  const invalid = validateDocumentFile(file);
  if (invalid !== null) throw new Error(invalid);

  const format = documentFormatOf(file.name);
  if (format === null) throw new Error('请选择 .txt、.md 或 .docx 文件');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) throw new Error('文件为空');
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new Error('文件不能超过 20 MB');

  if (format === 'txt' || format === 'md') {
    const decoded = decodeText(bytes);
    const converted = textToMarkdown(decoded.text);
    if (converted.text === '') {
      throw new Error(`这个 .${format} 没有可导入的文字`);
    }
    const notices =
      decoded.encoding === 'utf-8' ? [] : [`已按 ${encodingLabel(decoded.encoding)} 解码`];
    const suggestedTitle = format === 'md' ? extractMarkdownTitle(converted.text) : undefined;
    return {
      ...converted,
      format,
      bytes: bytes.byteLength,
      notices,
      ...(suggestedTitle ? { suggestedTitle } : {}),
    };
  }

  const converted = await docxToMarkdown(bytes);
  return {
    text: converted.text,
    paragraphs: converted.paragraphs,
    format,
    bytes: bytes.byteLength,
    notices: converted.notices ?? [],
    ...(converted.images ? { images: converted.images } : {}),
  };
}

// ---------------------------------------------------------------------------
// 自然数排序（用于多文件批量导入按文件名自动排章）
// ---------------------------------------------------------------------------

const CN_DIGIT: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
};

/** 解析常见中文序号（如「一」「十二」「二十三」「一百零五」），无法解析返回 null。 */
function parseChineseNumber(raw: string): number | null {
  if (!raw) return null;
  // 纯按位写法（如「一零二」「二三」）
  if (!/[十百千]/.test(raw)) {
    let value = 0;
    for (const ch of raw) {
      const digit = CN_DIGIT[ch];
      if (digit === undefined) return null;
      value = value * 10 + digit;
    }
    return value;
  }

  let total = 0;
  let current: number | null = null;
  for (const ch of raw) {
    const digit = CN_DIGIT[ch];
    if (digit !== undefined) {
      current = digit;
      continue;
    }
    const unit = CN_UNIT[ch];
    if (unit !== undefined) {
      total += (current === null ? 1 : current) * unit;
      current = null;
      continue;
    }
    return null;
  }
  if (current !== null) total += current;
  return total;
}

/** 将章节语境下的中文序号（如「第二话」「第十章」）转为阿拉伯数字便于自然排序。 */
function normalizeChineseOrdinals(input: string): string {
  const step1 = input.replace(/第([零〇一二两三四五六七八九十百千]+)/g, (match, digits: string) => {
    const num = parseChineseNumber(digits);
    return num === null ? match : `第${num}`;
  });
  return step1.replace(
    /(^|[\s_\-—·(（【[])([零〇一二两三四五六七八九十百千]+)(?=[章话节回篇卷集部])/g,
    (match, prefix: string, digits: string) => {
      const num = parseChineseNumber(digits);
      return num === null ? match : `${prefix}${num}`;
    },
  );
}

/**
 * 自然数比较器：
 * - 阿拉伯数字段按数值比较（「第 2 话」排在「第 10 话」前，「ch2.md」排在「ch10.md」前）；
 * - 章节语境的中文数字序号也按数值比较（「第二章」排在「第十章」前）；
 * - 非数字段按中文 locale 忽略大小写比较，最终以原串兜底确保严格全序。
 */
export function naturalCompare(a: string, b: string): number {
  if (a === b) return 0;
  const left = normalizeChineseOrdinals(a).match(/\d+|\D+/g) ?? [];
  const right = normalizeChineseOrdinals(b).match(/\d+|\D+/g) ?? [];
  const limit = Math.min(left.length, right.length);

  for (let i = 0; i < limit; i += 1) {
    const l = left[i] ?? '';
    const r = right[i] ?? '';
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) {
      const lVal = BigInt(l);
      const rVal = BigInt(r);
      if (lVal < rVal) return -1;
      if (lVal > rVal) return 1;
      continue;
    }
    const diff = l.localeCompare(r, 'zh-Hans-CN', { sensitivity: 'base' });
    if (diff !== 0) return diff;
  }

  if (left.length !== right.length) return left.length - right.length;
  return a.localeCompare(b, 'zh-Hans-CN');
}

/** 不修改原数组，按给定键做自然数排序。 */
export function sortNaturally<T>(items: readonly T[], getKey: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index, key: getKey(item) }))
    .sort((a, b) => naturalCompare(a.key, b.key) || a.index - b.index)
    .map(({ item }) => item);
}

// ---------------------------------------------------------------------------
// 长文本自动拆章
// ---------------------------------------------------------------------------

function compileChapterPattern(pattern?: string | RegExp): RegExp {
  if (pattern instanceof RegExp) {
    const flags = pattern.flags.replace(/[gy]/g, '');
    return new RegExp(pattern.source, flags);
  }
  const source = (pattern ?? '').trim() || DEFAULT_CHAPTER_SPLIT_PATTERN;
  try {
    return new RegExp(source, 'i');
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`章节拆分正则表达式无效：${detail}`, { cause });
  }
}

function cleanChapterHeading(line: string): string {
  const trimmed = line.trim();
  const md = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?$/.exec(trimmed);
  return (md?.[1] ?? trimmed).trim();
}

/**
 * 按预设或自定义正则将长文本拆分为有序章节列表（含标题、规范化正文与字数预览）。
 *
 * 规则：
 * - 逐行扫描，行首命中正则的非空行视为新章节起点（避免正文句中出现「第一章」时误拆）；
 * - 首个章节标题之前若存在非空导语/楔子，保留为首章（若首行为 `# 标题` 则沿用，否则标为「序言」）；
 * - 若全文未命中任何章节标题，则整篇作为单个章节返回；
 * - 若传入的正则语法非法，抛出带中文说明的 Error。
 */
export function splitTextIntoChapters(rawText: string, pattern?: string | RegExp): SplitChapter[] {
  const regex = compileChapterPattern(pattern);
  const normalizedRaw = rawText.replace(/\r\n?/g, '\n');
  if (normalizedRaw.trim() === '') return [];

  const lines = normalizedRaw.split('\n');
  const rawChapters: Array<{ title: string; bodyLines: string[] }> = [];
  let prefaceLines: string[] = [];
  let current: { title: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed !== '') {
      const match = regex.exec(trimmed);
      if (match && match.index === 0) {
        if (current) {
          rawChapters.push(current);
        } else if (prefaceLines.some((item) => item.trim() !== '')) {
          const prefaceText = textToMarkdown(prefaceLines.join('\n')).text;
          rawChapters.push({
            title: extractMarkdownTitle(prefaceText) ?? '序言',
            bodyLines: prefaceLines,
          });
          prefaceLines = [];
        }
        current = { title: cleanChapterHeading(trimmed), bodyLines: [] };
        continue;
      }
    }

    if (current) {
      current.bodyLines.push(line);
    } else {
      prefaceLines.push(line);
    }
  }

  if (current) {
    rawChapters.push(current);
  } else if (rawChapters.length === 0) {
    const full = textToMarkdown(normalizedRaw).text;
    if (!full) return [];
    return [
      {
        index: 1,
        title: extractMarkdownTitle(full) ?? '正文',
        content: full,
        wordCount: countWords(full),
      },
    ];
  }

  return rawChapters.map((chapter, idx) => {
    const content = textToMarkdown(chapter.bodyLines.join('\n')).text;
    return {
      index: idx + 1,
      title: chapter.title || `第 ${idx + 1} 章`,
      content,
      wordCount: countWords(content),
    };
  });
}
