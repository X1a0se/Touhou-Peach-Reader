import { useEffect, useId, useRef, useState } from 'react';
import { usePresence } from '../motion/presence.js';
import type { Placement } from './anchor.js';
import type { TutorialStep } from './steps.js';
import type { TourState } from './tour.js';

export interface TourOverlayProps {
  tour: TourState;
  step: TutorialStep | null;
  total: number;
  placement: Placement;
  onNext(): void;
  onPrev(): void;
  onClose(): void;
  onContinueAdvanced(): void;
}

const CARD_WIDTH = 360;

interface TourSnapshot {
  tour: Extract<TourState, { open: true }>;
  step: TutorialStep;
  total: number;
  placement: Placement;
}

/**
 * 引导浮层（纯展示，锚点查询与 resize 监听在 OnboardingProvider 里）。
 * 打开时把背景设为 inert，Tab / Shift+Tab 在卡片内循环；Esc 关闭，←/→ 翻步。
 *
 * 关闭时保留最后一帧内容做退出动画（卡片缩小淡出、遮罩淡出），动画结束才卸载。
 */
export function TourOverlay({
  tour,
  step,
  total,
  placement,
  onNext,
  onPrev,
  onClose,
  onContinueAdvanced,
}: TourOverlayProps) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const open = tour.open && step !== null;
  const presence = usePresence(open);
  const [snapshot, setSnapshot] = useState<TourSnapshot | null>(null);

  useEffect(() => {
    if (!tour.open || !step) return;
    setSnapshot({ tour, step, total, placement });
  }, [tour, step, total, placement]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const background = Array.from(
      document.querySelectorAll<HTMLElement>('main, aside, header'),
    );
    for (const element of background) element.setAttribute('inert', '');
    primaryRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNext();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onPrev();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = cardRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      for (const element of background) element.removeAttribute('inert');
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open, onClose, onNext, onPrev]);

  // 退出动画期间用最后一帧快照继续渲染
  const view: TourSnapshot | null = tour.open && step ? { tour, step, total, placement } : presence.mounted ? snapshot : null;
  if (view === null) return null;

  const current = view;
  const last = current.tour.index + 1 >= current.total;
  const basicLast = current.tour.chapter === 'basic' && last;
  const state = presence.state;

  return (
    <div
      className="tpr-tour-mask"
      data-state={state}
      style={current.placement.highlight ? { background: 'transparent' } : undefined}
    >
      {current.placement.highlight && (
        <div
          aria-hidden
          className="tpr-tour-spotlight"
          style={{
            transform: `translate3d(${current.placement.highlight.left}px, ${current.placement.highlight.top}px, 0)`,
            width: current.placement.highlight.width,
            height: current.placement.highlight.height,
          }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-state={state}
        className="tpr-tour-card fixed z-[62] flex flex-col gap-3 rounded-[calc(var(--radius)+0.25rem)] border border-border bg-surface p-5 shadow-[var(--shadow-card)]"
        style={{
          top: current.placement.card.top,
          left: current.placement.card.left,
          width: CARD_WIDTH,
          maxWidth: 'calc(100vw - 24px)',
        }}
        onAnimationEnd={(event) => {
          // 只认卡片自身的动画，子元素（按钮按压等）冒泡上来的不算
          if (event.target === event.currentTarget) presence.onAnimationEnd();
        }}
      >
        <p className="text-xs text-muted-foreground">
          {current.tour.index + 1} / {current.total}
        </p>
        <h2 id={titleId} className="tpr-heading text-lg font-semibold tracking-tight">
          {current.step.title}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{current.step.body}</p>
        {current.step.link && (
          <a
            className="text-sm text-primary underline-offset-4 hover:underline"
            href={`#${current.step.link.to}`}
          >
            {current.step.link.label} →
          </a>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="tpr-pressable rounded-[var(--radius)] px-2 py-1 text-sm text-muted-foreground hover:bg-muted"
            onClick={onClose}
          >
            跳过
          </button>
          <div className="ml-auto flex items-center gap-2">
            {current.tour.index > 0 && (
              <button
                type="button"
                className="tpr-pressable rounded-[var(--radius)] border border-border px-3 py-1.5 text-sm hover:bg-muted"
                onClick={onPrev}
              >
                上一步
              </button>
            )}
            <button
              ref={primaryRef}
              type="button"
              className="tpr-pressable rounded-[var(--radius)] bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
              onClick={onNext}
            >
              {last ? '开始使用' : '下一步'}
            </button>
          </div>
        </div>
        {basicLast && (
          <button
            type="button"
            className="tpr-pressable self-start rounded-[var(--radius)] border border-border px-3 py-1.5 text-sm hover:bg-muted"
            onClick={onContinueAdvanced}
          >
            继续了解进阶功能
          </button>
        )}
      </div>
    </div>
  );
}
