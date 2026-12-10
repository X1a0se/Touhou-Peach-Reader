import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface IconProps {
  className?: string;
  /** 有 title 时对读屏可见（role="img" + <title>），否则整体隐藏 */
  title?: string;
}

/** 内联图标底座：统一线宽与描边，跟随 currentColor，不引入图标依赖 */
function Icon({ className, title, children }: IconProps & { children: ReactNode }) {
  const labelled = title !== undefined;
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: 传入 title 时渲染 <title> 与 role="img"，否则设置 aria-hidden="true"
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('size-4 shrink-0', className)}
      aria-hidden={labelled ? undefined : 'true'}
      role={labelled ? 'img' : undefined}
      focusable="false"
    >
      {labelled && <title>{title}</title>}
      {children}
    </svg>
  );
}

export function IconHome(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 10.2 12 3l9 7.2" />
      <path d="M5.5 9.4V21h13V9.4" />
      <path d="M10 21v-5.5h4V21" />
    </Icon>
  );
}

export function IconLibrary(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4h4.5v16H4z" />
      <path d="M10.5 4H15v16h-4.5z" />
      <path d="m17.4 5.6 2.8 14-3.4.6-2.8-14z" />
    </Icon>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.6-3.6" />
    </Icon>
  );
}

export function IconStar(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12 3.6 2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.9l6-.8z" />
    </Icon>
  );
}

export function IconLayers(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 12.5 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </Icon>
  );
}

export function IconHeart(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 20.3S4 15.6 4 10.4A4.3 4.3 0 0 1 12 7.7a4.3 4.3 0 0 1 8 2.7c0 5.2-8 9.9-8 9.9z" />
    </Icon>
  );
}

export function IconHistory(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.6 12a8.4 8.4 0 1 0 2.6-6.1" />
      <path d="M3 3.8v4.6h4.6" />
      <path d="M12 7.8v4.6l3.2 1.9" />
    </Icon>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.8v10.4" />
      <path d="m8 10.6 4 4 4-4" />
      <path d="M4.5 19h15" />
    </Icon>
  );
}

export function IconPencil(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 20h4.2L20 8.2 15.8 4 4 15.8z" />
      <path d="m13.8 6 4.2 4.2" />
    </Icon>
  );
}

export function IconMerge(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7.5 4v4.6a4.4 4.4 0 0 0 4.4 4.4h4.6" />
      <path d="m13.8 10 3 3-3 3" />
      <path d="M7.5 20v-3.4" />
    </Icon>
  );
}

export function IconBook(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 5.2A2.2 2.2 0 0 1 6.2 3H20v14.4H6.2A2.2 2.2 0 0 0 4 19.6z" />
      <path d="M4 19.6A2.2 2.2 0 0 0 6.2 21H20" />
    </Icon>
  );
}

export function IconUsers(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.4 20a5.6 5.6 0 0 1 11.2 0" />
      <path d="M16 5.4a3.2 3.2 0 0 1 0 5.9" />
      <path d="M17.4 14.6A5.6 5.6 0 0 1 20.6 20" />
    </Icon>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.1 14.9a1.7 1.7 0 0 0 .4 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.3a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H2.6a2 2 0 1 1 0-4h.3a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.4h.1a1.7 1.7 0 0 0 1-1.6V2.9a2 2 0 1 1 4 0v.3a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 .4 1.9v.1a1.7 1.7 0 0 0 1.6 1h.3a2 2 0 1 1 0 4h-.3a1.7 1.7 0 0 0-1.5 1z" />
    </Icon>
  );
}

export function IconCompass(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.6 8.4-2.1 5.1-5.1 2.1 2.1-5.1z" />
    </Icon>
  );
}

export function IconChevronLeft(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m14.5 5.5-6 6.5 6 6.5" />
    </Icon>
  );
}

export function IconX(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </Icon>
  );
}
