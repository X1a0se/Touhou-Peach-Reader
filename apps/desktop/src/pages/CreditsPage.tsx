import { useState } from 'react';
import { Link } from 'react-router';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

export function CreditsPage() {
  const services = useServices();
  const { snapshot, status } = useLibraryContext();
  const [error, setError] = useState<string | null>(null);
  const credits = snapshot?.credits ?? [];
  const dbName = snapshot?.manifest.name ?? '当前数据库';

  const open = async (link: string): Promise<void> => {
    setError(null);
    try {
      await services.platform.opener.openExternal(link);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[880px]">
      {/* 一、页头 */}
      <header className="mb-6">
        <h1 className="tpr-font-display m-0 text-[28px] font-bold leading-[1.35] text-[var(--tpr-fg)]">
          特别鸣谢
        </h1>
        <p className="mt-2 mb-0 text-[14px] leading-[1.65] text-[var(--tpr-muted)]">
          来自当前数据库的 <span className="tpr-inline-code-pill">credits.json</span>
          ，随库更新；数据库作者可以在这里署名。
        </p>
      </header>

      {/* 条件态：外链错误提示条 */}
      {error ? (
        <div className="tpr-error-banner mb-5" role="alert" aria-live="assertive">
          <div className="flex min-w-0 items-start gap-2.5">
            <svg
              className="mt-0.5 h-[17px] w-[17px] shrink-0 text-[var(--tpr-danger)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold leading-snug">
                无法在系统浏览器中打开外部链接
              </div>
              <p className="mt-1 mb-0 break-words text-[13px] opacity-90">{error}</p>
            </div>
          </div>
          <button
            type="button"
            className="tpr-error-dismiss-btn"
            aria-label="关闭错误提示"
            title="关闭提示"
            onClick={() => setError(null)}
          >
            <svg
              className="h-[15px] w-[15px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ) : null}

      {status !== 'ready' ? (
        /* 三、空状态 A：未打开数据库 */
        <section className="tpr-paper-card tpr-empty-state-panel" aria-labelledby="emptyNoDbTitle">
          <svg
            width="72"
            height="72"
            viewBox="0 0 72 72"
            fill="none"
            aria-hidden="true"
            className="mb-5"
          >
            <rect
              x="10"
              y="14"
              width="52"
              height="44"
              rx="8"
              fill="var(--tpr-surface-warm)"
              stroke="var(--tpr-border)"
              strokeWidth="1.5"
            />
            <path d="M10 26H62" stroke="var(--tpr-border)" strokeWidth="1.5" />
            <circle cx="18" cy="20" r="2" fill="var(--tpr-muted)" opacity="0.55" />
            <circle cx="25" cy="20" r="2" fill="var(--tpr-muted)" opacity="0.55" />
            <path
              d="M36 35V49"
              stroke="var(--tpr-accent-text)"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <path
              d="M30.5 40.5L36 35L41.5 40.5"
              stroke="var(--tpr-accent-text)"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M26 51H46"
              stroke="var(--tpr-border)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeDasharray="3 3"
            />
          </svg>

          <h2
            id="emptyNoDbTitle"
            className="tpr-font-display m-0 text-[20px] font-bold leading-[1.35] text-[var(--tpr-fg)]"
          >
            还没有打开数据库
          </h2>
          <p className="mt-2.5 mb-0 max-w-[380px] text-[14px] leading-[1.65] text-[var(--tpr-muted)]">
            先导入一个 <span className="tpr-inline-code-pill">.tpr</span>{' '}
            包，这里会显示它的鸣谢名单。
          </p>

          <div className="mt-6">
            <Link to="/import" className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]">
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
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>去导入</span>
            </Link>
          </div>
        </section>
      ) : credits.length === 0 ? (
        /* 四、空状态 B：当前库未填写鸣谢 */
        <section
          className="tpr-paper-card tpr-empty-state-panel"
          aria-labelledby="emptyCreditsTitle"
        >
          <svg
            width="72"
            height="72"
            viewBox="0 0 72 72"
            fill="none"
            aria-hidden="true"
            className="mb-5"
          >
            <path
              d="M16 18C16 15.7909 17.7909 14 20 14H50C52.2091 14 54 15.7909 54 18V54C54 56.2091 52.2091 58 50 58H20C17.7909 58 16 56.2091 16 54V18Z"
              fill="var(--tpr-surface-warm)"
              stroke="var(--tpr-border)"
              strokeWidth="1.5"
            />
            <path d="M23 14V58" stroke="var(--tpr-border)" strokeWidth="1.5" />
            <path
              d="M44 14V29L40.5 26.2L37 29V14"
              fill="var(--tpr-accent-soft)"
              stroke="var(--tpr-accent-border)"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <line
              x1="30"
              y1="38"
              x2="46"
              y2="38"
              stroke="var(--tpr-muted)"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.5"
            />
            <line
              x1="30"
              y1="45"
              x2="42"
              y2="45"
              stroke="var(--tpr-muted)"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.35"
            />
          </svg>

          <h2
            id="emptyCreditsTitle"
            className="tpr-font-display m-0 text-[20px] font-bold leading-[1.35] text-[var(--tpr-fg)]"
          >
            这个数据库没有填写鸣谢
          </h2>
          <p className="mt-2.5 mb-0 max-w-[360px] text-[14px] leading-[1.65] text-[var(--tpr-muted)]">
            编辑器的「鸣谢」页签可以补上。
          </p>
        </section>
      ) : (
        /* 二、有数据态：纸感大面板 + 细分隔线致谢名单 */
        <section className="tpr-paper-card overflow-hidden" aria-labelledby="creditsListHeading">
          <div className="tpr-colophon-header">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tpr-accent)]"
                aria-hidden="true"
              />
              <h2
                id="creditsListHeading"
                className="tpr-font-display tpr-truncate m-0 text-[15px] font-bold text-[var(--tpr-fg)]"
              >
                {dbName} · 署名录
              </h2>
            </div>
            <div className="tpr-font-mono-num flex shrink-0 items-center gap-3 text-[12px] text-[var(--tpr-muted)]">
              <span>credits.json</span>
              <span className="text-[var(--tpr-border)]" aria-hidden="true">
                ·
              </span>
              <span>共 {credits.length} 条署名</span>
            </div>
          </div>

          <ul className="m-0 list-none divide-y divide-[var(--tpr-border-soft)] p-0">
            {credits.map((credit, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: 鸣谢条目没有 id，允许同名不同分工
                key={`${credit.name}-${index}`}
                className="tpr-credit-row"
              >
                <div className="tpr-credit-row-main">
                  <div className="tpr-credit-row-head">
                    <span className="tpr-credit-name">{credit.name}</span>
                    {credit.role ? <span className="tpr-role-pill">{credit.role}</span> : null}
                  </div>
                  {credit.note ? <p className="tpr-credit-note">{credit.note}</p> : null}
                </div>

                {credit.link ? (
                  <div className="tpr-credit-row-action">
                    <button
                      type="button"
                      className="tpr-btn-link-ghost"
                      aria-label={`打开 ${credit.name} 的外部链接`}
                      title={credit.link}
                      onClick={() => void open(credit.link ?? '')}
                    >
                      <span>打开链接</span>
                      <svg
                        className="tpr-link-arrow h-[13px] w-[13px] shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.85"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <line x1="7" y1="17" x2="17" y2="7" />
                        <polyline points="7 7 17 7 17 17" />
                      </svg>
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
