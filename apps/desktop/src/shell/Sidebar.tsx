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
  /** 窄窗（< 1024px）收成图标栏；条目文字淡出，可访问名称由 aria-label 保留 */
  collapsed: boolean;
}

/**
 * 左侧分组导航。窗口变窄时宽度一次切换，只淡出条目文字；
 * 不整块截图过渡，也不逐帧测量正文。
 *
 * 选中态直接用底色与描边标在链接上，换页时不再依赖 View Transition 补间快照。
 */
export function Sidebar({ collapsed }: SidebarProps) {
  return (
    <nav
      aria-label="主导航"
      className={cn(
        'tpr-sidebar flex h-full flex-col gap-5 overflow-y-auto border-r border-border bg-surface/85 px-2.5 py-5 backdrop-blur-sm transition-[width] duration-[var(--dur-base)]',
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
                aria-label={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  cn(
                    'relative flex items-center gap-2.5 rounded-[var(--radius)] px-2 py-1.5 text-sm transition-colors',
                    collapsed && 'justify-center px-0',
                    isActive
                      ? 'bg-accent-soft font-medium text-foreground ring-1 ring-[var(--ring)]'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className="size-4 shrink-0" />
                    <span
                      aria-hidden={collapsed ? true : undefined}
                      className={cn(
                        'truncate transition-opacity duration-[var(--dur-fast)]',
                        collapsed && 'pointer-events-none absolute inset-x-0 opacity-0',
                      )}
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
