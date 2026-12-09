import { type DragEvent, useState } from 'react';

export interface HomeEmptyStateProps {
  busy: boolean;
  onDownload(): void;
  onPick(): void;
  onFiles(files: File[]): void;
}

/**
 * 无数据库导入态（空书库初始首页，对应 index.html Empty Library Onboarding）：
 * - 上方：欢迎主卡（先在线下载官方数据库，再本地选择 .tpr）+ 实体纸面拖拽导入热区
 * - 中部：快速开始三入口（获取社区书库包 / 翻阅新手教程 / 从本地创作起步）
 * - 下方：导入书库后将自动呈现的书房功能概览
 */
export function HomeEmptyState({ busy, onDownload, onPick, onFiles }: HomeEmptyStateProps) {
  const [dragOver, setDragOver] = useState(false);

  const handleDragOver = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!busy) setDragOver(true);
  };

  const handleDragLeave = () => {
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (busy) return;
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) onFiles(dropped);
  };

  return (
    <section className="flex flex-col gap-7" aria-label="未导入数据库引导">
      {/* 主欢迎卡 + .tpr 拖拽导入热区 */}
      <section className="tpr-paper-card p-6 sm:p-8" aria-labelledby="tprEmptyDbHeading">
        <div className="tpr-empty-hero-grid">
          {/* 左侧：欢迎文案与核心导入操作 */}
          <div className="flex flex-col justify-between gap-6">
            <div className="flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="tpr-empty-status-pill">尚未导入本地数据库</span>
                <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                  本地离线优先 · .tpr
                </span>
              </div>

              <h1
                id="tprEmptyDbHeading"
                className="tpr-font-display m-0 text-[26px] font-bold leading-snug text-[var(--tpr-fg)] sm:text-[30px]"
              >
                书案已备，静候第一部书库
              </h1>

              <p className="m-0 max-w-[540px] text-[14.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                当前尚未载入东方同人小说数据库。导入一份本地{' '}
                <code className="tpr-font-mono-num rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[13px] text-[var(--tpr-fg)]">
                  .tpr
                </code>{' '}
                归档包后，即可开启续读进度、书库抽卡拾遗、精选速览与全文标签检索；所有文本与进度均保存在本机，断网亦可随时阅读。
              </p>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="tpr-btn-primary"
                  disabled={busy}
                  onClick={onDownload}
                >
                  <svg
                    className="h-4 w-4 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <line x1="2" y1="12" x2="22" y2="12" />
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                  </svg>
                  <span>下载官方数据库</span>
                </button>

                <button
                  type="button"
                  className="tpr-btn-secondary-accent"
                  disabled={busy}
                  onClick={onPick}
                >
                  <svg
                    className="h-4 w-4 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  <span>选择本地 .tpr 文件</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[var(--tpr-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <svg
                    className="h-3.5 w-3.5 shrink-0 text-[var(--tpr-success)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <polyline points="9 12 11 14 15 10" />
                  </svg>
                  导入自动校验完整性，异常可回滚
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <svg
                    className="h-3.5 w-3.5 shrink-0 text-[var(--tpr-muted)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                  纯本地存储，无云端账号依赖
                </span>
              </div>
            </div>
          </div>

          {/* 右侧：实体纸面拖拽导入区 */}
          <button
            type="button"
            disabled={busy}
            className={`tpr-empty-dropzone ${dragOver ? 'is-dragover' : ''}`}
            aria-label="将 .tpr 书库文件拖入此处，或点击选择本地文件"
            onClick={onPick}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {/* Content SVG: 素笺开卷印章图标 */}
            <svg width="56" height="56" viewBox="0 0 56 56" fill="none" aria-hidden="true">
              <rect
                x="4"
                y="4"
                width="48"
                height="48"
                rx="12"
                fill="var(--tpr-surface)"
                stroke="var(--tpr-border)"
                strokeWidth="1.25"
              />
              <path
                d="M16 18.5C16 17.67 16.67 17 17.5 17H24.5C26.43 17 28 18.57 28 20.5V38.5C28 37.12 26.88 36 25.5 36H17.5C16.67 36 16 35.33 16 34.5V18.5Z"
                stroke="var(--tpr-fg-2)"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M40 18.5C40 17.67 39.33 17 38.5 17H31.5C29.57 17 28 18.57 28 20.5V38.5C28 37.12 29.12 36 30.5 36H38.5C39.33 36 40 35.33 40 34.5V18.5Z"
                stroke="var(--tpr-fg-2)"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <rect x="31" y="13" width="6" height="10" rx="1.5" fill="var(--tpr-accent)" />
              <line
                x1="20"
                y1="23"
                x2="24.5"
                y2="23"
                stroke="var(--tpr-muted)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <line
                x1="20"
                y1="27"
                x2="24.5"
                y2="27"
                stroke="var(--tpr-muted)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <line
                x1="31.5"
                y1="27"
                x2="36"
                y2="27"
                stroke="var(--tpr-muted)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>

            <div className="flex max-w-[280px] flex-col gap-1">
              <div className="tpr-font-display text-[16px] font-bold text-[var(--tpr-fg)]">
                {busy ? '正在导入书库…' : '拖入 .tpr 书库包至此'}
              </div>
              <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
                支持完整书库包与精简文本包，点击区域亦可直接浏览本地文件
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* 建库与上手三入口 */}
      <section aria-labelledby="tprEmptyPathsHeading">
        <div className="mb-3.5 flex items-baseline justify-between gap-3">
          <h2
            id="tprEmptyPathsHeading"
            className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
          >
            快速开始
          </h2>
          <span className="text-[12.5px] text-[var(--tpr-muted)]">任选以下方式完成首次建库</span>
        </div>

        <div className="tpr-empty-paths-grid">
          <article className="tpr-paper-card tpr-empty-path-card">
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="tpr-empty-step-badge">01</span>
                <svg
                  className="h-[18px] w-[18px] text-[var(--tpr-muted)]"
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
              </div>
              <h3 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                获取社区书库包
              </h3>
              <p className="m-0 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                前往导入页填入 GitHub 仓库或 Release 链接，一键拉取并校验最新离线同人书库。
              </p>
            </div>
            <div className="border-t border-[var(--tpr-border-soft)] pt-2">
              <a
                href="#/import"
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
              >
                <span>前往导入与合并</span>
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </a>
            </div>
          </article>

          <article className="tpr-paper-card tpr-empty-path-card">
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="tpr-empty-step-badge">02</span>
                <svg
                  className="h-[18px] w-[18px] text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                  <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                </svg>
              </div>
              <h3 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                翻阅新手教程
              </h3>
              <p className="m-0 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                三分钟了解 .tpr 书库结构、双类标签检索、增量合并以及阅读器排版偏好配置。
              </p>
            </div>
            <div className="border-t border-[var(--tpr-border-soft)] pt-2">
              <a
                href="#/guide"
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
              >
                <span>查看新手教程</span>
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </a>
            </div>
          </article>

          <article className="tpr-paper-card tpr-empty-path-card">
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="tpr-empty-step-badge">03</span>
                <svg
                  className="h-[18px] w-[18px] text-[var(--tpr-muted)]"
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
              </div>
              <h3 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                从本地创作起步
              </h3>
              <p className="m-0 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                不依赖外部书库，直接在内置编辑器新建短篇或系列章节，随时导出分享为 .tpr 包。
              </p>
            </div>
            <div className="border-t border-[var(--tpr-border-soft)] pt-2">
              <a
                href="#/editor"
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
              >
                <span>打开编辑器</span>
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </a>
            </div>
          </article>
        </div>
      </section>

      {/* 导入后将解锁的首页书房模块概览 */}
      <section
        className="tpr-paper-stage flex flex-col gap-4 p-5 sm:p-6"
        aria-labelledby="tprEmptyUnlockHeading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="tpr-cover-seal" aria-hidden="true">
              桃
            </span>
            <h2
              id="tprEmptyUnlockHeading"
              className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]"
            >
              导入书库后，首页将自动呈现以下内容
            </h2>
          </div>
          <span className="text-[12px] text-[var(--tpr-muted)]">书房功能概览</span>
        </div>

        <div className="tpr-empty-preview-grid">
          <div className="tpr-empty-preview-item">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--tpr-fg)]">
              <svg
                className="h-[15px] w-[15px] shrink-0 text-[var(--tpr-accent-text)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 14" />
              </svg>
              <span>继续阅读</span>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
              自动衔接上次读到的章节与字数进度，一键直达正文阅读器。
            </p>
          </div>

          <div className="tpr-empty-preview-item">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--tpr-fg)]">
              <svg
                className="h-[15px] w-[15px] shrink-0 text-[var(--tpr-accent-text)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
              </svg>
              <span>随便看看 · 书库拾遗</span>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
              按全部、短篇或系列卡池单抽与十连巡礼，随时邂逅馆藏佳作。
            </p>
          </div>

          <div className="tpr-empty-preview-item">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--tpr-fg)]">
              <svg
                className="h-[15px] w-[15px] shrink-0 text-[var(--tpr-accent-text)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3l2.2 5.4L20 9.2l-4.4 3.8 1.3 5.7L12 15.8 7.1 18.7l1.3-5.7L4 9.2l5.8-.8L12 3z" />
              </svg>
              <span>精选速览与标签速筛</span>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
              呈现编者荐语与角色 / 剧情双类标签，点击任意标签即可联动全文搜索。
            </p>
          </div>
        </div>
      </section>
    </section>
  );
}
