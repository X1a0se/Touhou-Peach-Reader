import { useEffect, useId, useRef } from 'react';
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

/**
 * 引导浮层（纯展示，锚点查询与 resize 监听在 OnboardingProvider 里）。
 * 打开时把背景设为 inert，Tab / Shift+Tab 在卡片内循环；Esc 关闭，←/→ 翻步。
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

  if (!tour.open || !step) return null;

  const last = tour.index + 1 >= total;
  const basicLast = tour.chapter === 'basic' && last;

  return (
    <div
      className="tpr-tour-mask"
      style={placement.highlight ? { background: 'transparent' } : undefined}
    >
      {placement.highlight && (
        <div
          aria-hidden
          className="tpr-tour-spotlight"
          style={{
            top: placement.highlight.top,
            left: placement.highlight.left,
            width: placement.highlight.width,
            height: placement.highlight.height,
          }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="fixed z-[62] flex flex-col gap-3 rounded-[calc(var(--radius)+0.25rem)] border border-border bg-surface p-5 shadow-[var(--shadow-card)]"
        style={{
          top: placement.card.top,
          left: placement.card.left,
          width: CARD_WIDTH,
          maxWidth: 'calc(100vw - 24px)',
        }}
      >
        <p className="text-xs text-muted-foreground">
          {tour.index + 1} / {total}
        </p>
        <h2 id={titleId} className="tpr-heading text-lg font-semibold tracking-tight">
          {step.title}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{step.body}</p>
        {step.link && (
          <a className="text-sm text-primary underline-offset-4 hover:underline" href={`#${step.link.to}`}>
            {step.link.label} →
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
            {tour.index > 0 && (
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
