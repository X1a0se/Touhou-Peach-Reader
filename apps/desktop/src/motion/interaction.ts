/** 站内导航的入场变体：普通上浮、上一章从左侧、下一章从右侧。 */
export type EntryVariant = 'rise' | 'chapter-prev' | 'chapter-next';

/** 一次可以播放的局部入场：key 用来去重，variant 决定位移方向。 */
export interface LocalEnter {
  key: string;
  variant: EntryVariant;
}

export type EntryKind = 'article' | 'series';

/** React Router 的导航类型子集，便于单测直接构造。 */
export type EntryNavigationType = 'POP' | 'PUSH' | 'REPLACE' | string;

export interface EntryMotionInput {
  /** useNavigationType() 的返回值：初始加载与历史返回都是 POP。 */
  navigationType: EntryNavigationType;
  kind: EntryKind;
  targetId: string;
  /** 本次导航的 location.key。 */
  locationKey: string;
  /** 规范化后的当前路径（含查询串）。 */
  path: string;
  /** 上一次提交的路径；首次挂载为 null。 */
  previousPath: string | null;
  /** location.state，可能来自章节导航链接。 */
  state: unknown;
  /** 应用「减少动效」开关或系统偏好任一命中。 */
  reduced: boolean;
  /** 目标确实存在；加载中、找不到文章等占位不播。 */
  available: boolean;
}

export interface ChapterIntent {
  motion: { kind: 'chapter-prev' | 'chapter-next'; articleId: string };
}

/** 章节导航链接携带的意图；目标文章 ID 必须与真正打开的正文一致才会生效。 */
export function chapterIntent(
  kind: 'chapter-prev' | 'chapter-next',
  articleId: string,
): ChapterIntent {
  return { motion: { kind, articleId } };
}

/** 规范路径：忽略结尾斜杠与空查询串，避免同一目的地被当成新目标。 */
export function canonicalPath(pathname: string, search = ''): string {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return search === '' || search === '?' ? trimmed : trimmed + search;
}

function readChapterIntent(
  state: unknown,
): { kind: 'chapter-prev' | 'chapter-next'; articleId: string } | null {
  if (typeof state !== 'object' || state === null) return null;
  const motion = (state as { motion?: unknown }).motion;
  if (typeof motion !== 'object' || motion === null) return null;
  const { kind, articleId } = motion as { kind?: unknown; articleId?: unknown };
  if (kind !== 'chapter-prev' && kind !== 'chapter-next') return null;
  if (typeof articleId !== 'string' || articleId === '') return null;
  return { kind, articleId };
}

/**
 * 判断这次导航要不要播一次局部入场。
 * 只有站内 PUSH 到确实存在的目标才播放；初始加载、历史返回、替换、回到同一目的地、
 * 错误或加载占位一律不播，避免刷新、收藏、切标签时重播。
 */
export function resolveEntryMotion(input: EntryMotionInput): LocalEnter | null {
  if (input.reduced || !input.available) return null;
  if (input.navigationType !== 'PUSH') return null;
  if (input.targetId === '') return null;
  if (input.previousPath !== null && input.previousPath === input.path) return null;

  return {
    key: `${input.locationKey}:${input.kind}:${input.targetId}`,
    variant: variantFor(input),
  };
}

function variantFor(input: EntryMotionInput): EntryVariant {
  if (input.kind !== 'article') return 'rise';
  const intent = readChapterIntent(input.state);
  if (intent !== null && intent.articleId === input.targetId) return intent.kind;
  return 'rise';
}
