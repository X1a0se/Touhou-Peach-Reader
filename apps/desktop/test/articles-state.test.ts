import { describe, expect, it } from 'vitest';
import {
  type ArticlesFilterState,
  type ArticlesSessionState,
  clampPage,
  computeTotalPages,
  DEFAULT_ARTICLES_FILTER_STATE,
  DEFAULT_VIEW_MODE,
  hasArticlesUrlParams,
  loadArticlesSessionState,
  loadArticlesViewMode,
  parseArticlesSearchParams,
  parsePageSize,
  resolveArticlesState,
  saveArticlesSessionState,
  saveArticlesViewMode,
  serializeArticlesSearchParams,
} from '../src/library/articlesState.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('文章库 URL searchParams 序列化与恢复', () => {
  it('默认状态序列化为空参数，保持 /articles URL 简洁', () => {
    const params = serializeArticlesSearchParams(DEFAULT_ARTICLES_FILTER_STATE);
    expect(params.toString()).toBe('');
    expect(hasArticlesUrlParams(params)).toBe(false);
    expect(parseArticlesSearchParams(params)).toEqual(DEFAULT_ARTICLES_FILTER_STATE);
  });

  it('非默认筛选、排序与分页参数可完整往返恢复', () => {
    const custom: ArticlesFilterState = {
      query: '博丽灵梦',
      statusFilter: 'ongoing',
      progressFilter: 'reading',
      wordCountRange: 'medium',
      onlyTranslated: true,
      showR18: false,
      sortMode: 'words-desc',
      pageSize: 24,
      page: 3,
    };

    const params = serializeArticlesSearchParams(custom);
    expect(hasArticlesUrlParams(params)).toBe(true);
    expect(params.get('q')).toBe('博丽灵梦');
    expect(params.get('status')).toBe('ongoing');
    expect(params.get('progress')).toBe('reading');
    expect(params.get('words')).toBe('medium');
    expect(params.get('translated')).toBe('1');
    expect(params.get('r18')).toBe('0');
    expect(params.get('sort')).toBe('words-desc');
    expect(params.get('pageSize')).toBe('24');
    expect(params.get('page')).toBe('3');

    expect(parseArticlesSearchParams(params)).toEqual(custom);
  });

  it('非法或损坏的 URL 参数安全回退到默认值', () => {
    const dirty = new URLSearchParams(
      'status=unknown&progress=invalid&translated=maybe&r18=yes&sort=random&pageSize=50&page=-2',
    );
    expect(parseArticlesSearchParams(dirty)).toEqual(DEFAULT_ARTICLES_FILTER_STATE);

    expect(parseArticlesSearchParams(new URLSearchParams('page=0&pageSize=abc'))).toEqual(
      DEFAULT_ARTICLES_FILTER_STATE,
    );
    expect(parseArticlesSearchParams(new URLSearchParams('page=2.5'))).toEqual(
      DEFAULT_ARTICLES_FILTER_STATE,
    );
    expect(parsePageSize('999')).toBe(999);
    expect(parsePageSize('100')).toBe(12);
  });

  it('忽略无关查询参数，不误判为文章库筛选参数', () => {
    expect(hasArticlesUrlParams(new URLSearchParams('from=home'))).toBe(false);
    expect(hasArticlesUrlParams(new URLSearchParams('from=home&page=2'))).toBe(true);
  });
});

describe('文章库按 databaseId 隔离的 sessionStorage 与状态合并', () => {
  it('不同 databaseId 之间的筛选与系列展开态完全隔离', () => {
    const store = memoryStorage();
    const stateA: ArticlesSessionState = {
      query: '红魔馆',
      statusFilter: 'completed',
      progressFilter: 'done',
      wordCountRange: 'long',
      onlyTranslated: true,
      showR18: true,
      sortMode: 'recent',
      pageSize: 24,
      page: 4,
      expandedSeries: ['s_a1', 's_a2'],
    };
    const stateB: ArticlesSessionState = {
      ...DEFAULT_ARTICLES_FILTER_STATE,
      statusFilter: 'short',
      page: 2,
      expandedSeries: ['s_b1'],
    };

    saveArticlesSessionState('db_alpha', stateA, store);
    saveArticlesSessionState('db_beta', stateB, store);

    expect(loadArticlesSessionState('db_alpha', store)).toEqual(stateA);
    expect(loadArticlesSessionState('db_beta', store)).toEqual(stateB);
    expect(loadArticlesSessionState('db_gamma', store)).toBeNull();
    expect(loadArticlesSessionState(undefined, store)).toBeNull();
  });

  it('从详情页后退携带 URL 参数时，以 URL 为准并合并 sessionStorage 的展开系列集合', () => {
    const session: ArticlesSessionState = {
      ...DEFAULT_ARTICLES_FILTER_STATE,
      statusFilter: 'short',
      page: 2,
      expandedSeries: ['s_1', 's_2'],
    };
    const urlParams = new URLSearchParams('status=ongoing&page=5');

    expect(resolveArticlesState(urlParams, session)).toEqual({
      ...DEFAULT_ARTICLES_FILTER_STATE,
      statusFilter: 'ongoing',
      page: 5,
      expandedSeries: ['s_1', 's_2'],
    });
  });

  it('从面包屑或侧边栏直达 /articles（无 URL 参数）时，完整恢复当前库会话缓存', () => {
    const session: ArticlesSessionState = {
      query: '秘封',
      statusFilter: 'ongoing',
      progressFilter: 'unread',
      wordCountRange: 'short',
      onlyTranslated: false,
      showR18: false,
      sortMode: 'recent',
      pageSize: 24,
      page: 3,
      expandedSeries: ['s_mefu'],
    };

    expect(resolveArticlesState(new URLSearchParams(), session)).toEqual(session);
    expect(resolveArticlesState(new URLSearchParams(), null)).toEqual({
      ...DEFAULT_ARTICLES_FILTER_STATE,
      expandedSeries: [],
    });
  });

  it('sessionStorage 损坏、包含重复/非法展开项或存储异常时安全降级', () => {
    const corrupt = memoryStorage({ 'tpr_articles_session_v1:db_1': '{bad json' });
    expect(loadArticlesSessionState('db_1', corrupt)).toBeNull();

    const noisy = memoryStorage({
      'tpr_articles_session_v1:db_2': JSON.stringify({
        query: 123,
        statusFilter: 'bad',
        page: -1,
        expandedSeries: ['s_1', '', 42, 's_1', 's_2'],
      }),
    });
    expect(loadArticlesSessionState('db_2', noisy)).toEqual({
      ...DEFAULT_ARTICLES_FILTER_STATE,
      expandedSeries: ['s_1', 's_2'],
    });

    const brokenStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadArticlesSessionState('db_1', brokenStore)).toBeNull();
    expect(() =>
      saveArticlesSessionState(
        'db_1',
        { ...DEFAULT_ARTICLES_FILTER_STATE, expandedSeries: ['s_1'] },
        brokenStore,
      ),
    ).not.toThrow();
  });
});

describe('文章库 viewMode 用户偏好持久化', () => {
  it('默认卡片视图，切换卡片/列表后可持久化恢复，异常时安全回退', () => {
    const store = memoryStorage();
    expect(loadArticlesViewMode(store)).toBe(DEFAULT_VIEW_MODE);

    saveArticlesViewMode('list', store);
    expect(loadArticlesViewMode(store)).toBe('list');

    saveArticlesViewMode('card', store);
    expect(loadArticlesViewMode(store)).toBe('card');

    expect(loadArticlesViewMode(memoryStorage({ tpr_articles_view_mode_v1: 'grid' }))).toBe('card');
    expect(loadArticlesViewMode(null)).toBe('card');

    const brokenStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadArticlesViewMode(brokenStore)).toBe('card');
    expect(() => saveArticlesViewMode('list', brokenStore)).not.toThrow();
  });
});

describe('文章库分页边界与切换数据库页码钳制', () => {
  it('正确计算总页数（含空库与全部展开 999）', () => {
    expect(computeTotalPages(0, 12)).toBe(1);
    expect(computeTotalPages(-5, 12)).toBe(1);
    expect(computeTotalPages(12, 12)).toBe(1);
    expect(computeTotalPages(13, 12)).toBe(2);
    expect(computeTotalPages(25, 24)).toBe(2);
    expect(computeTotalPages(500, 999)).toBe(1);
  });

  it('切换更小数据库导致页码越界时安全钳制到合法页码，避免空页', () => {
    // 原库停留在第 5 页，切到只有 15 项的新库（每页 12 项，共 2 页）
    const totalPagesAfterSwitch = computeTotalPages(15, 12);
    expect(totalPagesAfterSwitch).toBe(2);
    expect(clampPage(5, totalPagesAfterSwitch)).toBe(2);

    // 切到空库（0 项，共 1 页）
    expect(clampPage(5, computeTotalPages(0, 12))).toBe(1);

    // 非法或下溢页码钳制到 1
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(-3, 5)).toBe(1);
    expect(clampPage(Number.NaN, 5)).toBe(1);
    expect(clampPage(2.9, 5)).toBe(2);
    expect(clampPage(3, 0)).toBe(1);
  });
});
