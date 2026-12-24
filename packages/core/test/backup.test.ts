import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it } from 'vitest';
import {
  createPersonalBackupService,
  mergePersonalBackup,
  PERSONAL_BACKUP_KIND,
  PERSONAL_BACKUP_SCHEMA_VERSION,
  type PersonalBackupData,
  type PersonalBackupPayload,
  parsePersonalBackupJson,
  serializePersonalBackup,
  validatePersonalBackup,
} from '../src/backup.js';
import { createBlocklist } from '../src/blocklist.js';
import { createFavorites } from '../src/favorites.js';
import { createReading } from '../src/reading.js';
import { createSettings } from '../src/settings/index.js';

function makeValidBackup(overrides: Partial<PersonalBackupData> = {}): PersonalBackupData {
  return {
    kind: PERSONAL_BACKUP_KIND,
    schemaVersion: PERSONAL_BACKUP_SCHEMA_VERSION,
    exportedAt: '2026-10-01T12:00:00.000Z',
    appVersion: '0.3.3',
    databaseId: 'db_source01',
    favorites: {
      articles: ['a_0000000000000001'],
      series: ['s_0000000000000001'],
      groups: [
        {
          id: 'fg_night',
          name: '深夜书单',
          createdAt: '2026-09-01T00:00:00.000Z',
          updatedAt: '2026-10-01T00:00:00.000Z',
          articles: ['a_0000000000000001'],
          series: ['s_0000000000000001'],
        },
      ],
    },
    reading: {
      version: 2,
      articles: {
        a_0000000000000001: {
          articleId: 'a_0000000000000001',
          seriesId: null,
          progress: 0.75,
          scrollY: 1200,
          lastReadAt: '2026-10-01T11:30:00.000Z',
        },
      },
      series: {
        s_0000000000000001: {
          seriesId: 's_0000000000000001',
          articleId: 'a_0000000000000001',
          index: 2,
          lastReadAt: '2026-10-01T11:30:00.000Z',
        },
      },
      history: [
        {
          articleId: 'a_0000000000000001',
          seriesId: null,
          progress: 0.75,
          scrollY: 1200,
          lastReadAt: '2026-10-01T11:30:00.000Z',
        },
      ],
    },
    bookmarks: [
      {
        id: 'bm_1',
        articleId: 'a_0000000000000001',
        progress: 0.5,
        excerpt: '红雾笼罩湖面',
        note: '这段氛围描写极佳',
        createdAt: '2026-09-20T08:00:00.000Z',
        updatedAt: '2026-10-01T08:00:00.000Z',
      },
    ],
    blocklist: {
      tagIds: ['t_aaaaaaaaaaaa'],
      tags: [{ id: 't_aaaaaaaaaaaa', name: '剧透' }],
    },
    preferences: {
      appearance: {
        theme: 'dark',
        palette: 'peach',
        uiStyle: 'paper',
        reduceMotion: true,
      },
      reading: {
        fontFamily: 'serif',
        customFontId: null,
        fontSize: 18,
        lineHeight: 1.85,
        paragraphSpacing: 1.2,
        columnWidth: '40em',
        textIndent: true,
      },
      readerLayout: {
        columnWidth: '40em',
        textIndent: true,
      },
    },
    ...overrides,
  };
}

function createEnv(dbId = 'db_local001') {
  const platform = createMemoryPlatform({ dataDir: '/appdata' });
  const getDbId = () => dbId;
  const favorites = createFavorites(platform, getDbId);
  const reading = createReading(platform, getDbId);
  const blocklist = createBlocklist(platform, getDbId);
  const settings = createSettings(platform);
  const backup = createPersonalBackupService({
    platform,
    databaseId: getDbId,
    favorites,
    reading,
    blocklist,
    settings,
  });
  return { platform, favorites, reading, blocklist, settings, backup };
}

describe('backup: 个人数据备份 Schema 校验与序列化', () => {
  it('合法备份经序列化与解析往返完全一致', () => {
    const original = makeValidBackup();
    const json = serializePersonalBackup(original);
    const parsed = parsePersonalBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data).toEqual(original);
    expect(parsed.summary).toEqual({
      schemaVersion: 1,
      exportedAt: '2026-10-01T12:00:00.000Z',
      databaseId: 'db_source01',
      favoriteArticles: 1,
      favoriteSeries: 1,
      favoriteGroups: 1,
      readingArticles: 1,
      readingSeries: 1,
      readingHistory: 1,
      bookmarks: 1,
      blockedTags: 1,
    });
  });

  it('拒绝非法 JSON、错误 kind、高于当前版本的 schemaVersion 及坏字段', () => {
    expect(parsePersonalBackupJson('{not valid json').ok).toBe(false);
    expect(parsePersonalBackupJson('').ok).toBe(false);

    const wrongKind = validatePersonalBackup({ ...makeValidBackup(), kind: 'other-app' });
    expect(wrongKind.ok).toBe(false);

    const newerVersion = validatePersonalBackup({
      ...makeValidBackup(),
      schemaVersion: PERSONAL_BACKUP_SCHEMA_VERSION + 1,
    });
    expect(newerVersion.ok).toBe(false);
    if (!newerVersion.ok) {
      expect(newerVersion.errors.some((e) => e.path === 'schemaVersion')).toBe(true);
    }

    const badFields = validatePersonalBackup({
      ...makeValidBackup(),
      preferences: {
        appearance: { theme: 'neon', reduceMotion: 'yes' },
        reading: { fontFamily: 'comic', fontSize: 99, lineHeight: 0.5, paragraphSpacing: -1 },
      },
    });
    expect(badFields.ok).toBe(false);
    if (!badFields.ok) {
      expect(badFields.errors.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('backup: 合并策略与覆盖恢复', () => {
  it('mergePersonalBackup 正确合并收藏分组、阅读进度、书签与屏蔽列表', () => {
    const current: PersonalBackupPayload = {
      favorites: {
        articles: ['a_local', 'a_shared'],
        series: [],
        groups: [
          {
            id: 'fg_local',
            name: '深夜书单',
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
            articles: ['a_local'],
            series: [],
          },
        ],
      },
      reading: {
        version: 2,
        articles: {
          a_shared: {
            articleId: 'a_shared',
            seriesId: null,
            progress: 0.9,
            scrollY: 1800,
            lastReadAt: '2026-10-05T10:00:00.000Z',
          },
        },
        series: {},
        history: [
          {
            articleId: 'a_shared',
            seriesId: null,
            progress: 0.9,
            scrollY: 1800,
            lastReadAt: '2026-10-05T10:00:00.000Z',
          },
        ],
      },
      bookmarks: [
        {
          id: 'bm_1',
          articleId: 'a_shared',
          note: '旧笔记',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      ],
      blocklist: {
        tagIds: ['t_local'],
        tags: [{ id: 't_local', name: '本地屏蔽' }],
      },
      preferences: {
        appearance: { theme: 'light', reduceMotion: false },
        reading: {
          fontFamily: 'system',
          customFontId: null,
          fontSize: 16,
          lineHeight: 1.85,
          paragraphSpacing: 0.9,
          columnWidth: '40em',
          textIndent: false,
        },
      },
    };

    const incoming: PersonalBackupPayload = {
      favorites: {
        articles: ['a_shared', 'a_remote'],
        series: ['s_remote'],
        groups: [
          {
            id: 'fg_remote_same_name',
            name: '深夜书单',
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-10-01T00:00:00.000Z',
            articles: ['a_remote'],
            series: ['s_remote'],
          },
          {
            id: 'fg_extra',
            name: '新书单',
            createdAt: '2026-10-01T00:00:00.000Z',
            updatedAt: '2026-10-01T00:00:00.000Z',
            articles: ['a_shared'],
            series: [],
          },
        ],
      },
      reading: {
        version: 2,
        articles: {
          a_shared: {
            articleId: 'a_shared',
            seriesId: null,
            progress: 0.3,
            scrollY: 400,
            lastReadAt: '2026-09-01T10:00:00.000Z',
          },
          a_remote: {
            articleId: 'a_remote',
            seriesId: null,
            progress: 0.6,
            scrollY: 900,
            lastReadAt: '2026-10-02T10:00:00.000Z',
          },
        },
        series: {},
        history: [
          {
            articleId: 'a_remote',
            seriesId: null,
            progress: 0.6,
            scrollY: 900,
            lastReadAt: '2026-10-02T10:00:00.000Z',
          },
        ],
      },
      bookmarks: [
        {
          id: 'bm_1',
          articleId: 'a_shared',
          note: '更新后的笔记',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-10-02T00:00:00.000Z',
        },
      ],
      blocklist: {
        tagIds: ['t_local', 't_remote'],
        tags: [{ id: 't_remote', name: '远端屏蔽' }],
      },
      preferences: {
        appearance: { theme: 'dark', reduceMotion: true },
        reading: {
          fontFamily: 'kai',
          customFontId: null,
          fontSize: 20,
          lineHeight: 2.0,
          paragraphSpacing: 1.5,
          columnWidth: '46em',
          textIndent: true,
        },
      },
    };

    const merged = mergePersonalBackup(current, incoming);
    expect(merged.favorites.articles).toEqual(['a_local', 'a_shared', 'a_remote']);
    expect(merged.favorites.series).toEqual(['s_remote']);
    // 同名分组被合并而非重复
    expect(merged.favorites.groups).toHaveLength(2);
    expect(merged.favorites.groups[0]?.articles).toEqual(['a_local', 'a_remote']);
    expect(merged.favorites.groups[0]?.series).toEqual(['s_remote']);
    // 较新的本地阅读进度被保留
    expect(merged.reading.articles.a_shared?.progress).toBe(0.9);
    expect(merged.reading.articles.a_remote?.progress).toBe(0.6);
    expect(merged.reading.history.map((h) => h.articleId)).toEqual(['a_shared', 'a_remote']);
    // 较新的书签胜出
    expect(merged.bookmarks[0]?.note).toBe('更新后的笔记');
    // 屏蔽标签并集
    expect(merged.blocklist.tagIds).toEqual(['t_local', 't_remote']);
    expect(merged.preferences.appearance.theme).toBe('dark');
    expect(merged.preferences.reading.fontFamily).toBe('kai');
  });

  it('导入校验失败时绝不破坏现有本机数据', async () => {
    const { favorites, reading, blocklist, settings, backup } = createEnv();
    await favorites.toggle('article', 'a_keep_me');
    await blocklist.toggle({ id: 't_keep', name: '保留屏蔽' });
    await settings.save({ theme: 'light', reading: { fontSize: 18 } });
    reading.visit({ articleId: 'a_keep_me' });
    await reading.flush();

    const result = await backup.importBackup('{"kind":"wrong"}', 'overwrite');
    expect(result.ok).toBe(false);

    // 现有数据完全未变
    expect(favorites.state().articles).toEqual(['a_keep_me']);
    expect(blocklist.tags().map((t) => t.id)).toEqual(['t_keep']);
    expect(settings.get().theme).toBe('light');
    expect(reading.history().map((h) => h.articleId)).toEqual(['a_keep_me']);
  });

  it('端到端导出 -> 合并导入 & 覆盖恢复均正确持久化', async () => {
    const envA = createEnv('db_export_test');
    const g = await envA.favorites.createGroup('东方名作');
    await envA.favorites.toggle('article', 'a_1111111111111111');
    await envA.favorites.toggleItemGroup('article', 'a_1111111111111111', g.id);
    envA.reading.visit({ articleId: 'a_1111111111111111' });
    envA.reading.recordProgress('a_1111111111111111', 0.8, 600);
    await envA.reading.flush();
    await envA.blocklist.toggle({ id: 't_block_1', name: '屏蔽一' });
    await envA.backup.saveBookmarks([
      {
        id: 'bm_a',
        articleId: 'a_1111111111111111',
        note: '伏笔',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ]);
    await envA.settings.save({
      theme: 'dark',
      reduceMotion: true,
      reading: { fontFamily: 'kai', fontSize: 20, lineHeight: 2.0, paragraphSpacing: 1.4 },
    });

    const exported = await envA.backup.exportBackup({
      databaseName: '桃图吧书库',
      readerLayout: { columnWidth: '46em', textIndent: false },
    });
    expect(exported.suggestedFileName).toMatch(/^tpr-personal-backup-.*\.json$/);
    expect(exported.summary.favoriteGroups).toBe(1);
    expect(exported.summary.bookmarks).toBe(1);

    // 导入到另一台已有数据的设备（合并模式）
    const envB = createEnv('db_export_test');
    await envB.favorites.toggle('article', 'a_2222222222222222');
    await envB.blocklist.toggle({ id: 't_block_2', name: '屏蔽二' });

    const mergeResult = await envB.backup.importBackup(exported.json, 'merge');
    expect(mergeResult.ok).toBe(true);
    expect(envB.favorites.state().articles).toEqual(['a_2222222222222222', 'a_1111111111111111']);
    expect(envB.favorites.groups().map((item) => item.name)).toEqual(['东方名作']);
    expect(envB.blocklist.tags().map((t) => t.id)).toEqual(['t_block_2', 't_block_1']);
    expect(await envB.backup.loadBookmarks()).toHaveLength(1);
    expect(envB.settings.get().theme).toBe('dark');
    expect(envB.settings.get().reading.fontFamily).toBe('kai');

    // 覆盖恢复模式：清空原有仅在 B 存在的数据
    const overwriteResult = await envB.backup.importBackup(exported.json, 'overwrite');
    expect(overwriteResult.ok).toBe(true);
    expect(envB.favorites.state().articles).toEqual(['a_1111111111111111']);
    expect(envB.blocklist.tags().map((t) => t.id)).toEqual(['t_block_1']);
    if (overwriteResult.ok) {
      expect(overwriteResult.readerLayout).toEqual({ columnWidth: '46em', textIndent: false });
    }
  });
});
