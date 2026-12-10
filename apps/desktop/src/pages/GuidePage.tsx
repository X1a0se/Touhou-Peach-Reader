import { useOnboarding } from '../onboarding/OnboardingProvider.js';
import { TUTORIAL, type TutorialChapter } from '../onboarding/steps.js';

const README_URL = 'https://github.com/X1a0se/Touhou-Peach-Reader#readme';

const CHAPTERS: ReadonlyArray<{
  id: TutorialChapter;
  eyebrow: string;
  heading: string;
}> = [
  { id: 'basic', eyebrow: `CHAPTER 01 · ${TUTORIAL.basic.length} 步`, heading: '基础' },
  { id: 'advanced', eyebrow: `CHAPTER 02 · ${TUTORIAL.advanced.length} 步`, heading: '进阶功能' },
];

export interface GuideContentProps {
  onReplay(chapter: TutorialChapter, index?: number): void;
}

/** 教程正文（纯 props，便于测试里不依赖 OnboardingProvider）。 */
export function GuideContent({ onReplay }: GuideContentProps) {
  return (
    <div className="flex flex-col gap-6">
      {CHAPTERS.map((chapter) => (
        <section
          key={chapter.id}
          className="tpr-paper-card p-6"
          aria-labelledby={`guide-${chapter.id}-heading`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <div className="tpr-font-mono-num text-[11.5px] font-semibold tracking-wider text-[var(--tpr-meta)]">
                {chapter.eyebrow}
              </div>
              <h2
                id={`guide-${chapter.id}-heading`}
                className="tpr-font-display mt-0.5 mb-0 text-[20px] font-bold text-[var(--tpr-fg)]"
              >
                {chapter.heading}
              </h2>
            </div>
            <button
              type="button"
              className="tpr-btn-secondary-accent min-h-[36px] px-3.5 text-[13.5px]"
              onClick={() => onReplay(chapter.id, 0)}
            >
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              <span>重新播放</span>
            </button>
          </div>

          <ol className="m-0 list-none divide-y divide-[var(--tpr-border-soft)] p-0">
            {TUTORIAL[chapter.id].map((step, index) => (
              <li
                key={step.id}
                className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className="tpr-font-mono-num mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[12px] font-bold text-[var(--tpr-accent-text)]">
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <h3 className="m-0 text-[15px] font-semibold text-[var(--tpr-fg)]">
                      {step.title}
                    </h3>
                    <p className="mt-0.5 mb-0 text-[13px] leading-relaxed text-[var(--tpr-muted)]">
                      {step.body}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 pl-9 sm:pl-0">
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                    onClick={() => onReplay(chapter.id, index)}
                  >
                    演示此步
                  </button>
                  {step.link ? (
                    <a
                      className="tpr-btn-secondary-accent min-h-[30px] px-3 text-[12.5px]"
                      href={`#${step.link.to}`}
                    >
                      {step.link.label} →
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}

      {/* Bottom README External Link */}
      <footer className="tpr-paper-well flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="text-[13.5px] text-[var(--tpr-fg-2)]">
          想了解书库格式规范、快捷键全表或常见问题？
        </div>
        <a
          href={README_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="tpr-btn-ghost min-h-[34px]"
        >
          <span>项目 README</span>
          <svg
            className="h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </svg>
        </a>
      </footer>
    </div>
  );
}

export function GuidePage() {
  const { start } = useOnboarding();
  return (
    <div className="mx-auto w-full max-w-[1040px]">
      <header className="mb-7">
        <h1 className="tpr-font-display m-0 text-[26px] font-bold leading-tight text-[var(--tpr-fg)]">
          新手教程
        </h1>
        <p className="mt-1.5 mb-0 text-[14px] text-[var(--tpr-muted)]">两章九步，随时可以重看。</p>
      </header>
      <GuideContent onReplay={start} />
    </div>
  );
}
