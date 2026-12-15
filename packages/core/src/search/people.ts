/**
 * 人物检索（design §11.7）：把作者/译者名字解析成实体，供搜索服务按人物过滤作品。
 *
 * 只认完整名字或别名：搜索「麻枝准」能命中作者，搜索「麻枝」不会自动当成人物，
 * 除非作者/译者筛选没有精确结果时启用 contains 回退。引号短语与 #标签不参与。
 */
import { normalizeName } from '@tpr/schema';
import type { DBSnapshot } from '../db/snapshot.js';
import { parseQuery } from './parse-query.js';

export type PersonRole = 'author' | 'translator';

export interface PersonMatch {
  id: string;
  name: string;
  aliases: readonly string[];
  /** 该人物在库里实际出现过的角色（可能同时是作者和译者）。 */
  roles: PersonRole[];
}

export interface SearchPersonRef {
  id: string;
  name: string;
  role: PersonRole;
}

export interface PeopleFilter {
  ids: readonly string[];
  role: PersonRole | 'any';
}

type Author = DBSnapshot['authors'][number];

function normalizedNames(author: Author): string[] {
  return [author.canonicalName, ...author.aliases]
    .map((name) => normalizeName(name))
    .filter((name) => name.length > 0);
}

function collectRoles(snapshot: DBSnapshot): Map<string, Set<PersonRole>> {
  const roles = new Map<string, Set<PersonRole>>();
  const add = (ids: readonly string[], role: PersonRole) => {
    for (const id of ids) {
      let set = roles.get(id);
      if (!set) {
        set = new Set<PersonRole>();
        roles.set(id, set);
      }
      set.add(role);
    }
  };
  for (const article of snapshot.articles) {
    add(article.authorIds, 'author');
    add(article.translatorIds, 'translator');
  }
  for (const series of snapshot.series) {
    add(series.authorIds, 'author');
    add(series.translatorIds, 'translator');
  }
  return roles;
}

function orderedRoles(roles: Set<PersonRole> | undefined): PersonRole[] {
  if (!roles) return [];
  const out: PersonRole[] = [];
  if (roles.has('author')) out.push('author');
  if (roles.has('translator')) out.push('translator');
  return out;
}

function candidates(terms: readonly string[], mode: 'exact' | 'contains'): string[] {
  const base = terms.map((term) => term.trim()).filter((term) => term.length > 0);
  const values = mode === 'exact' ? [...base, base.join(''), base.join(' ')] : base;
  return [...new Set(values.map(normalizeName).filter((value) => value.length > 0))];
}

export interface ResolvePeopleOptions {
  /** exact：名字/别名全等；contains：每个关键词都是名字/别名的子串（仅用于筛选回退）。 */
  match?: 'exact' | 'contains';
}

interface PeopleIndexEntry {
  author: Author;
  names: readonly string[];
  roles: PersonRole[];
}

const peopleIndexCache = new WeakMap<DBSnapshot, readonly PeopleIndexEntry[]>();

function getPeopleIndex(snapshot: DBSnapshot): readonly PeopleIndexEntry[] {
  const cached = peopleIndexCache.get(snapshot);
  if (cached) return cached;

  const roles = collectRoles(snapshot);
  const entries: PeopleIndexEntry[] = snapshot.authors.map((author) => ({
    author,
    names: normalizedNames(author),
    roles: orderedRoles(roles.get(author.id)),
  }));
  peopleIndexCache.set(snapshot, entries);
  return entries;
}

/**
 * 从查询串解析人物。同名不同 id 的实体都会返回，由调用方按角色与作品关系再筛选。
 * 结果按名字（中文排序）稳定排序，便于横幅与 chip 顺序稳定。
 */
export function resolvePeopleByName(
  snapshot: DBSnapshot,
  text: string,
  opts: ResolvePeopleOptions = {},
): PersonMatch[] {
  const parsed = parseQuery(text);
  const mode = opts.match ?? 'exact';
  const lookup = candidates(parsed.terms, mode);
  if (lookup.length === 0) return [];

  const entries = getPeopleIndex(snapshot);
  const matched: PersonMatch[] = [];
  for (const { author, names, roles } of entries) {
    const hit =
      mode === 'exact'
        ? names.some((name) => lookup.includes(name))
        : names.some((name) => lookup.every((candidate) => name.includes(candidate)));
    if (!hit) continue;
    matched.push({
      id: author.id,
      name: author.canonicalName,
      aliases: author.aliases,
      roles: [...roles],
    });
  }
  matched.sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
  return matched;
}
