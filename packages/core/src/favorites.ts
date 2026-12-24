/**
 * 收藏夹（Goal 7 + 自定义书单/分组）：落在用户态文件 `user/{databaseId}.json`，
 * 不进数据库包、不参与导出。
 * 目标消失时**保留 id 并标记 stale**，由 UI 显示"已失效"（design §9.1）。
 */
import type { Platform } from '@tpr/platform';
import type { DBSnapshot } from './db/snapshot.js';
import { hasR18PlotTag, resolveTags, type TagRef } from './db/view.js';
import { userPath } from './db/workspace.js';

export type FavoriteKind = 'article' | 'series';

export interface FavoritesState {
  articles: string[];
  series: string[];
}

export interface FavoriteGroup {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  articles: string[];
  series: string[];
}

export interface FavoritesBackupData {
  articles: string[];
  series: string[];
  groups: FavoriteGroup[];
}

export interface FavoriteEntry {
  kind: FavoriteKind;
  id: string;
  title: string;
  summary: string;
  /** 角色 + 情节标签；失效条目为空数组 */
  tags: TagRef[];
  /** 情节标签里是否含 R18；失效条目为 false */
  r18: boolean;
  /** 失效条目没有可跳转路由 */
  to: string | null;
  stale: boolean;
  /** 归属的自定义分组 ID 列表（保序） */
  groupIds: string[];
}

export interface Favorites {
  /** 每次从磁盘载入或写入都 +1，React 侧据此重渲染。 */
  readonly revision: number;
  state(): FavoritesState;
  /** 从磁盘读当前库的收藏；没有文件时得到空状态。 */
  load(): Promise<FavoritesState>;
  isFavorite(kind: FavoriteKind, id: string): boolean;
  /** 返回操作后的状态：true=已收藏，false=已取消。 */
  toggle(kind: FavoriteKind, id: string): Promise<boolean>;
  remove(kind: FavoriteKind, id: string): Promise<void>;
  /** 把 id 解析成可渲染条目；目标已不存在时 stale=true。 */
  list(snapshot: DBSnapshot | null): { articles: FavoriteEntry[]; series: FavoriteEntry[] };
  /** 返回所有自定义分组的浅拷贝。 */
  groups(): FavoriteGroup[];
  /** 返回某收藏条目所属的自定义分组 ID 列表。 */
  groupsOf(kind: FavoriteKind, id: string): string[];
  /** 新建自定义分组（去重校验名称，返回创建后的分组）。 */
  createGroup(name: string): Promise<FavoriteGroup>;
  /** 重命名自定义分组。 */
  renameGroup(groupId: string, name: string): Promise<FavoriteGroup>;
  /** 删除自定义分组（不删除分组内已收藏的文章/系列本身）。 */
  deleteGroup(groupId: string): Promise<void>;
  /** 批量设置某收藏条目的归属分组；若条目尚未收藏且传入非空分组，会自动加入收藏。 */
  setItemGroups(kind: FavoriteKind, id: string, groupIds: readonly string[]): Promise<string[]>;
  /** 将某收藏条目加入或移出指定分组；返回操作后是否属于该分组。 */
  toggleItemGroup(kind: FavoriteKind, id: string, groupId: string): Promise<boolean>;
  /** 导出完整收藏与分组快照（供个人数据备份使用）。 */
  exportData(): FavoritesBackupData;
  /** 用备份数据整体替换当前收藏与分组并持久化（供个人数据恢复使用）。 */
  replaceAll(data: FavoritesBackupData): Promise<FavoritesBackupData>;
}

export const FAVORITE_GROUP_NAME_MAX = 40;
export const FAVORITE_GROUPS_MAX = 50;

const GROUP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const nowIso = (): string => new Date().toISOString();

function generateGroupId(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let suffix = '';
  const g = globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
  if (typeof g.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(10);
    g.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      suffix += alphabet[byte % alphabet.length];
    }
  } else {
    for (let i = 0; i < 10; i += 1) {
      suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }
  return `fg_${Date.now().toString(36)}_${suffix}`;
}

function cleanGroupName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function normalizeStringList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ];
}

function normalizeGroup(
  value: unknown,
  validArticles: ReadonlySet<string>,
  validSeries: ReadonlySet<string>,
): FavoriteGroup | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? cleanGroupName(raw.name) : '';
  if (!GROUP_ID_RE.test(id) || name.length === 0) return null;
  const createdAt =
    typeof raw.createdAt === 'string' && raw.createdAt.trim() !== '' ? raw.createdAt : nowIso();
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.trim() !== '' ? raw.updatedAt : createdAt;
  const articles = normalizeStringList(raw.articles).filter((item) => validArticles.has(item));
  const series = normalizeStringList(raw.series).filter((item) => validSeries.has(item));
  return {
    id,
    name: name.slice(0, FAVORITE_GROUP_NAME_MAX),
    createdAt,
    updatedAt,
    articles,
    series,
  };
}

/** 宽容归一化收藏及自定义分组数据，向下兼容旧版扁平 `{ favorites: { articles, series } }`。 */
export function normalizeFavoritesData(value: unknown): FavoritesBackupData {
  const root =
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const favoritesObj =
    root.favorites !== null && typeof root.favorites === 'object' && !Array.isArray(root.favorites)
      ? (root.favorites as Record<string, unknown>)
      : root;

  const articles = normalizeStringList(favoritesObj.articles);
  const series = normalizeStringList(favoritesObj.series);
  const validArticles = new Set(articles);
  const validSeries = new Set(series);

  const rawGroups = Array.isArray(root.favoriteGroups)
    ? root.favoriteGroups
    : Array.isArray(favoritesObj.groups)
      ? favoritesObj.groups
      : [];

  const groups: FavoriteGroup[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const item of rawGroups) {
    const normalized = normalizeGroup(item, validArticles, validSeries);
    if (!normalized) continue;
    const nameKey = normalized.name.toLowerCase();
    if (seenIds.has(normalized.id) || seenNames.has(nameKey)) continue;
    seenIds.add(normalized.id);
    seenNames.add(nameKey);
    groups.push(normalized);
    if (groups.length >= FAVORITE_GROUPS_MAX) break;
  }

  return { articles, series, groups };
}

function cloneGroup(group: FavoriteGroup): FavoriteGroup {
  return {
    id: group.id,
    name: group.name,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    articles: [...group.articles],
    series: [...group.series],
  };
}

export function createFavorites(platform: Platform, databaseId: () => string | null): Favorites {
  let state: FavoritesState = { articles: [], series: [] };
  let groups: FavoriteGroup[] = [];
  let loadedFor: string | null = null;
  let revision = 0;

  const path = (): string | null => {
    const id = loadedFor ?? databaseId();
    return id ? userPath(platform, id) : null;
  };

  async function persist(): Promise<void> {
    const file = path();
    if (!file) return;
    await platform.fs.mkdir(platform.paths.dirname(file));
    const tmp = `${file}.tmp`;
    const payload =
      groups.length > 0 ? { favorites: state, favoriteGroups: groups } : { favorites: state };
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    const delays = [50, 150, 300];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        await platform.fs.writeText(tmp, text);
        await platform.fs.rename(tmp, file);
        revision += 1;
        return;
      } catch (error) {
        lastError = error;
        const delay = delays[attempt];
        if (delay === undefined) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError;
  }

  async function ensureLoaded(): Promise<void> {
    const id = databaseId();
    if (!id) {
      if (loadedFor !== null) {
        state = { articles: [], series: [] };
        groups = [];
        loadedFor = null;
      }
      return;
    }
    if (loadedFor === id) return;
    loadedFor = id;
    const file = userPath(platform, id);
    if (!(await platform.fs.exists(file))) {
      state = { articles: [], series: [] };
      groups = [];
      return;
    }
    try {
      const normalized = normalizeFavoritesData(JSON.parse(await platform.fs.readText(file)));
      state = { articles: normalized.articles, series: normalized.series };
      groups = normalized.groups;
    } catch {
      state = { articles: [], series: [] };
      groups = [];
    }
  }

  const listOf = (kind: FavoriteKind): string[] =>
    kind === 'article' ? state.articles : state.series;

  const groupIdsOf = (kind: FavoriteKind, id: string): string[] => {
    const key = kind === 'article' ? 'articles' : 'series';
    return groups.filter((group) => group[key].includes(id)).map((group) => group.id);
  };

  const removeFromAllGroups = (kind: FavoriteKind, id: string): void => {
    const key = kind === 'article' ? 'articles' : 'series';
    for (const group of groups) {
      if (group[key].includes(id)) {
        group[key] = group[key].filter((item) => item !== id);
        group.updatedAt = nowIso();
      }
    }
  };

  const validateNewGroupName = (rawName: string, excludeGroupId?: string): string => {
    const name = cleanGroupName(rawName);
    if (name.length === 0) {
      throw new Error('分组名称不能为空');
    }
    if (name.length > FAVORITE_GROUP_NAME_MAX) {
      throw new Error(`分组名称不能超过 ${FAVORITE_GROUP_NAME_MAX} 个字符`);
    }
    const lower = name.toLowerCase();
    const conflict = groups.some(
      (group) => group.id !== excludeGroupId && group.name.toLowerCase() === lower,
    );
    if (conflict) {
      throw new Error(`已存在名为「${name}」的分组`);
    }
    return name;
  };

  return {
    get revision() {
      return revision;
    },

    state: () => ({ articles: [...state.articles], series: [...state.series] }),

    async load() {
      await ensureLoaded();
      revision += 1;
      return { articles: [...state.articles], series: [...state.series] };
    },

    isFavorite(kind, id) {
      return listOf(kind).includes(id);
    },

    async toggle(kind, id) {
      await ensureLoaded();
      const key = kind === 'article' ? 'articles' : 'series';
      const prevState: FavoritesState = {
        articles: [...state.articles],
        series: [...state.series],
      };
      const prevGroups = groups.map(cloneGroup);
      const current = state[key];
      const nextFav = !current.includes(id);
      if (!nextFav) {
        state[key] = current.filter((item) => item !== id);
        removeFromAllGroups(kind, id);
      } else {
        // 新加入的放最前（最近收藏在最上）
        state[key] = [id, ...current];
      }
      try {
        await persist();
        return nextFav;
      } catch (error) {
        state = prevState;
        groups = prevGroups;
        throw error;
      }
    },

    async remove(kind, id) {
      await ensureLoaded();
      const key = kind === 'article' ? 'articles' : 'series';
      state[key] = state[key].filter((item) => item !== id);
      removeFromAllGroups(kind, id);
      await persist();
    },

    list(snapshot) {
      const toEntry = (kind: FavoriteKind, id: string): FavoriteEntry => {
        const entryGroupIds = groupIdsOf(kind, id);
        if (kind === 'article') {
          const article = snapshot?.maps.articles.get(id);
          return {
            kind,
            id,
            title: article?.title ?? id,
            summary: article?.summary ?? '',
            tags:
              article && snapshot
                ? resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds])
                : [],
            r18: article && snapshot ? hasR18PlotTag(snapshot, article.plotTagIds) : false,
            to: article ? `/article/${id}` : null,
            stale: !article,
            groupIds: entryGroupIds,
          };
        }
        const series = snapshot?.maps.series.get(id);
        return {
          kind,
          id,
          title: series?.title ?? id,
          summary: series?.summary ?? '',
          tags:
            series && snapshot
              ? resolveTags(snapshot, [...series.characterTagIds, ...series.plotTagIds])
              : [],
          r18: series && snapshot ? hasR18PlotTag(snapshot, series.plotTagIds) : false,
          to: series ? `/series/${id}` : null,
          stale: !series,
          groupIds: entryGroupIds,
        };
      };
      return {
        articles: state.articles.map((id) => toEntry('article', id)),
        series: state.series.map((id) => toEntry('series', id)),
      };
    },

    groups: () => groups.map(cloneGroup),

    groupsOf: (kind, id) => groupIdsOf(kind, id),

    async createGroup(rawName) {
      await ensureLoaded();
      if (groups.length >= FAVORITE_GROUPS_MAX) {
        throw new Error(`最多只能创建 ${FAVORITE_GROUPS_MAX} 个自定义分组`);
      }
      const name = validateNewGroupName(rawName);
      const stamp = nowIso();
      const created: FavoriteGroup = {
        id: generateGroupId(),
        name,
        createdAt: stamp,
        updatedAt: stamp,
        articles: [],
        series: [],
      };
      groups = [...groups, created];
      await persist();
      return cloneGroup(created);
    },

    async renameGroup(groupId, rawName) {
      await ensureLoaded();
      const target = groups.find((group) => group.id === groupId);
      if (!target) {
        throw new Error('找不到要重命名的分组');
      }
      const name = validateNewGroupName(rawName, groupId);
      target.name = name;
      target.updatedAt = nowIso();
      await persist();
      return cloneGroup(target);
    },

    async deleteGroup(groupId) {
      await ensureLoaded();
      const before = groups.length;
      groups = groups.filter((group) => group.id !== groupId);
      if (groups.length !== before) {
        await persist();
      }
    },

    async setItemGroups(kind, id, nextGroupIds) {
      await ensureLoaded();
      const key = kind === 'article' ? 'articles' : 'series';
      const desired = new Set(nextGroupIds);
      const validIds = groups.filter((group) => desired.has(group.id)).map((group) => group.id);

      // 若给未收藏的条目指定了分组，自动先加入收藏夹
      if (validIds.length > 0 && !state[key].includes(id)) {
        state[key] = [id, ...state[key]];
      }

      const stamp = nowIso();
      for (const group of groups) {
        const has = group[key].includes(id);
        const shouldHave = desired.has(group.id) && state[key].includes(id);
        if (shouldHave && !has) {
          group[key] = [id, ...group[key]];
          group.updatedAt = stamp;
        } else if (!shouldHave && has) {
          group[key] = group[key].filter((item) => item !== id);
          group.updatedAt = stamp;
        }
      }

      await persist();
      return groupIdsOf(kind, id);
    },

    async toggleItemGroup(kind, id, groupId) {
      await ensureLoaded();
      const target = groups.find((group) => group.id === groupId);
      if (!target) {
        throw new Error('指定的收藏分组不存在');
      }
      const key = kind === 'article' ? 'articles' : 'series';
      const has = target[key].includes(id);
      if (has) {
        target[key] = target[key].filter((item) => item !== id);
        target.updatedAt = nowIso();
        await persist();
        return false;
      }
      if (!state[key].includes(id)) {
        state[key] = [id, ...state[key]];
      }
      target[key] = [id, ...target[key]];
      target.updatedAt = nowIso();
      await persist();
      return true;
    },

    exportData: () => ({
      articles: [...state.articles],
      series: [...state.series],
      groups: groups.map(cloneGroup),
    }),

    async replaceAll(data) {
      await ensureLoaded();
      const normalized = normalizeFavoritesData({
        favorites: { articles: data.articles, series: data.series },
        favoriteGroups: data.groups,
      });
      state = { articles: normalized.articles, series: normalized.series };
      groups = normalized.groups;
      await persist();
      return {
        articles: [...state.articles],
        series: [...state.series],
        groups: groups.map(cloneGroup),
      };
    },
  };
}
