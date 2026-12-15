/**
 * 中文分词（design §11.2）。
 *
 * FlexSearch 默认按空白切词，中文整句会变成一个 token。这里先用自己的分词器把文本
 * 规整成"空格分隔的检索词串"，索引与查询走同一个函数，保证 token 对齐。
 *
 * 注意：`Intl.Segmenter` 会把「雾雨魔理沙」切成「雾/雨/魔/理沙」，不能只依赖它。
 * 所以 CJK 连续串自己按"整串 + 全部二元组"处理，拉丁串才交给 Segmenter 切词。
 */

const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/gu;
const SEPARATOR = /[\s\u3000，。！？、；：""''（）《》【】〈〉…—·!?.,;:()[\]{}"'`|/\\]+/u;
const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

let cachedSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  cachedSegmenter =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      : null;
  return cachedSegmenter;
}

export function isCjk(text: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/u.test(text);
}

function addNonCjkWords(text: string, out: Set<string>): void {
  // 中文正文里的标点、空白和换行占绝大多数非 CJK 片段，跳过可避免大量无效分词调用。
  if (!text || !HAS_WORD_CHAR.test(text)) return;
  const segmenter = getWordSegmenter();
  if (segmenter) {
    for (const { segment, isWordLike } of segmenter.segment(text)) {
      if (!isWordLike) continue;
      const trimmed = segment.trim();
      if (trimmed) out.add(trimmed);
    }
    return;
  }
  for (const part of text.split(SEPARATOR)) {
    if (part) out.add(part);
  }
}

/**
 * 中文：整串 + 全部二元组（未登录词也能命中）；拉丁/数字：整词。
 * 结果去重、保序。
 */
export function tokenizeZh(input: string): string[] {
  const text = input.normalize('NFKC').toLowerCase();
  if (!text.trim()) return [];

  const seen = new Set<string>();
  let cursor = 0;
  for (const match of text.matchAll(CJK_RUN)) {
    const at = match.index ?? 0;
    if (at > cursor) addNonCjkWords(text.slice(cursor, at), seen);
    const run = match[0];
    seen.add(run);
    for (let i = 0; i + 1 < run.length; i++) seen.add(run.slice(i, i + 2));
    cursor = at + run.length;
  }
  if (cursor < text.length) addNonCjkWords(text.slice(cursor), seen);
  return [...seen];
}

export function toIndexText(input: string): string {
  return tokenizeZh(input).join(' ');
}

/** 只保留长度 2 的 CJK 二元组（第二段放宽召回用） */
export function bigramsOnly(tokens: readonly string[]): string[] {
  return tokens.filter((token) => token.length === 2 && isCjk(token));
}
