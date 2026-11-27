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
}

/**
 * 左侧分组导航。窗口变窄时只收窄宽度，条目文字继续作为可访问名称保留。
 */
export function Sidebar({ collapsed }: SidebarProps) {
  return (
    <nav
      aria-label="主导航"
      className={cn(
        'tpr-sidebar flex h-full flex-col gap-5 overflow-y-auto border-r border-border bg-surface/85 px-2.5 py-5 backdrop-blur-sm transition-[width] duration-200',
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
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2.5 rounded-[var(--radius)] px-2 py-1.5 text-sm transition-colors',
                    collapsed && 'justify-center px-0',
                    isActive
                      ? 'bg-accent-soft font-medium text-foreground ring-1 ring-[var(--ring)]'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )
                }
              >
                <Icon className="size-4 shrink-0" />
                <span className={cn('truncate', collapsed && 'sr-only')}>{item.label}</span>
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
