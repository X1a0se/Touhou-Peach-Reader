import type { FilterKind } from '@tpr/core';

/**
 * 标签链接带上的导航状态（design §11.7 的补充）：
 * 只用于在搜索页本地确认「这次结果正是刚才点的标签带来的」，
 * 不写进 URL、不冒充搜索参数，刷新后自然消失。
 */
export interface TagSearchIntent {
  readonly source: 'tag';
  readonly tagId: string;
  readonly tagName: string;
  readonly query: string;
}

/** 本次成功结果对应的请求身份：序号 + 提交时的规范查询与筛选快照。 */
export interface SearchRequestIdentity {
  readonly seq: number;
  readonly query: string;
  readonly filter: FilterKind;
  readonly tags: readonly string[];
}

export type TagAckKind = 'zero' | 'results';

export interface TagAck {
  /** 一次意图只产出一次回执；同一次导航内不会重复。 */
  readonly key: string;
  readonly kind: TagAckKind;
  readonly total: number;
}

/** 查询比较只看去空白后的文本，避免首尾空格造成「同一查询」误判。 */
export function canonicalQuery(value: string): string {
  return value.trim();
}

/** 标签链接的状态：与 `to` 上的查询保持同一来源（标签名称）。 */
export function tagSearchState(tag: { id: string; name: string }): { search: TagSearchIntent } {
  return {
    search: { source: 'tag', tagId: tag.id, tagName: tag.name, query: tag.name },
  };
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 解析历史状态里的标签意图；畸形状态一律当作没有意图。 */
export function readTagIntent(state: unknown): TagSearchIntent | null {
  if (typeof state !== 'object' || state === null) return null;
  const search = (state as { search?: unknown }).search;
  if (typeof search !== 'object' || search === null) return null;
  const { source, tagId, tagName, query } = search as {
    source?: unknown;
    tagId?: unknown;
    tagName?: unknown;
    query?: unknown;
  };
  if (source !== 'tag' || !nonEmpty(tagId) || !nonEmpty(tagName) || !nonEmpty(query)) return null;
  return { source: 'tag', tagId, tagName, query };
}

export interface TagAckInput {
  intent: TagSearchIntent | null;
  /** React Router 的导航类型：只有站内 PUSH 才算新意图。 */
  navigationType: string;
  locationKey: string;
  /** 规范化后的当前地址，用来识别「同一查询原地再点一次」。 */
  path: string;
  /** 上一次导航的规范化地址；首次挂载为 null。 */
  previousPath: string | null;
  /** 已经消费过的回执键，用来保证同一意图只播一次。 */
  consumedKey: string | null;
  status: string;
  request: SearchRequestIdentity | null;
  total: number;
}

/**
 * 判断当前结果是否该给刚点的标签一次确认：
 * 标签意图 + 本次 PUSH + 结果已提交且请求身份与预期查询、默认筛选一致 + 尚未消费。
 * 手工改关键词、切筛选、勾选屏蔽标签或离页后，身份不再匹配，意图自然作废。
 */
export function resolveTagAck(input: TagAckInput): TagAck | null {
  const {
    intent,
    navigationType,
    locationKey,
    path,
    previousPath,
    consumedKey,
    status,
    request,
    total,
  } = input;
  if (intent === null) return null;
  if (navigationType !== 'PUSH') return null;
  if (locationKey.length === 0) return null;
  if (previousPath !== null && previousPath === path) return null;
  if (consumedKey !== null && consumedKey.startsWith(`${locationKey}:`)) return null;
  if (status !== 'done' || request === null) return null;
  if (request.filter !== 'all' || request.tags.length > 0) return null;
  if (canonicalQuery(request.query) !== canonicalQuery(intent.query)) return null;
  return {
    key: `${locationKey}:${request.seq}`,
    kind: total === 0 ? 'zero' : 'results',
    total,
  };
}
