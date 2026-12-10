import { type RefObject, useCallback, useEffect, useState } from 'react';
import { jumpScrollBehavior, needsJumpToBottom } from '../scroll.js';

interface ScrollToBottomButtonProps {
  /** 表单底部的操作行或锚点：它还被挡在视口下方时按钮才出现。 */
  targetRef: RefObject<HTMLElement | null>;
  /** 可选：自定义滚动容器（如编辑器右栏 `.tpr-editor-form-scroll`）；不传则监听 window。 */
  scrollContainerRef?: RefObject<HTMLElement | null>;
}

/**
 * 「直达底部」浮动按钮（对照 editor.html：纯实色纸面胶囊，禁用 backdrop-blur）。
 *
 * 只在目标行还没整个进入视口时出现。重算挂在三处：滚动、窗口尺寸变化、容器高度变化。
 * 没有 DOM（SSR / renderToStaticMarkup）时什么都不渲染。
 */
export function ScrollToBottomButton({ targetRef, scrollContainerRef }: ScrollToBottomButtonProps) {
  const [visible, setVisible] = useState(false);

  const sync = useCallback(() => {
    const target = targetRef.current;
    if (!target) {
      setVisible(false);
      return;
    }
    const container = scrollContainerRef?.current;
    const viewportBottom = container
      ? container.getBoundingClientRect().bottom
      : window.innerHeight;
    setVisible(needsJumpToBottom(target.getBoundingClientRect().bottom, viewportBottom));
  }, [targetRef, scrollContainerRef]);

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    sync();
    const scrollTarget: EventTarget = scrollContainerRef?.current ?? window;
    scrollTarget.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());
    const observeNode = scrollContainerRef?.current?.firstElementChild ?? document.body;
    observer?.observe(observeNode);
    return () => {
      scrollTarget.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [sync, scrollContainerRef]);

  if (!visible) return null;

  const jump = () => {
    const reduceMotion =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;
    const container = scrollContainerRef?.current;
    if (container) {
      container.scrollTo({
        top: container.scrollHeight,
        behavior: jumpScrollBehavior(reduceMotion),
      });
    } else {
      targetRef.current?.scrollIntoView({
        block: 'end',
        behavior: jumpScrollBehavior(reduceMotion),
      });
    }
    setVisible(false);
  };

  return (
    <button
      type="button"
      onClick={jump}
      aria-label="直达底部"
      title="直达底部"
      className={
        scrollContainerRef
          ? 'tpr-scroll-bottom-fab'
          : 'tpr-scroll-bottom-fab fixed right-5 bottom-5 z-40 sm:right-8 sm:bottom-8'
      }
    >
      <svg
        className="h-[13px] w-[13px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <line x1="12" y1="5" x2="12" y2="19" />
        <polyline points="19 12 12 19 5 12" />
      </svg>
      <span>直达底部</span>
    </button>
  );
}
