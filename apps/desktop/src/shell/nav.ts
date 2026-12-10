/**
 * 侧边栏导航分组（计划「设计决策 2」）。
 * 顺序、标签与分组归属都是产品决策，测试会断言四组标签与路由覆盖。
 */
export type NavIconId =
  | 'home'
  | 'library'
  | 'search'
  | 'star'
  | 'layers'
  | 'heart'
  | 'history'
  | 'download'
  | 'export'
  | 'pencil'
  | 'merge'
  | 'compass'
  | 'users'
  | 'settings';

export interface NavItem {
  to: string;
  label: string;
  icon: NavIconId;
  /** 新手引导锚点，对应侧边栏条目的 data-tour 属性 */
  tour?: string;
}

export interface NavGroup {
  id: 'read' | 'mine' | 'manage' | 'other';
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: 'read',
    label: '阅读',
    items: [
      { to: '/', label: '首页', icon: 'home', tour: 'nav-home' },
      { to: '/articles', label: '文章库', icon: 'library', tour: 'nav-articles' },
      { to: '/search', label: '搜索', icon: 'search' },
      { to: '/featured/short', label: '精选短文', icon: 'star' },
      { to: '/featured/series', label: '精选系列', icon: 'layers' },
    ],
  },
  {
    id: 'mine',
    label: '我的',
    items: [
      { to: '/favorites', label: '收藏', icon: 'heart', tour: 'nav-favorites' },
      { to: '/reading', label: '足迹', icon: 'history' },
    ],
  },
  {
    id: 'manage',
    label: '创作与管理',
    items: [
      { to: '/editor', label: '编辑器', icon: 'pencil', tour: 'nav-editor' },
      { to: '/import', label: '导入数据库', icon: 'download', tour: 'nav-import' },
      { to: '/merge', label: '合并数据库', icon: 'merge', tour: 'nav-merge' },
      { to: '/export', label: '导出数据库', icon: 'export' },
    ],
  },
  {
    id: 'other',
    label: '其他',
    items: [
      { to: '/guide', label: '新手教程', icon: 'compass', tour: 'nav-guide' },
      { to: '/credits', label: '鸣谢', icon: 'users' },
      { to: '/settings', label: '设置', icon: 'settings', tour: 'nav-settings' },
    ],
  },
];

/** 顶栏「当前页名」用：按路径前缀匹配，优先取更长（更具体）的条目。 */
export function findNavItem(pathname: string): NavItem | null {
  const items = NAV_GROUPS.flatMap((group) => group.items).sort(
    (a, b) => b.to.length - a.to.length,
  );
  for (const item of items) {
    if (item.to === pathname) return item;
    if (item.to !== '/' && pathname.startsWith(`${item.to}/`)) return item;
  }
  return null;
}
