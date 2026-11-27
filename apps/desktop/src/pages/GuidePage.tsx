import { PageHeader, Panel } from '@tpr/ui';
import { useOnboarding } from '../onboarding/OnboardingProvider.js';
import { TUTORIAL, type TutorialChapter } from '../onboarding/steps.js';

const README_URL = 'https://github.com/X1a0se/Touhou-Peach-Reader#readme';

const CHAPTERS: ReadonlyArray<{ id: TutorialChapter; heading: string }> = [
  { id: 'basic', heading: '基础' },
  { id: 'advanced', heading: '进阶功能' },
];

export interface GuideContentProps {
  onReplay(chapter: TutorialChapter): void;
}

/** 教程正文（纯 props，便于测试里不依赖 OnboardingProvider）。 */
export function GuideContent({ onReplay }: GuideContentProps) {
  return (
    <div className="flex flex-col gap-6">
      {CHAPTERS.map((chapter) => (
        <Panel key={chapter.id} className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="tpr-heading text-xl font-semibold tracking-tight">{chapter.heading}</h2>
            <button
              type="button"
              className="tpr-pressable rounded-[var(--radius)] border border-border px-3 py-1.5 text-sm hover:bg-muted"
              onClick={() => onReplay(chapter.id)}
            >
              重新播放
            </button>
          </div>
          <div className="flex flex-col gap-5">
            {TUTORIAL[chapter.id].map((step, index) => (
              <div key={step.id} className="flex flex-col gap-1.5">
                <h3 className="tpr-heading text-base font-semibold">{step.title}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                {step.link && (
                  <a
                    className="text-sm text-primary underline-offset-4 hover:underline"
                    href={`#${step.link.to}`}
                  >
                    去看看 →
                  </a>
                )}
              </div>
            ))}
          </div>
        </Panel>
      ))}
      <p className="text-xs text-muted-foreground">
        更多说明见{' '}
        <a className="underline underline-offset-4" href={README_URL} target="_blank" rel="noreferrer">
          项目 README
        </a>
        。
      </p>
    </div>
  );
}

export function GuidePage() {
  const { start } = useOnboarding();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="新手教程" description="两章九步，随时可以重看。" />
      <GuideContent onReplay={start} />
    </div>
  );
}
