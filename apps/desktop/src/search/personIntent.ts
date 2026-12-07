import type { PersonRole } from '@tpr/core';

/**
 * 作者/译者名字链接带上的导航状态（design §11.7）：
 * 只用于搜索页本地把筛选切到对应角色，不写进 URL，刷新后自然消失。
 */
export interface PersonSearchIntent {
  readonly source: 'person';
  readonly personId: string;
  readonly personName: string;
  readonly role: PersonRole;
  readonly query: string;
}

/** 人物链接的状态：查询就是人物名，与标签链接保持同一种「查询 + 导航状态」形状。 */
export function personSearchState(
  person: { id: string; name: string },
  role: PersonRole,
): { search: PersonSearchIntent } {
  return {
    search: {
      source: 'person',
      personId: person.id,
      personName: person.name,
      role,
      query: person.name,
    },
  };
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 解析历史状态里的人物意图；畸形状态一律当作没有意图。 */
export function readPersonIntent(state: unknown): PersonSearchIntent | null {
  if (typeof state !== 'object' || state === null) return null;
  const search = (state as { search?: unknown }).search;
  if (typeof search !== 'object' || search === null) return null;
  const { source, personId, personName, role, query } = search as {
    source?: unknown;
    personId?: unknown;
    personName?: unknown;
    role?: unknown;
    query?: unknown;
  };
  if (source !== 'person') return null;
  if (!nonEmpty(personId) || !nonEmpty(personName) || !nonEmpty(query)) return null;
  if (role !== 'author' && role !== 'translator') return null;
  return { source: 'person', personId, personName, role, query };
}
