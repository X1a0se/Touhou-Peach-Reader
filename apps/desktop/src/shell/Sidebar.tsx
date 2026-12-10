import {
  cn,
  IconCompass,
  IconHeart,
  IconHistory,
  IconHome,
  IconLayers,
  IconLibrary,
  IconSearch,
  IconSettings,
  IconStar,
  IconUsers,
} from '@tpr/ui';
import type { ComponentType } from 'react';
import { NavLink } from 'react-router';
import { NAV_GROUPS, type NavIconId } from './nav.js';

function ProtoIconPencil({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function ProtoIconImport({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function ProtoIconMerge({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M6 21V9a9 9 0 0 0 9 9" />
    </svg>
  );
}

function ProtoIconExport({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

const ICONS: Record<NavIconId, ComponentType<{ className?: string }>> = {
  home: IconHome,
  library: IconLibrary,
  search: IconSearch,
  star: IconStar,
  layers: IconLayers,
  heart: IconHeart,
  history: IconHistory,
  download: ProtoIconImport,
  export: ProtoIconExport,
  pencil: ProtoIconPencil,
  merge: ProtoIconMerge,
  compass: IconCompass,
  users: IconUsers,
  settings: IconSettings,
};

export interface SidebarProps {
  /** 窄窗（< 1024px）或手动收起成图标栏；条目文字淡出，可访问名称由 aria-label 保留 */
  collapsed: boolean;
  /** 收藏夹总数角标（可选，便于单元测试独立渲染） */
  favoritesCount?: number | undefined;
  /** 当前数据库名称 */
  dbName?: string | undefined;
  /** 当前书库文章数 */
  articleCount?: number | undefined;
  /** 应用版本号 */
  appVersion?: string | undefined;
}

/**
 * 左侧固定可折叠侧边栏（DESIGN.md §4.1）：
 * - 纯实色纸面（--tpr-surface）与 1px 细纸线分隔
 * - 顶部东方桃图吧大书库品牌标识（线性桃子 SVG，无 Emoji）
 * - 四组一级导航，激活态使用绯桃浅晕底 + 右侧 5px 绯桃圆点
 * - 底部展示当前本地离线书库名与篇数
 */
export function Sidebar({
  collapsed,
  favoritesCount,
  dbName,
  articleCount,
  appVersion,
}: SidebarProps) {
  const mainGroups = NAV_GROUPS.filter((g) => g.id !== 'other');
  const bottomGroup = NAV_GROUPS.find((g) => g.id === 'other');

  return (
    <div className={cn('tpr-app-sidebar', collapsed ? 'w-14' : 'w-60')}>
      {/* Brand Header */}
      <div
        className={cn(
          'flex h-[58px] shrink-0 items-center gap-2.5 border-b border-[var(--tpr-border-soft)]',
          collapsed ? 'justify-center px-0' : 'px-4',
        )}
      >
        <svg
          width="28"
          height="28"
          viewBox="0 0 28 28"
          fill="none"
          aria-hidden="true"
          className="shrink-0"
        >
          <rect
            x="2"
            y="2"
            width="24"
            height="24"
            rx="6"
            fill="var(--tpr-accent-soft)"
            stroke="var(--tpr-accent-border)"
            strokeWidth="1.2"
          />
          <path
            d="M14 5C12.6 6.8 6.6 8.6 6.6 13.8C6.6 18.2 10 20.9 14 20.2C18 20.9 21.4 18.2 21.4 13.8C21.4 8.6 15.4 6.8 14 5Z"
            fill="var(--tpr-accent)"
          />
          <path
            d="M14 6.8C11.4 10 10.9 14.2 12.8 18.1"
            stroke="var(--tpr-accent-on)"
            strokeWidth="1.35"
            strokeLinecap="round"
            opacity="0.92"
          />
          <path
            d="M13.6 20.3C11.2 22.6 7.6 22.2 5.6 19.1C8.4 18.6 11.4 19.1 13.6 20.3Z"
            fill="#4E8A5C"
          />
          <path
            d="M14.4 20.3C16.8 22.6 20.4 22.2 22.4 19.1C19.6 18.6 16.6 19.1 14.4 20.3Z"
            fill="#4E8A5C"
          />
        </svg>
        {!collapsed ? (
          <div className="min-w-0">
            <div className="tpr-font-display tpr-truncate text-[15px] font-bold leading-tight text-[var(--tpr-fg)]">
              东方桃图吧大书库
            </div>
            <div className="tpr-font-mono-num mt-0.5 text-[11px] leading-tight text-[var(--tpr-muted)]">
              Touhou-Peach-Reader
            </div>
          </div>
        ) : null}
      </div>

      {/* Primary Navigation */}
      <nav
        aria-label="主导航"
        className={cn(
          'flex flex-1 flex-col justify-between gap-4 overflow-y-auto',
          collapsed ? 'p-2' : 'p-3',
        )}
      >
        <div className="flex flex-col gap-4">
          {mainGroups.map((group) => (
            <div key={group.id} className="flex flex-col gap-0.5">
              <p
                className={cn(
                  'px-3 pb-1 text-[11px] font-medium tracking-wider text-[var(--tpr-muted)]',
                  collapsed && 'sr-only',
                )}
              >
                {group.label}
              </p>
              {group.items.map((item) => {
                const Icon = ICONS[item.icon];
                const isHome = item.to === '/';
                const showFavBadge =
                  !collapsed &&
                  item.to === '/favorites' &&
                  favoritesCount !== undefined &&
                  favoritesCount > 0;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={isHome}
                    data-tour={item.tour}
                    title={item.label}
                    aria-label={collapsed ? item.label : undefined}
                    className={({ isActive }) =>
                      cn('tpr-nav-item', collapsed && 'is-collapsed', isActive && 'is-active')
                    }
                  >
                    <Icon className="tpr-nav-icon h-[18px] w-[18px] shrink-0" />
                    <span
                      aria-hidden={collapsed ? true : undefined}
                      className={cn(
                        'tpr-truncate',
                        collapsed && 'pointer-events-none absolute inset-x-0 opacity-0',
                      )}
                    >
                      {item.label}
                    </span>
                    {showFavBadge ? (
                      <span className="tpr-font-mono-num ml-auto rounded bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-muted)]">
                        {favoritesCount}
                      </span>
                    ) : null}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </div>

        {/* Bottom Group: 特别鸣谢 & 新手教程 & 设置 */}
        {bottomGroup ? (
          <div className="flex flex-col gap-0.5 border-t border-[var(--tpr-border-soft)] pt-3">
            <p
              className={cn(
                'px-3 pb-1 text-[11px] font-medium tracking-wider text-[var(--tpr-muted)]',
                collapsed && 'sr-only',
              )}
            >
              {bottomGroup.label}
            </p>
            {bottomGroup.items.map((item) => {
              const Icon = ICONS[item.icon];
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  data-tour={item.tour}
                  title={item.label}
                  aria-label={collapsed ? item.label : undefined}
                  className={({ isActive }) =>
                    cn('tpr-nav-item', collapsed && 'is-collapsed', isActive && 'is-active')
                  }
                >
                  <Icon className="tpr-nav-icon h-[18px] w-[18px] shrink-0" />
                  <span
                    aria-hidden={collapsed ? true : undefined}
                    className={cn(
                      'tpr-truncate',
                      collapsed && 'pointer-events-none absolute inset-x-0 opacity-0',
                    )}
                  >
                    {item.label}
                  </span>
                </NavLink>
              );
            })}

            {!collapsed ? (
              <div className="mt-1 flex items-center justify-between px-3 pt-2 text-[11px] text-[var(--tpr-muted)]">
                <span className="tpr-truncate" title={dbName ?? '本地离线书库'}>
                  {dbName ?? '本地离线书库'}
                </span>
                <span className="tpr-font-mono-num ml-2 shrink-0">
                  {articleCount !== undefined
                    ? `${articleCount} 篇`
                    : appVersion
                      ? `v${appVersion}`
                      : ''}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </nav>
    </div>
  );
}
