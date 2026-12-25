import { Link, useNavigate } from 'react-router';
import { HomeEmptyState } from '../components/HomeEmptyState.js';
import { ContinueReadingBanner } from '../components/home/ContinueReadingBanner.js';
import { CuratedPicksGrid } from '../components/home/CuratedPicksGrid.js';
import { GachaDiscoveryStage } from '../components/home/GachaDiscoveryStage.js';
import { DelayedSkeleton } from '../components/motion/PaperSkeletons.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { readFileBytes } from '../library/useLibrary.js';
import { useReading } from '../reading/ReadingProvider.js';

const formatCount = (value: number | undefined): string =>
  value === undefined ? '—' : String(value);

export function HomePage() {
  const library = useLibraryContext();
  const {
    importBytes,
    exportAll,
    pickAndImport,
    guardOverwrite,
    hasUnexportedLocalEdits,
    busy,
    snapshot,
    status,
  } = library;
  const navigate = useNavigate();
  const { history, removeHistory } = useReading();

  return (
    <div className="flex flex-col gap-8">
      {library.error !== null ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] px-4 py-3 text-[13.5px] text-[var(--tpr-danger-fg)]"
        >
          {library.error}
        </div>
      ) : null}

      {status === 'loading' ? <DelayedSkeleton active variant="grid" count={4} /> : null}

      {status === 'empty' ? (
        <HomeEmptyState
          busy={busy}
          onDownload={() => navigate('/import')}
          onPick={() => {
            guardOverwrite({
              sourceLabel: '从本地选择 .tpr 数据库导入',
              onProceed: () => pickAndImport(),
            });
          }}
          onFiles={(files) => {
            const file = files[0];
            if (!file) return;
            guardOverwrite({
              sourceLabel: '拖入本地 .tpr 数据库导入',
              onProceed: () => readFileBytes(file).then(importBytes),
            });
          }}
        />
      ) : null}

      {status === 'ready' && snapshot ? (
        <>
          {/* 区块一：顶部「继续阅读」横幅（含最近记录正常续读 & 失效态） */}
          <ContinueReadingBanner
            snapshot={snapshot}
            history={history}
            onRemoveHistory={removeHistory}
          />

          {/* 区块二：核心「随便看看」抽卡发现区 */}
          <GachaDiscoveryStage snapshot={snapshot} />

          {/* 区块三：底部「精选速览」（无精选时回退最近更新） */}
          <CuratedPicksGrid snapshot={snapshot} />

          {/* 区块四：底部「当前数据库概览与快捷导出条」（书尾清册风格，对齐 index.html） */}
          <section aria-labelledby="tprDbOverviewHeading">
            <div className="tpr-paper-card tpr-db-overview-strip">
              <div className="tpr-db-overview-head">
                <div className="tpr-db-identity">
                  <div className="tpr-db-identity-mark" aria-hidden="true">
                    <svg
                      className="h-[18px] w-[18px] shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <ellipse cx="12" cy="5" rx="9" ry="3" />
                      <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
                      <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        id="tprDbOverviewHeading"
                        className="tpr-font-display tpr-truncate m-0 text-[15.5px] font-bold text-[var(--tpr-fg)]"
                      >
                        {snapshot.manifest.name}
                      </h2>
                      {hasUnexportedLocalEdits ? (
                        <span className="tpr-coll-badge tpr-coll-badge--warn">有未导出编辑</span>
                      ) : (
                        <span className="tpr-db-status-dot">离线就绪</span>
                      )}
                    </div>
                    <div className="tpr-font-mono-num tpr-truncate mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                      更新于 {snapshot.manifest.updatedAt.slice(0, 10)} · 本地 .tpr 归档清册
                    </div>
                  </div>
                </div>

                <div className="tpr-db-overview-actions">
                  <Link to="/export" className="tpr-btn-ghost no-underline">
                    <svg
                      className="h-3.5 w-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="9 11 12 14 22 4" />
                      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                    </svg>
                    <span>选择导出</span>
                  </Link>
                  <button
                    type="button"
                    className="tpr-btn-secondary-accent tpr-btn-sm shrink-0"
                    disabled={busy}
                    onClick={() => void exportAll()}
                  >
                    <svg
                      className="h-3.5 w-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                    <span>导出全库 .tpr</span>
                  </button>
                </div>
              </div>

              <dl className="tpr-db-stats-ledger m-0" aria-label="当前数据库条目统计">
                {(
                  [
                    ['文章', snapshot.manifest.counts.articles, '篇'],
                    ['系列', snapshot.manifest.counts.series, '部'],
                    ['作者', snapshot.manifest.counts.authors, '位'],
                    ['标签', snapshot.manifest.counts.tags, '枚'],
                    ['图片', snapshot.manifest.counts.images, '张'],
                    ['鸣谢', snapshot.manifest.counts.credits, '项'],
                  ] as const
                ).map(([label, value, unit]) => (
                  <div key={label} className="tpr-db-stat-cell">
                    <dd className="tpr-db-stat-value m-0">
                      <span>{formatCount(value)}</span>
                      <span className="tpr-db-stat-unit">{unit}</span>
                    </dd>
                    <dt className="tpr-db-stat-label">{label}</dt>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          {library.warnings.length > 0 ? (
            <section className="rounded-xl border border-[var(--tpr-warn-border)] bg-[var(--tpr-warn-soft)] p-4">
              <h3 className="m-0 text-[13.5px] font-semibold text-[var(--tpr-warn-fg)]">
                导入提示（{library.warnings.length}）
              </h3>
              <ul className="mt-2 mb-0 flex flex-col gap-1 pl-0 text-[12px] text-[var(--tpr-fg-2)]">
                {library.warnings.slice(0, 6).map((warning, index) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: 警告可能重复，无唯一 id
                    key={`${warning.code}-${index}`}
                    className="tpr-font-mono-num list-none"
                  >
                    {warning.code}: {warning.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {snapshot.articles.length === 0 ? (
            <section className="tpr-paper-card flex flex-col items-center gap-3 p-8 text-center">
              <h3 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
                这篇数据库还没有文章
              </h3>
              <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">
                去编辑器新建一篇，或用合并功能把别的包并进来。
              </p>
              <Link to="/editor" className="tpr-btn-primary mt-1 min-h-[36px] px-4 text-[13.5px]">
                打开编辑器
              </Link>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
