/**
 * 受控 Markdown 解析器（纯 TS，无 DOM，绝不解析或注入原始 HTML）。
 *
 * 支持块级：标题、代码块、引用、有序/无序列表、分割线、独立本地插图、脚注定义、段落。
 * 支持行内：行内代码、粗斜体 ***、粗体 **、斜体 *、删除线 ~~、注音 {汉字|假名} / ｜汉字《假名》、
 * 脚注引用 [^id]、本地插图 ![配文](tpr-image://<id>)、安全链接 [label](url)。
 */

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'boldItalic'; children: InlineToken[] }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'strike'; children: InlineToken[] }
  | { kind: 'ruby'; base: string; ruby: string }
  | { kind: 'footnoteRef'; id: string }
  | { kind: 'image'; imageId: string; alt: string }
  | { kind: 'link'; label: string; url: string };

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'rule' }
  | { kind: 'image'; imageId: string; alt: string }
  | { kind: 'paragraph'; lines: string[] };

export interface MarkdownFootnote {
  id: string;
  number: number;
  text: string;
}

export interface MarkdownDocument {
  blocks: MarkdownBlock[];
  footnotes: MarkdownFootnote[];
  /** id -> 1-based 显示序号 */
  footnoteNumbers: ReadonlyMap<string, number>;
  /** 正文中按出现顺序去重后的 tpr-image://<id> 列表 */
  inlineImageIds: string[];
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

const STANDALONE_TPR_IMAGE_RE = /^!\[([^\]]*)\]\(tpr-image:\/\/([^\s)]+)\)$/;
const FOOTNOTE_DEF_RE = /^\[\^([^\s\]]+)\]:\s*(.*)$/;
const INLINE_RE =
  /(`[^`]+`)|(!\[([^\]]*)\]\(tpr-image:\/\/([^\s)]+)\))|(\*\*\*[^*\n]+?\*\*\*)|(\*\*[^*\n]+?\*\*)|(~~[^~\n]+?~~)|(\*[^*\n]+?\*)|(\{([^|{}\n]+)\|([^|{}\n]+)\})|([|｜]([^《》\n|｜]+)《([^《》\n]+)》)|(\[\^([^\s\]]+)\])|(\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\))/g;

const SAFE_LINK_SCHEME_RE = /^(https?:|mailto:|#)/i;

export function isSafeMarkdownUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed === '') return false;
  if (SAFE_LINK_SCHEME_RE.test(trimmed)) return true;
  // 允许不含协议头的相对路径，拒绝 javascript:/data:/vbscript: 等协议
  return !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
}

export function parseInlineTokens(text: string, depth = 0): InlineToken[] {
  if (text === '') return [];
  const tokens: InlineToken[] = [];
  let last = 0;

  for (const match of text.matchAll(INLINE_RE)) {
    const start = match.index ?? 0;
    if (start > last) {
      tokens.push({ kind: 'text', text: text.slice(last, start) });
    }
    const raw = match[0];

    if (match[1] !== undefined) {
      tokens.push({ kind: 'code', text: raw.slice(1, -1) });
    } else if (match[2] !== undefined) {
      tokens.push({
        kind: 'image',
        alt: (match[3] ?? '').trim(),
        imageId: (match[4] ?? '').trim(),
      });
    } else if (match[5] !== undefined) {
      const inner = raw.slice(3, -3);
      tokens.push({
        kind: 'boldItalic',
        children: depth < 4 ? parseInlineTokens(inner, depth + 1) : [{ kind: 'text', text: inner }],
      });
    } else if (match[6] !== undefined) {
      const inner = raw.slice(2, -2);
      tokens.push({
        kind: 'bold',
        children: depth < 4 ? parseInlineTokens(inner, depth + 1) : [{ kind: 'text', text: inner }],
      });
    } else if (match[7] !== undefined) {
      const inner = raw.slice(2, -2);
      tokens.push({
        kind: 'strike',
        children: depth < 4 ? parseInlineTokens(inner, depth + 1) : [{ kind: 'text', text: inner }],
      });
    } else if (match[8] !== undefined) {
      const inner = raw.slice(1, -1);
      tokens.push({
        kind: 'italic',
        children: depth < 4 ? parseInlineTokens(inner, depth + 1) : [{ kind: 'text', text: inner }],
      });
    } else if (match[9] !== undefined) {
      tokens.push({
        kind: 'ruby',
        base: match[10] ?? '',
        ruby: match[11] ?? '',
      });
    } else if (match[12] !== undefined) {
      tokens.push({
        kind: 'ruby',
        base: match[13] ?? '',
        ruby: match[14] ?? '',
      });
    } else if (match[15] !== undefined) {
      tokens.push({
        kind: 'footnoteRef',
        id: match[16] ?? '',
      });
    } else if (match[17] !== undefined) {
      const label = match[18] ?? raw;
      const url = (match[19] ?? '').trim();
      if (isSafeMarkdownUrl(url)) {
        tokens.push({ kind: 'link', label, url });
      } else {
        tokens.push({ kind: 'text', text: label });
      }
    }

    last = start + raw.length;
  }

  if (last < text.length) {
    tokens.push({ kind: 'text', text: text.slice(last) });
  }
  return tokens;
}

function collectRefsAndImages(
  tokens: readonly InlineToken[],
  refOrder: string[],
  refSeen: Set<string>,
  imageIds: string[],
  imageSeen: Set<string>,
): void {
  for (const token of tokens) {
    switch (token.kind) {
      case 'footnoteRef':
        if (!refSeen.has(token.id)) {
          refSeen.add(token.id);
          refOrder.push(token.id);
        }
        break;
      case 'image':
        if (token.imageId !== '' && !imageSeen.has(token.imageId)) {
          imageSeen.add(token.imageId);
          imageIds.push(token.imageId);
        }
        break;
      case 'bold':
      case 'italic':
      case 'boldItalic':
      case 'strike':
        collectRefsAndImages(token.children, refOrder, refSeen, imageIds, imageSeen);
        break;
      default:
        break;
    }
  }
}

export interface ParseMarkdownOptions {
  /** 是否把单换行分隔的非空行各自解析为独立段落（适配中文小说排版与段首缩进） */
  singleLineBreakParagraphs?: boolean | undefined;
}

export function parseMarkdownDocument(
  source: string,
  options?: ParseMarkdownOptions,
): MarkdownDocument {
  const splitSingleLine = options?.singleLineBreakParagraphs === true;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  const footnoteDefs = new Map<string, string>();
  const footnoteDefOrder: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed === '') {
      i += 1;
      continue;
    }

    const fence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fence) {
      const marker = fence[1] ?? '```';
      const lang = (fence[2] ?? '').trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i] ?? '';
        if (current.trim().startsWith(marker)) {
          i += 1;
          break;
        }
        body.push(current);
        i += 1;
      }
      blocks.push({ kind: 'code', lang, text: body.join('\n') });
      continue;
    }

    const fnDef = FOOTNOTE_DEF_RE.exec(trimmed);
    if (fnDef) {
      const id = fnDef[1] ?? '';
      const parts: string[] = [fnDef[2] ?? ''];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? '';
        if (/^(?: {2,}|\t)\S/.test(nextLine)) {
          parts.push(nextLine.trim());
          i += 1;
        } else {
          break;
        }
      }
      if (id !== '' && !footnoteDefs.has(id)) {
        footnoteDefs.set(id, parts.join(' ').trim());
        footnoteDefOrder.push(id);
      }
      continue;
    }

    const standaloneImg = STANDALONE_TPR_IMAGE_RE.exec(trimmed);
    if (standaloneImg) {
      blocks.push({
        kind: 'image',
        alt: (standaloneImg[1] ?? '').trim(),
        imageId: (standaloneImg[2] ?? '').trim(),
      });
      i += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'rule' });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim();
        if (!current.startsWith('>')) break;
        quote.push(current.replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', lines: quote });
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const items: string[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim();
        const match = ordered ? /^\d+[.)]\s+(.*)$/.exec(current) : /^[-*+]\s+(.*)$/.exec(current);
        if (!match) break;
        items.push(match[1] ?? '');
        i += 1;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? '';
      const currentTrimmed = current.trim();
      if (
        currentTrimmed === '' ||
        /^(#{1,6})\s+/.test(currentTrimmed) ||
        /^(`{3,}|~{3,})/.test(currentTrimmed) ||
        FOOTNOTE_DEF_RE.test(currentTrimmed) ||
        STANDALONE_TPR_IMAGE_RE.test(currentTrimmed) ||
        currentTrimmed.startsWith('>') ||
        /^[-*+]\s+/.test(currentTrimmed) ||
        /^\d+[.)]\s+/.test(currentTrimmed) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(currentTrimmed)
      ) {
        break;
      }
      paragraph.push(currentTrimmed);
      i += 1;
      if (splitSingleLine) break;
    }
    blocks.push({ kind: 'paragraph', lines: paragraph });
  }

  const refOrder: string[] = [];
  const refSeen = new Set<string>();
  const inlineImageIds: string[] = [];
  const imageSeen = new Set<string>();

  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
        collectRefsAndImages(
          parseInlineTokens(block.text),
          refOrder,
          refSeen,
          inlineImageIds,
          imageSeen,
        );
        break;
      case 'quote':
        for (const line of block.lines) {
          collectRefsAndImages(
            parseInlineTokens(line),
            refOrder,
            refSeen,
            inlineImageIds,
            imageSeen,
          );
        }
        break;
      case 'list':
        for (const item of block.items) {
          collectRefsAndImages(
            parseInlineTokens(item),
            refOrder,
            refSeen,
            inlineImageIds,
            imageSeen,
          );
        }
        break;
      case 'paragraph':
        for (const line of block.lines) {
          collectRefsAndImages(
            parseInlineTokens(line),
            refOrder,
            refSeen,
            inlineImageIds,
            imageSeen,
          );
        }
        break;
      case 'image':
        if (block.imageId !== '' && !imageSeen.has(block.imageId)) {
          imageSeen.add(block.imageId);
          inlineImageIds.push(block.imageId);
        }
        break;
      default:
        break;
    }
  }

  // 按引用顺序为已定义脚注编号，再补齐未被引用的已定义脚注
  const orderedIds: string[] = [];
  const included = new Set<string>();
  for (const id of refOrder) {
    if (footnoteDefs.has(id) && !included.has(id)) {
      included.add(id);
      orderedIds.push(id);
    }
  }
  for (const id of footnoteDefOrder) {
    if (!included.has(id)) {
      included.add(id);
      orderedIds.push(id);
    }
  }

  const footnoteNumbers = new Map<string, number>();
  const footnotes: MarkdownFootnote[] = orderedIds.map((id, idx) => {
    const number = idx + 1;
    footnoteNumbers.set(id, number);
    return {
      id,
      number,
      text: footnoteDefs.get(id) ?? '',
    };
  });

  return { blocks, footnotes, footnoteNumbers, inlineImageIds };
}

/** 大小写不敏感的纯字面量检索切分（用于文内查找高亮）。 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const needle = query.trim();
  if (needle === '' || text === '') {
    return text === '' ? [] : [{ text, match: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const found = lowerText.indexOf(lowerNeedle, cursor);
    if (found === -1) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (found > cursor) {
      segments.push({ text: text.slice(cursor, found), match: false });
    }
    segments.push({ text: text.slice(found, found + needle.length), match: true });
    cursor = found + needle.length;
  }

  return segments;
}
