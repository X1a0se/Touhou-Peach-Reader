import { createMemoryPlatform } from '@tpr/platform/memory';
import { makeArticle, makeDatabase, makeSeries } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { toSnapshot } from '../src/db/snapshot.js';
import { userPath } from '../src/db/workspace.js';
import { createFavorites, normalizeFavoritesData } from '../src/favorites.js';

function setup() {
  const platform = createMemoryPlatform({ dataDir: '/app' });
  const db = makeDatabase({
    articles: [
      makeArticle({ id: 'a_0000000000000001', title: '秘封短篇甲' }),
      makeArticle({ id: 'a_0000000000000002', title: '红魔日常乙' }),
    ],
    series: [makeSeries({ id: 's_0000000000000001', title: '幻想乡长篇系列' })],
  });
  const snapshot = toSnapshot(db);
  const favorites = createFavorites(platform, () => 'db_groups001');
  return { platform, favorites, snapshot };
}

describe('favorites: 自定义书单/分组管理', () => {
  it('向下兼容旧版扁平 user/{databaseId}.json（无 favoriteGroups 字段）', async () => {
    const { platform, favorites, snapshot } = setup();
    const file = userPath(platform, 'db_groups001');
    await platform.fs.mkdir(platform.paths.dirname(file));
    await platform.fs.writeText(
      file,
      JSON.stringify({
        favorites: {
          articles: ['a_0000000000000001'],
          series: ['s_0000000000000001'],
        },
      }),
    );

    const state = await favorites.load();
    expect(state).toEqual({
      articles: ['a_0000000000000001'],
      series: ['s_0000000000000001'],
    });
    expect(favorites.groups()).toEqual([]);
    const list = favorites.list(snapshot);
    expect(list.articles[0]?.groupIds).toEqual([]);
    expect(list.series[0]?.groupIds).toEqual([]);
  });

  it('支持新建、重命名、删除分组并校验空名与重名', async () => {
    const { platform, favorites } = setup();
    const g1 = await favorites.createGroup('  秘封夜读  ');
    expect(g1.name).toBe('秘封夜读');
    expect(favorites.groups()).toHaveLength(1);

    await expect(favorites.createGroup('   ')).rejects.toThrow('分组名称不能为空');
    await expect(favorites.createGroup('秘封夜读')).rejects.toThrow('已存在');

    const g2 = await favorites.createGroup('待补长篇');
    const renamed = await favorites.renameGroup(g1.id, '秘封精选');
    expect(renamed.name).toBe('秘封精选');
    await expect(favorites.renameGroup(g2.id, '秘封精选')).rejects.toThrow('已存在');

    // 重启后仍持久化在 user/{databaseId}.json 中
    const restarted = createFavorites(platform, () => 'db_groups001');
    await restarted.load();
    expect(restarted.groups().map((g) => g.name)).toEqual(['秘封精选', '待补长篇']);

    // 删除分组不影响收藏本身
    await favorites.toggle('article', 'a_0000000000000001');
    await favorites.toggleItemGroup('article', 'a_0000000000000001', g1.id);
    await favorites.deleteGroup(g1.id);
    expect(favorites.groups().map((g) => g.name)).toEqual(['待补长篇']);
    expect(favorites.isFavorite('article', 'a_0000000000000001')).toBe(true);
    expect(favorites.groupsOf('article', 'a_0000000000000001')).toEqual([]);
  });

  it('支持同一作品归属多个分组、移出分组及取消收藏时自动清理', async () => {
    const { favorites, snapshot } = setup();
    const g1 = await favorites.createGroup('睡前读物');
    const g2 = await favorites.createGroup('神作归档');

    // 对尚未收藏的条目直接设置分组时，自动加入收藏夹
    const assigned = await favorites.setItemGroups('article', 'a_0000000000000001', [g1.id, g2.id]);
    expect(assigned).toEqual([g1.id, g2.id]);
    expect(favorites.isFavorite('article', 'a_0000000000000001')).toBe(true);

    // 系列也可加入分组
    expect(await favorites.toggleItemGroup('series', 's_0000000000000001', g2.id)).toBe(true);
    expect(favorites.groupsOf('series', 's_0000000000000001')).toEqual([g2.id]);

    // list() 返回的条目包含 groupIds
    const listed = favorites.list(snapshot);
    expect(listed.articles.find((e) => e.id === 'a_0000000000000001')?.groupIds).toEqual([
      g1.id,
      g2.id,
    ]);

    // 从单个分组移出
    expect(await favorites.toggleItemGroup('article', 'a_0000000000000001', g1.id)).toBe(false);
    expect(favorites.groupsOf('article', 'a_0000000000000001')).toEqual([g2.id]);

    // 取消收藏时自动从所有分组移除
    await favorites.remove('article', 'a_0000000000000001');
    expect(favorites.groupsOf('article', 'a_0000000000000001')).toEqual([]);
    expect(favorites.groups().find((g) => g.id === g2.id)?.articles).toEqual([]);
  });

  it('normalizeFavoritesData 剔除不在收藏夹内的孤立分组引用并去重', () => {
    const normalized = normalizeFavoritesData({
      favorites: {
        articles: ['a_1', 'a_1'],
        series: ['s_1'],
      },
      favoriteGroups: [
        {
          id: 'fg_demo',
          name: '测试分组',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          articles: ['a_1', 'a_orphan'],
          series: ['s_1', 's_orphan'],
        },
      ],
    });
    expect(normalized.articles).toEqual(['a_1']);
    expect(normalized.groups[0]?.articles).toEqual(['a_1']);
    expect(normalized.groups[0]?.series).toEqual(['s_1']);
  });
});
