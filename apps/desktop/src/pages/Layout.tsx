import { Skeleton, VersionBadge } from '@tpr/ui';
import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { BackButton } from '../components/BackButton.js';
import { DatabaseUpdateBanner } from '../components/DatabaseUpdateBanner.js';
import { OperationReceiptView } from '../components/OperationReceipt.js';
import { ProgressOverlay } from '../components/ProgressOverlay.js';
import { WallpaperLayer } from '../components/WallpaperLayer.js';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useDelayedFlag } from '../motion/useDelayedFlag.js';
import { prefersReducedMotion } from '../motion/viewTransition.js';
import { OnboardingProvider } from '../onboarding/OnboardingProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';
import { Sidebar } from '../shell/Sidebar.js';
import { findNavItem } from '../shell/nav.js';

/** 窄窗（< 1024px）把侧边栏收成图标栏。 */
function useCollapsedSidebar(): boolean {
  const query = '(max-width: 1023px)';
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  );

  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = (): void => setCollapsed(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  return collapsed;
}

/** 路由懒加载的占位：超过 150ms 还没到才显示骨架屏，避免一闪而过。 */
function RouteFallback() {
  const show = useDelayedFlag(true);
  if (!show) return null;
  return <Skeleton lines={4} />;
}

export function Layout() {
  const services = useServices();
  const library = useLibraryContext();
  const location = useLocation();
  const { settings } = useSettingsContext();
  const slot = location.pathname.startsWith('/article/') ? 'article' : 'home';
  const collapsed = useCollapsedSidebar();
  const title = findNavItem(location.pathname)?.label ?? services.app.getName();
  const reducedMotion = prefersReducedMotion(settings.reduceMotion);

  return (
    <OnboardingProvider>
      <div className="relative min-h-full">
        <WallpaperLayer slot={slot} />

        <div className="relative z-10 flex min-h-screen">
          <aside className="sticky top-0 z-30 h-screen shrink-0">
            <Sidebar collapsed={collapsed} reducedMotion={reducedMotion} />
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className="sticky top-0 z-20 border-b border-border bg-background/75 backdrop-blur-md">
              <div className="flex w-full items-center gap-3 px-6 py-2.5">
                {location.pathname === '/' ? null : <BackButton />}
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-[var(--radius)] border border-border bg-accent-soft text-base"
                >
                  🍑
                </span>
                <p className="tpr-heading min-w-0 truncate text-base font-semibold tracking-tight">
                  {title}
                </p>
                <div className="ml-auto flex items-center gap-2">
                  <VersionBadge version={services.app.getVersion()} />
                </div>
              </div>
            </header>

            {/* view-transition-name 让换页只过渡主内容区，侧边栏与壁纸保持不动 */}
            <main
              className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-8 px-6 py-8"
              style={{ viewTransitionName: 'page' }}
            >
              <DatabaseUpdateBanner />
              <Suspense fallback={<RouteFallback />}>
                <Outlet />
              </Suspense>
            </main>
          </div>
        </div>

        <ProgressOverlay progress={library.progress} />
        <OperationReceiptView
          receipt={library.receipt}
          onDismiss={library.dismissReceipt}
          reduced={reducedMotion}
        />
      </div>
    </OnboardingProvider>
  );
}
