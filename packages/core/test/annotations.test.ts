import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it } from 'vitest';
import {
  addAnnotation,
  createAnnotations,
  emptyAnnotationsState,
  normalizeAnnotationsState,
  normalizeSelectionRange,
  removeAnnotation,
  sortAnnotations,
  updateAnnotation,
} from '../src/annotations.js';

describe('annotations: 书签与段落批注纯函数', () => {
  it('addAnnotation 按笔记内容自动判定 bookmark / note 并按段落位置排序', () => {
    let seq = 0;
    const makeId = () => `n_${++seq}`;
    const now = () => `2026-12-24T00:00:0${seq}.000Z`;

    const first = addAnnotation(
      emptyAnnotationsState(),
      {
        articleId: 'a_1',
        blockIndex: 8,
        progress: 0.65,
        excerpt: '  后半段   摘录  ',
        note: '',
      },
      now,
      makeId,
    );
    expect(first.item.kind).toBe('bookmark');
    expect(first.item.excerpt).toBe('后半段 摘录');

    const second = addAnnotation(
      first.state,
      {
        articleId: 'a_1',
        blockIndex: 2,
        progress: 0.18,
        excerpt: '前半段摘录',
        note: '这一句伏笔埋得很好',
      },
      now,
      makeId,
    );
    expect(second.item.kind).toBe('note');
    expect(second.state.items['a_1']?.map((item) => item.blockIndex)).toEqual([2, 8]);
  });

  it('updateAnnotation 支持书签与批注互相转换，removeAnnotation 清空空文章键', () => {
    const created = addAnnotation(
      emptyAnnotationsState(),
      { articleId: 'a_1', blockIndex: 1, progress: 0.1, excerpt: '段落一', note: '' },
      () => '2026-12-24T00:00:00.000Z',
      () => 'n_fixed',
    );
    expect(created.item.kind).toBe('bookmark');

    const upgraded = updateAnnotation(
      created.state,
      'a_1',
      'n_fixed',
      { note: '补上读后感' },
      () => '2026-12-24T00:01:00.000Z',
    );
    expect(upgraded.item?.kind).toBe('note');
    expect(upgraded.item?.note).toBe('补上读后感');

    const downgraded = updateAnnotation(
      upgraded.state,
      'a_1',
      'n_fixed',
      { note: '   ' },
      () => '2026-12-24T00:02:00.000Z',
    );
    expect(downgraded.item?.kind).toBe('bookmark');

    const removed = removeAnnotation(downgraded.state, 'a_1', 'n_fixed');
    expect(removed.removed).toBe(true);
    expect(removed.state.items['a_1']).toBeUndefined();
  });

  it('normalizeAnnotationsState 丢弃坏数据、夹紧进度并去重', () => {
    const normalized = normalizeAnnotationsState({
      version: 1,
      items: {
        a_1: [
          { id: '', blockIndex: 1, progress: 0.5, excerpt: 'bad' },
          {
            id: 'n_1',
            blockIndex: 3.9,
            progress: 1.8,
            excerpt: '正常',
            note: '有笔记',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'n_1',
            blockIndex: 9,
            progress: 0.2,
            excerpt: '重复 id',
            note: '',
            createdAt: '2026-01-02T00:00:00.000Z',
          },
          {
            id: 'n_2',
            blockIndex: -5,
            progress: -0.3,
            excerpt: '负进度',
            note: '',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    const list = normalized.items['a_1'] ?? [];
    expect(list).toHaveLength(2);
    expect(sortAnnotations(list).map((item) => item.id)).toEqual(['n_2', 'n_1']);
    expect(list.find((item) => item.id === 'n_1')).toMatchObject({
      blockIndex: 3,
      progress: 1,
      kind: 'note',
    });
    expect(list.find((item) => item.id === 'n_2')).toMatchObject({
      blockIndex: null,
      progress: 0,
      kind: 'bookmark',
    });
  });

  it('支持划词选区范围 selection 规范化与同段内按选区起点排序', () => {
    expect(normalizeSelectionRange({ start: 2.9, end: 10.1 })).toEqual({ start: 2, end: 10 });
    expect(normalizeSelectionRange({ start: 8, end: 8 })).toBeNull();
    expect(normalizeSelectionRange({ start: 10, end: 4 })).toBeNull();
    expect(normalizeSelectionRange(null)).toBeNull();

    let seq = 0;
    const makeId = () => `s_${++seq}`;
    const now = () => '2026-12-24T00:00:00.000Z';

    const first = addAnnotation(
      emptyAnnotationsState(),
      {
        articleId: 'a_1',
        blockIndex: 3,
        selection: { start: 12, end: 20 },
        progress: 0.3,
        excerpt: '后半句',
        note: '后半句批注',
      },
      now,
      makeId,
    );
    const second = addAnnotation(
      first.state,
      {
        articleId: 'a_1',
        blockIndex: 3,
        selection: { start: 1, end: 6 },
        progress: 0.3,
        excerpt: '前半句',
        note: '',
      },
      now,
      makeId,
    );
    expect(second.state.items['a_1']?.map((item) => item.selection)).toEqual([
      { start: 1, end: 6 },
      { start: 12, end: 20 },
    ]);
  });
});

describe('annotations: 本机持久化服务', () => {
  it('按 databaseId 隔离持久化，重启后可完整读回', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    let dbId: string | null = 'db_alpha';
    const service = createAnnotations(platform, () => dbId);

    await service.load();
    const added = await service.add({
      articleId: 'a_100',
      blockIndex: 4,
      progress: 0.42,
      excerpt: '月色洒在红魔馆屋顶。',
      note: '氛围描写很美',
    });
    expect(service.list('a_100')).toHaveLength(1);

    // 切换到另一个库：原库批注不可见
    dbId = 'db_beta';
    await service.load();
    expect(service.list('a_100')).toHaveLength(0);

    // 切回原库并新建服务实例：仍能从磁盘读回
    const reopened = createAnnotations(platform, () => 'db_alpha');
    await reopened.load();
    expect(reopened.list('a_100')).toEqual([added]);

    expect(await reopened.remove('a_100', added.id)).toBe(true);
    expect(reopened.list('a_100')).toHaveLength(0);
  });
});
