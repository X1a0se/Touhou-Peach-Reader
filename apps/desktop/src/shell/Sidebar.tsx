import {
  cn,
  IconCompass,
  IconDownload,
  IconHeart,
  IconHistory,
  IconHome,
  IconLayers,
  IconLibrary,
  IconMerge,
  IconPencil,
  IconSearch,
  IconSettings,
  IconStar,
  IconUsers,
} from '@tpr/ui';
import type { ComponentType } from 'react';
import { NavLink } from 'react-router';
import { NAV_GROUPS, type NavIconId } from './nav.js';

const ICONS: Record<NavIconId, ComponentType<{ className?: string }>> = {
  home: IconHome,
  library: IconLibrary,
  search: IconSearch,
  star: IconStar,
  layers: IconLayers,
  heart: IconHeart,
  history: IconHistory,
  download: IconDownload,
  pencil: IconPencil,
  merge: IconMerge,
  compass: IconCompass,
  users: IconUsers,
  settings: IconSettings,
};

export interface SidebarProps {
  /** 窄窗（< 1024px）收成图标栏，文字保留为 sr-only */
  collapsed: boolean;
  /** 应用内「减少动效」开启时关闭路由级 View Transition */
  reducedMotion?: boolean;
}

/**
 * 左侧分组导航。窗口变窄时只收窄宽度，条目文字继续作为可访问名称保留。
 *
 * 选中态由绝对定位的指示块承载：它带 view-transition-name，
 * 换页时浏览器会在新旧两帧之间补间它的位置，表现为选中块滑动。
 */
export function Sidebar({ collapsed, reducedMotion = false }: SidebarProps) {
  return (
    <nav
      aria-label="主导航"
      className={cn(
        'tpr-sidebar flex h-full flex-col gap-5 overflow-y-auto border-r border-border bg-surface/85 px-2.5 py-5 backdrop-blur-sm transition-[width] duration-[var(--dur-slow)]',
        collapsed ? 'w-14' : 'w-60',
      )}
    >
      {NAV_GROUPS.map((group) => (
        <div key={group.id} className="flex flex-col gap-0.5">
          <p
            className={cn(
              'px-2 pb-1 text-[0.7rem] font-medium tracking-wide text-muted-foreground',
              collapsed && 'sr-only',
            )}
          >
            {group.label}
          </p>
          {group.items.map((item) => {
            const Icon = ICONS[item.icon];
            const current = item.to === '/';
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={current}
                data-tour={item.tour}
                title={collapsed ? item.label : undefined}
                viewTransition={!reducedMotion}
                className={({ isActive }) =>
                  cn(
                    'relative flex items-center gap-2.5 rounded-[var(--radius)] px-2 py-1.5 text-sm transition-colors',
                    collapsed && 'justify-center px-0',
                    isActive
                      ? 'font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive ? (
                      <span
                        aria-hidden
                        className="tpr-nav-indicator absolute inset-0 rounded-[var(--radius)] bg-accent-soft ring-1 ring-[var(--ring)]"
                      />
                    ) : null}
                    <Icon className="relative size-4 shrink-0" />
                    <span
                      className={cn('relative truncate transition-opacity', collapsed && 'sr-only')}
                    >
                      {item.label}
                    </span>
                  </>
                )}
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
