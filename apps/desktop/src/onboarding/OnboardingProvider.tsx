import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';
import { type Placement, placeCard } from './anchor.js';
import { TUTORIAL, type TutorialChapter } from './steps.js';
import { TourOverlay } from './TourOverlay.js';
import { shouldAutoStart, type TourAction, type TourState, tourReducer } from './tour.js';

export interface OnboardingState {
  tour: TourState;
  start(chapter?: TutorialChapter, index?: number): void;
  next(): void;
  prev(): void;
  finish(): void;
}

const OnboardingContext = createContext<OnboardingState | null>(null);

const CENTERED: Placement = { highlight: null, card: { top: 0, left: 0 }, centered: true };
const CARD_SIZE = { width: 410, height: 240 };

/**
 * 新手引导的运行时：状态机 + 自动弹出判断 + 锚点测量。
 * 挂在 Layout 内，能拿到侧边栏的 data-tour 锚点，也能被任意页面触发重播。
 */
export function OnboardingProvider({ children }: { children: ReactNode }) {
  const { settings, ready, readFailed, save } = useSettingsContext();
  const library = useLibraryContext();
  const [tour, dispatch] = useReducer(tourReducer, { open: false });
  const [placement, setPlacement] = useState<Placement>(CENTERED);
  const dismissed = useRef(false);
  const autoStarted = useRef(false);

  const step = tour.open ? (TUTORIAL[tour.chapter][tour.index] ?? null) : null;

  const markCompleted = useCallback((): void => {
    if (settings.onboardingCompleted) return;
    void save({ onboardingCompleted: true }).catch((error) => {
      console.warn('[onboarding] 保存失败', error);
    });
  }, [save, settings.onboardingCompleted]);

  const finish = useCallback((): void => {
    dismissed.current = true;
    dispatch({ type: 'close' });
    markCompleted();
  }, [markCompleted]);

  const start = useCallback((chapter: TutorialChapter = 'basic', index = 0): void => {
    dispatch({ type: 'start', chapter, index } satisfies TourAction);
  }, []);

  const next = useCallback((): void => {
    if (!tour.open) return;
    const last = tour.index + 1 >= TUTORIAL[tour.chapter].length;
    if (last) {
      finish();
      return;
    }
    dispatch({ type: 'next' });
  }, [finish, tour]);

  const prev = useCallback((): void => {
    dispatch({ type: 'prev' });
  }, []);

  const continueAdvanced = useCallback((): void => {
    dismissed.current = true;
    markCompleted();
    dispatch({ type: 'start', chapter: 'advanced' });
  }, [markCompleted]);

  useEffect(() => {
    if (autoStarted.current) return;
    if (
      !shouldAutoStart({
        settingsReady: ready && !readFailed,
        onboardingCompleted: settings.onboardingCompleted,
        libraryStatus: library.status,
        dismissedThisSession: dismissed.current,
      })
    ) {
      return;
    }
    autoStarted.current = true;
    start('basic');
  }, [ready, readFailed, settings.onboardingCompleted, library.status, start]);

  useEffect(() => {
    if (!tour.open || !step) return;
    const measure = (): void => {
      const element = step.anchor
        ? document.querySelector<HTMLElement>(`[data-tour="${step.anchor}"]`)
        : null;
      const rect = element?.getBoundingClientRect() ?? null;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      setPlacement(
        placeCard(
          rect ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height } : null,
          viewport,
          CARD_SIZE,
        ),
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [tour.open, step]);

  return (
    <OnboardingContext.Provider value={{ tour, start, next, prev, finish }}>
      {children}
      <TourOverlay
        tour={tour}
        step={step}
        total={tour.open ? TUTORIAL[tour.chapter].length : 0}
        placement={placement}
        onNext={next}
        onPrev={prev}
        onClose={finish}
        onContinueAdvanced={continueAdvanced}
      />
    </OnboardingContext.Provider>
  );
}

export function useOnboarding(): OnboardingState {
  const state = useContext(OnboardingContext);
  if (!state) throw new Error('useOnboarding 必须在 <OnboardingProvider> 内使用');
  return state;
}
