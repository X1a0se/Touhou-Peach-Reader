import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { AppUpdateProvider, useAppUpdate } from '../components/AppUpdateModal.js';
import { BackButton } from '../components/BackButton.js';
import { DatabaseUpdateProvider, useDatabaseUpdate } from '../components/DatabaseUpdateModal.js';
import { LocalEditGuardModal } from '../components/LocalEditGuardModal.js';
import { PageTransition } from '../components/motion/PageTransition.js';
import { DelayedSkeleton, type PaperSkeletonVariant } from '../components/motion/PaperSkeletons.js';
import {
  RouteLoadingProvider,
  useReportRouteLoading,
  useRouteLoadingCount,
} from '../components/motion/RouteLoadingContext.js';
import { TopLoadingBar } from '../components/motion/TopLoadingBar.js';
import { OperationReceiptView } from '../components/OperationReceipt.js';
import { ProgressOverlay } from '../components/ProgressOverlay.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useReducedMotion } from '../motion/useReducedMotion.js';
import { OnboardingProvider } from '../onboarding/OnboardingProvider.js';
import { resolveDark, useSettingsContext } from '../settings/SettingsProvider.js';
import { GlobalSearch } from '../shell/GlobalSearch.js';
import { findNavItem } from '../shell/nav.js';
import { Sidebar } from '../shell/Sidebar.js';

/** 窄窗（< 1024px）自动收起侧边栏，同时允许用户手动切换折叠态。 */
function useSidebarCollapse(): { collapsed: boolean; toggle: () => void } {
  const query = '(max-width: 1023px)';
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  );
  const [manualCollapsed, setManualCollapsed] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = (): void => setNarrow(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const collapsed = narrow || manualCollapsed;
  const toggle = () => {
    if (narrow) {
      setManualCollapsed((prev) => !prev);
      setNarrow(false);
    } else {
      setManualCollapsed((prev) => !prev);
    }
  };

  return { collapsed, toggle };
}

function skeletonVariantForPath(pathname: string): PaperSkeletonVariant {
  if (pathname.startsWith('/article/')) return 'reader';
  if (pathname.startsWith('/series/')) return 'detail';
  return 'grid';
}

/** 路由懒加载的占位：超过 150ms 还没到才显示对应纸感骨架屏，同时联动顶部极细加载条。 */
function RouteFallback({ pathname }: { pathname: string }) {
  useReportRouteLoading(true);
  return <DelayedSkeleton active variant={skeletonVariantForPath(pathname)} />;
}

function LayoutInner() {
  const services = useServices();
  const library = useLibraryContext();
  const favorites = useFavorites();
  const location = useLocation();
  const { settings, save } = useSettingsContext();
  const appUpdate = useAppUpdate();
  const dbUpdate = useDatabaseUpdate();
  const { collapsed, toggle } = useSidebarCollapse();
  const reportedLoadingCount = useRouteLoadingCount();
  const workspaceRef = useRef<HTMLElement>(null);
  const prevPathnameRef = useRef(location.pathname);
  const [progressDrawerOpen, setProgressDrawerOpen] = useState(false);

  const isHome = location.pathname === '/';
  const isReader = location.pathname.startsWith('/article/');
  const isEditor = location.pathname === '/editor';
  const title = findNavItem(location.pathname)?.label ?? services.app.getName();
  const reducedMotion = useReducedMotion(settings.reduceMotion);
  const isDark = resolveDark(settings.theme);
  const isLoading = library.status === 'loading' || reportedLoadingCount > 0;

  const totalFavorites = favorites.entries.articles.length + favorites.entries.series.length;
  const hasSnapshot = Boolean(library.snapshot);
  const dbName = library.snapshot?.manifest.name ?? '尚未导入书库';
  const articleCount = library.snapshot?.articles.length ?? 0;

  // 普通切页时把主内容工作区滚回顶部；带哈希（如 #settings-*）时保留锚点定位
  useEffect(() => {
    if (prevPathnameRef.current === location.pathname) return;
    prevPathnameRef.current = location.pathname;
    if (location.hash) return;
    if (workspaceRef.current) {
      workspaceRef.current.scrollTop = 0;
    }
  }, [location.pathname, location.hash]);

  const toggleTheme = () => {
    void save({ theme: isDark ? 'light' : 'dark' });
  };

  if (isReader) {
    return (
      <OnboardingProvider>
        <TopLoadingBar loading={isLoading} reducedMotion={reducedMotion} fixed />
        <Suspense fallback={<RouteFallback pathname={location.pathname} />}>
          <PageTransition
            transitionKey={location.pathname}
            reducedMotion={reducedMotion}
            variant="fade-only"
          >
            <Outlet />
          </PageTransition>
        </Suspense>
        <ProgressOverlay progress={library.progress} onOpenChange={setProgressDrawerOpen} />
        <OperationReceiptView
          receipt={library.receipt}
          onDismiss={library.dismissReceipt}
          reduced={reducedMotion}
          drawerOpen={progressDrawerOpen}
        />
        <LocalEditGuardModal />
      </OnboardingProvider>
    );
  }

  return (
    <OnboardingProvider>
      <div className="tpr-app-shell">
        <aside className="z-30 h-screen shrink-0">
          <Sidebar
            collapsed={collapsed}
            favoritesCount={totalFavorites}
            dbName={dbName}
            articleCount={articleCount}
            appVersion={services.app.getVersion()}
          />
        </aside>

        <div className="tpr-app-main-col">
          <header className="tpr-app-topbar">
            {/* Left: Sidebar Toggle, BackButton & Breadcrumb */}
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={toggle}
                className="tpr-btn-icon-only shrink-0"
                aria-label="折叠或展开侧边栏"
                aria-expanded={!collapsed}
                title="折叠/展开侧边栏"
              >
                <svg
                  className="h-[18px] w-[18px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="9" y1="4" x2="9" y2="20" />
                </svg>
              </button>

              {isHome ? null : <BackButton />}

              <div className="flex min-w-0 items-center gap-2">
                <span className="whitespace-nowrap text-[14px] font-semibold text-[var(--tpr-fg)]">
                  {title}
                </span>
                {isHome ? (
                  <>
                    <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
                      /
                    </span>
                    <span className="tpr-truncate text-[13px] text-[var(--tpr-muted)]">
                      {hasSnapshot ? '书房概览' : '待导入书库'}
                    </span>
                  </>
                ) : null}
              </div>
            </div>

            {/* Center: Lightweight Global Search with Character & Plot # Tag Hints */}
            <GlobalSearch />

            {/* Right: Reopen Update Chip & Theme Switcher (日间宣纸 / 夜间墨韵) */}
            <div className="flex shrink-0 items-center gap-2">
              {appUpdate?.canReopen ? (
                <button
                  type="button"
                  onClick={appUpdate.reopenModal}
                  className="tpr-update-topbar-reopen"
                >
                  <span>{appUpdate.reopenLabel}</span>
                </button>
              ) : null}
              {dbUpdate?.canReopen ? (
                <button
                  type="button"
                  onClick={dbUpdate.reopenModal}
                  className="tpr-update-topbar-reopen"
                >
                  <svg
                    className="h-[14px] w-[14px] shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                  <span>{dbUpdate.reopenLabel}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={toggleTheme}
                className="tpr-btn-ghost"
                aria-label="切换日间宣纸或夜间墨韵主题"
                aria-pressed={isDark}
                title={isDark ? '切换至日间宣纸主题' : '切换至夜间墨韵主题'}
              >
                {isDark ? (
                  <svg
                    className="h-[15px] w-[15px] shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                ) : (
                  <svg
                    className="h-[15px] w-[15px] shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41" />
                  </svg>
                )}
                <span>{isDark ? '夜间墨韵' : '日间宣纸'}</span>
              </button>
            </div>
          </header>

          {/* 主内容舞台：顶缘挂载 2.5px 极细加载条，仅 <Outlet /> 执行页面切换过渡 */}
          <div className="tpr-main-stage-shell">
            <TopLoadingBar loading={isLoading} reducedMotion={reducedMotion} />

            {isEditor ? (
              <main ref={workspaceRef} className="tpr-app-workspace--editor">
                <Suspense fallback={<RouteFallback pathname={location.pathname} />}>
                  <PageTransition
                    transitionKey={location.pathname}
                    reducedMotion={reducedMotion}
                    className="flex min-h-0 flex-1 flex-col"
                  >
                    <Outlet />
                  </PageTransition>
                </Suspense>
              </main>
            ) : (
              <main ref={workspaceRef} className="tpr-app-workspace">
                <div className="tpr-workspace-inner flex flex-col gap-8">
                  <Suspense fallback={<RouteFallback pathname={location.pathname} />}>
                    <PageTransition transitionKey={location.pathname} reducedMotion={reducedMotion}>
                      <Outlet />
                    </PageTransition>
                  </Suspense>
                </div>
              </main>
            )}
          </div>
        </div>

        <ProgressOverlay progress={library.progress} onOpenChange={setProgressDrawerOpen} />
        <OperationReceiptView
          receipt={library.receipt}
          onDismiss={library.dismissReceipt}
          reduced={reducedMotion}
          drawerOpen={progressDrawerOpen}
        />
        <LocalEditGuardModal />
      </div>
    </OnboardingProvider>
  );
}

export function Layout() {
  return (
    <RouteLoadingProvider>
      <AppUpdateProvider>
        <DatabaseUpdateProvider>
          <LayoutInner />
        </DatabaseUpdateProvider>
      </AppUpdateProvider>
    </RouteLoadingProvider>
  );
}
