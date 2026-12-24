import {
  type AppSettings,
  type BlockedDisplayMode,
  createServices,
  type DBSnapshot,
  DEFAULT_SETTINGS,
  toSnapshot,
} from '@tpr/core';
import { createMemoryPlatform } from '@tpr/platform/memory';
import { makeArticle, makeDatabase, makeFeatured, makeSeries, makeTag } from '@tpr/schema/testing';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { BlocklistProvider } from '../src/blocklist/BlocklistProvider.js';
import { CuratedPicksGrid } from '../src/components/home/CuratedPicksGrid.js';
import { GachaDiscoveryStage } from '../src/components/home/GachaDiscoveryStage.js';
import { ServicesProvider } from '../src/context.js';
import { FavoritesProvider } from '../src/favorites/FavoritesProvider.js';
import { OnboardingProvider } from '../src/onboarding/OnboardingProvider.js';
import { ArticlePage } from '../src/pages/ArticlePage.js';
import { ArticlesPage } from '../src/pages/ArticlesPage.js';
import { FavoritesPage } from '../src/pages/FavoritesPage.js';
import { FeaturedPage } from '../src/pages/FeaturedPage.js';
import { SettingsPage } from '../src/pages/SettingsPage.js';
import { ReadingProvider } from '../src/reading/ReadingProvider.js';
import { SettingsProvider } from '../src/settings/SettingsProvider.js';
import { GlobalSearch } from '../src/shell/GlobalSearch.js';

let mockedSnapshot: DBSnapshot | null = null;

vi.mock('../src/library/LibraryProvider.js', () => ({
  useLibraryContext: () => ({
    status: mockedSnapshot ? 'ready' : 'empty',
    snapshot: mockedSnapshot,
    busy: false,
    progress: null,
    receipt: null,
    error: null,
    warnings: [],
    importBytes: async () => ({ ok: true, error: null }),
    importPath: async () => undefined,
    exportAll: async () => undefined,
    exportSelection: async () => undefined,
    pickAndImport: async () => undefined,
    refresh: async () => undefined,
    publishReceipt: () => undefined,
    dismissReceipt: () => undefined,
    reportProgress: () => undefined,
  }),
}));

async function setupFixture(
  opts: {
    blockAngst?: boolean;
    showR18?: boolean;
    blockedDisplayMode?: BlockedDisplayMode;
    onlyBlockedArticles?: boolean;
  } = {},
) {
  const charReimu = makeTag({ category: 'character', name: '博丽灵梦' });
  const plotNormal = makeTag({ category: 'plot', name: '日常' });
  const plotAngst = makeTag({ category: 'plot', name: '刀子' });
  const plotR18 = makeTag({ category: 'plot', name: 'R18' });

  const normalShort = makeArticle({
    title: '博丽神社的晴天',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotNormal.id],
  });
  const angstShort = makeArticle({
    title: '被屏蔽的刀子短篇',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotAngst.id],
  });
  const r18Short = makeArticle({
    title: '深夜限定R18短篇',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotR18.id],
  });

  const normalSeries = makeSeries({
    title: '幻想乡日常系列',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotNormal.id],
    articleIds: [],
  });
  const angstSeries = makeSeries({
    title: '被屏蔽的刀子系列',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotAngst.id],
    articleIds: [],
  });

  const db = makeDatabase(
    {
      tags: [charReimu, plotNormal, plotAngst, plotR18],
      articles: opts.onlyBlockedArticles
        ? [angstShort, r18Short]
        : [normalShort, angstShort, r18Short],
      series: [normalSeries, angstSeries],
      featured: [
        makeFeatured({ targetType: 'article', targetId: normalShort.id }),
        makeFeatured({ targetType: 'article', targetId: angstShort.id }),
        makeFeatured({ targetType: 'article', targetId: r18Short.id }),
        makeFeatured({ targetType: 'series', targetId: normalSeries.id }),
        makeFeatured({ targetType: 'series', targetId: angstSeries.id }),
      ],
    },
    { withFiles: true },
  );

  const snapshot = toSnapshot(db);
  mockedSnapshot = snapshot;

  const platform = createMemoryPlatform({ dataDir: '/app' });
  const services = createServices(platform);
  vi.spyOn(services.library, 'current').mockReturnValue({
    databaseId: snapshot.manifest.databaseId,
    dir: `/app/workspace/${snapshot.manifest.databaseId}`,
    db,
    contents: {
      read: async () => '',
      readMany: async () => new Map(),
      write: async () => undefined,
      invalidate: () => undefined,
    },
  });

  await services.blocklist.load();
  if (opts.blockAngst) {
    await services.blocklist.toggle({ id: plotAngst.id, name: plotAngst.name });
  }

  await services.favorites.load();
  await services.favorites.toggle('article', normalShort.id);
  await services.favorites.toggle('article', r18Short.id);

  const initialSettings: AppSettings = {
    ...DEFAULT_SETTINGS,
    showR18: opts.showR18 ?? true,
    blockedDisplayMode: opts.blockedDisplayMode ?? 'placeholder',
  };

  const renderWithProviders = (node: ReactNode, initialEntries: string[] = ['/']) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries },
        createElement(
          ServicesProvider,
          { value: services },
          createElement(
            SettingsProvider,
            { initialSettings },
            createElement(
              BlocklistProvider,
              null,
              createElement(
                FavoritesProvider,
                null,
                createElement(ReadingProvider, null, createElement(OnboardingProvider, null, node)),
              ),
            ),
          ),
        ),
      ),
    );

  return {
    snapshot,
    renderWithProviders,
    articles: { normalShort, angstShort, r18Short },
    series: { normalSeries, angstSeries },
  };
}

describe('全站屏蔽标签、双模式展示与全局 R18 开关行为', () => {
  it('ArticlesPage (hide 模式): 彻底隐藏被屏蔽作品并准确展示隐藏统计', async () => {
    const { renderWithProviders } = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'hide',
    });
    const html = renderWithProviders(createElement(ArticlesPage));

    expect(html).toContain('博丽神社的晴天');
    expect(html).not.toContain('被屏蔽的刀子短篇');
    expect(html).not.toContain('深夜限定R18短篇');
    expect(html).toContain('2 篇已彻底隐藏（含 1 篇 R18）');
    expect(html).toContain('隐藏 R18（全局）');
  });

  it('ArticlesPage (hide 模式全被隐藏): 空态展示隐藏数、R18 数及一键临时切换按钮', async () => {
    const { renderWithProviders } = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'hide',
      onlyBlockedArticles: true,
    });
    const html = renderWithProviders(createElement(ArticlesPage));

    expect(html).toContain('当前条件下暂无可显示的作品');
    expect(html).toContain('临时改为显示屏蔽状态');
    expect(html).toContain('管理屏蔽设置');
  });

  it('ArticlesPage (placeholder 模式): 保留屏蔽作品并渲染实色素笺屏蔽卡与临时展开按钮', async () => {
    const { renderWithProviders } = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'placeholder',
    });
    const html = renderWithProviders(createElement(ArticlesPage));

    expect(html).toContain('博丽神社的晴天');
    expect(html).toContain('已因屏蔽标签隐藏（非 R18）');
    expect(html).toContain('已因 R18 分级屏蔽');
    expect(html).toContain('临时查看本次内容');
    expect(html).toContain('2 篇处于屏蔽状态（含 1 篇 R18）');
  });

  it('GachaDiscoveryStage: hide 模式将屏蔽作品移出卡池，placeholder 模式抽中时渲染屏蔽卡', async () => {
    const hideFixture = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'hide',
    });
    const hideHtml = hideFixture.renderWithProviders(
      createElement(GachaDiscoveryStage, { snapshot: hideFixture.snapshot }),
    );
    expect(hideHtml).toContain('当前卡池 1 篇');
    expect(hideHtml).toContain('博丽神社的晴天');
    expect(hideHtml).not.toContain('被屏蔽的刀子短篇');
    expect(hideHtml).not.toContain('深夜限定R18短篇');

    const placeholderFixture = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'placeholder',
      onlyBlockedArticles: true,
    });
    const placeholderHtml = placeholderFixture.renderWithProviders(
      createElement(GachaDiscoveryStage, { snapshot: placeholderFixture.snapshot }),
    );
    expect(placeholderHtml).toContain('当前卡池 2 篇');
    expect(placeholderHtml).toContain('临时查看本次内容');
  });

  it('ArticlePage: 无论哪种展示模式，直达被屏蔽文章均触发屏蔽拦截页', async () => {
    const { renderWithProviders, articles } = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'hide',
    });
    const html = renderWithProviders(
      createElement(
        Routes,
        null,
        createElement(Route, { path: '/article/:id', element: createElement(ArticlePage) }),
      ),
      [`/article/${articles.angstShort.id}`],
    );

    expect(html).toContain('该作品当前处于已屏蔽状态');
    expect(html).toContain('已因屏蔽标签隐藏（非 R18）');
    expect(html).toContain('#刀子');
    expect(html).toContain('我已知晓，继续阅读');
  });

  it('CuratedPicksGrid / FeaturedPage / FavoritesPage / GlobalSearch / SettingsPage 正常联动', async () => {
    const { snapshot, renderWithProviders } = await setupFixture({
      blockAngst: true,
      showR18: false,
      blockedDisplayMode: 'hide',
    });

    const curatedHtml = renderWithProviders(createElement(CuratedPicksGrid, { snapshot }));
    expect(curatedHtml).toContain('博丽神社的晴天');
    expect(curatedHtml).not.toContain('被屏蔽的刀子短篇');
    expect(curatedHtml).not.toContain('深夜限定R18短篇');

    const featuredShortHtml = renderWithProviders(createElement(FeaturedPage, { page: 'short' }));
    expect(featuredShortHtml).toContain('博丽神社的晴天');
    expect(featuredShortHtml).not.toContain('被屏蔽的刀子短篇');

    const favHtml = renderWithProviders(createElement(FavoritesPage));
    expect(favHtml).toContain('已隐藏 R-18（全局 · 1）');

    const searchHtml = renderWithProviders(createElement(GlobalSearch));
    expect(searchHtml).toContain('tprGlobalSearchInput');

    const settingsHtml = renderWithProviders(createElement(SettingsPage));
    expect(settingsHtml).toContain('被屏蔽作品展示方式');
    expect(settingsHtml).toContain('显示为已屏蔽状态');
    expect(settingsHtml).toContain('彻底隐藏');
    expect(settingsHtml).toContain('全局显示 R18 分级作品');
  });
});
