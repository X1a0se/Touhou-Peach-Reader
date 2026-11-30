import type { CollectionKey, Conflict, Decision, MergePreview, ProgressUpdate } from '@tpr/core';
import { Button, EmptyState, PageHeader, Panel, ProgressBar, StatTile } from '@tpr/ui';
import { useRef, useState } from 'react';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { mergeReceiptText } from '../library/receipt.js';
import { pickTprFile, readFileBytes, stageTprFile } from '../platform/files.js';
import { isTauri } from '../platform/index.js';

const COLLECTIONS: { key: CollectionKey; label: string }[] = [
  { key: 'authors', label: '作者' },
  { key: 'tags', label: '标签' },
  { key: 'articles', label: '文章' },
  { key: 'series', label: '系列' },
  { key: 'images', label: '图片' },
  { key: 'featured', label: '精选' },
  { key: 'credits', label: '鸣谢' },
];

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const collectionLabel = (key: CollectionKey): string =>
  COLLECTIONS.find((item) => item.key === key)?.label ?? key;

/** 冲突要用户裁决的原因：缺时间戳是最容易被误判成"没有变化"的一种。 */
const conflictReason = (kind: Conflict['kind']): string => {
  switch (kind) {
    case 'missing-timestamp-different-content':
      return '一方没有记录修改时间，无法按时间判定新旧，请选择要保留的版本。';
    case 'binary-different':
      return '图片字节不同，必须显式选择。';
    case 'note-different':
      return '鸣谢说明不同。';
    case 'order-different':
      return '排列顺序不同。';
    default:
      return '两侧修改时间相同但内容不同。';
  }
};

const timeLabel = (value: string | undefined): string => {
  if (!value) return '无记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '无记录';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

export function MergePage() {
  const services = useServices();
  const library = useLibraryContext();
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressUpdate | null>(null);
  // 浏览器预览没有原生文件对话框：用隐藏的 <input type="file"> 兜底，
  // 这样 dev:web 也能完整走一遍"选包 → 预览 → 合并"，进度条同样可见。
  const fileInput = useRef<HTMLInputElement | null>(null);

  const prepareFrom = async (path: string) => {
    setBusy(true);
    setProgress(null);
    let staged: string | null = null;
    try {
      if (preview) await services.merge.discard(preview);
      // 换包即刻丢掉旧的预览与裁决：准备失败时旧预览也不能再被提交。
      setPreview(null);
      setDecisions({});
      // 外部路径先复制进 app data；预览只保留解包目录，随后即可删掉暂存的 .tpr。
      staged = await stageTprFile(path);
      const next = await services.merge.prepare(staged, { onProgress: setProgress });
      setPreview(next);
      setDecisions({});
    } catch (cause) {
      setPreview(null);
      setDecisions({});
      setError(describe(cause));
    } finally {
      if (staged && staged !== path) {
        await services.platform.fs.remove(staged).catch(() => undefined);
      }
      setProgress(null);
      setBusy(false);
    }
  };

  const choose = async () => {
    setError(null);
    const path = await pickTprFile();
    if (path) await prepareFrom(path);
  };

  const cancel = async () => {
    if (preview) await services.merge.discard(preview);
    setPreview(null);
    setDecisions({});
  };

  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      const outcome = await services.merge.apply(preview, decisions, { onProgress: setProgress });
      await library.refresh();
      library.publishReceipt(
        'merge',
        mergeReceiptText(
          preview.result.report.incoming.name,
          {
            added: outcome.report.added.articles,
            updated: outcome.report.updated.articles,
            kept: outcome.report.kept.articles,
          },
          outcome.appliedConflicts,
        ),
      );
      setPreview(null);
      setDecisions({});
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  const report = preview?.result.report ?? null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="合并数据库"
        description="选一个 .tpr 与当前库按 id 归并：时间戳较新的版本胜出，同一时刻内容不同才需要你裁决。合并只改本地库，不会动对方的包。"
      />

      {error ? (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-300">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          onClick={() => {
            if (isTauri()) void choose();
            else fileInput.current?.click();
          }}
          disabled={busy}
        >
          {preview ? '换一个文件' : '选择要合并的 .tpr'}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".tpr"
          aria-label="选择要合并的 .tpr"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            void (async () => {
              setError(null);
              setBusy(true);
              setProgress(null);
              let staged: string | null = null;
              try {
                if (preview) await services.merge.discard(preview);
                setPreview(null);
                setDecisions({});
                // 浏览器预览没有原生路径：先把 .tpr 落进 app data，再走同一套解包流程。
                staged = services.platform.paths.join(
                  services.platform.paths.dataDir,
                  'imports',
                  `merge-input-${Date.now()}.tpr`,
                );
                await services.platform.fs.writeBytes(staged, await readFileBytes(file));
                const next = await services.merge.prepare(staged, { onProgress: setProgress });
                setPreview(next);
                setDecisions({});
              } catch (cause) {
                setPreview(null);
                setDecisions({});
                setError(describe(cause));
              } finally {
                // 预览只保留解包目录，暂存的 .tpr 用完即删
                if (staged) await services.platform.fs.remove(staged).catch(() => undefined);
                setProgress(null);
                setBusy(false);
              }
            })();
          }}
        />
        {preview ? (
          <>
            <Button onClick={() => void apply()} disabled={busy}>
              应用合并
            </Button>
            <Button variant="ghost" onClick={() => void cancel()} disabled={busy}>
              取消
            </Button>
          </>
        ) : null}
      </div>

      {progress ? (
        <Panel>
          <ProgressBar
            value={progress.fraction}
            etaMs={progress.etaMs}
            label={progress.label}
            {...(progress.detail !== undefined ? { detail: progress.detail } : {})}
          />
        </Panel>
      ) : null}

      {!preview ? (
        <EmptyState
          icon="⇄"
          title="还没有选择文件"
          description="合并前会先给你一份预览，确认后才写盘。"
        />
      ) : (
        <>
          <Panel>
            <h3 className="text-sm font-medium">
              预览：{report?.base.name} ← {report?.incoming.name}
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <StatTile label="数据库" value={report?.incoming.databaseId ?? ''} />
              <StatTile label="版本" value={report?.incoming.version ?? ''} />
              <StatTile label="冲突" value={String(report?.conflicts.length ?? 0)} />
              <StatTile label="疑似重复" value={String(report?.possibleDuplicates.length ?? 0)} />
            </div>
            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 font-medium">集合</th>
                  <th className="py-1 text-right font-medium">新增</th>
                  <th className="py-1 text-right font-medium">更新</th>
                  <th className="py-1 text-right font-medium">保留</th>
                </tr>
              </thead>
              <tbody>
                {COLLECTIONS.map(({ key, label }) => (
                  <tr key={key} className="border-t border-border/60">
                    <td className="py-1">{label}</td>
                    <td className="py-1 text-right text-emerald-600 dark:text-emerald-400">
                      {report?.added[key] ?? 0}
                    </td>
                    <td className="py-1 text-right text-sky-600 dark:text-sky-400">
                      {report?.updated[key] ?? 0}
                    </td>
                    <td className="py-1 text-right text-muted-foreground">{report?.kept[key] ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">冲突（{report?.conflicts.length ?? 0}）</h3>
              {report && report.conflicts.length > 0 ? (
                <Button
                  onClick={() => {
                    // 一次写全：遍历报告的冲突，全部改成“用对方”，不留半套裁决
                    const all: Record<string, Decision> = {};
                    for (const conflict of report.conflicts) all[conflict.conflictId] = 'take-incoming';
                    setDecisions(all);
                  }}
                  disabled={busy}
                >
                  全部采用对方
                </Button>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              默认保留本地版本；选择“用对方”才会把对方的实体与正文写进来。
            </p>
            {report && report.conflicts.length > 0 ? (
              <ul className="mt-3 flex flex-col gap-2">
                {report.conflicts.map((conflict) => (
                  <li
                    key={conflict.conflictId}
                    className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {collectionLabel(conflict.collection)} · {conflict.baseLabel}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        字段：{conflict.fields.join('、') || '—'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{conflictReason(conflict.kind)}</p>
                    {conflict.baseUpdatedAt || conflict.incomingUpdatedAt ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        本库：{timeLabel(conflict.baseUpdatedAt)} ｜ 对方：{timeLabel(conflict.incomingUpdatedAt)}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-4 text-xs">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          name={conflict.conflictId}
                          checked={(decisions[conflict.conflictId] ?? 'keep-base') === 'keep-base'}
                          onChange={() =>
                            setDecisions((prev) => ({ ...prev, [conflict.conflictId]: 'keep-base' }))
                          }
                        />
                        保留本地（{conflict.baseLabel}）
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          name={conflict.conflictId}
                          checked={decisions[conflict.conflictId] === 'take-incoming'}
                          onChange={() =>
                            setDecisions((prev) => ({ ...prev, [conflict.conflictId]: 'take-incoming' }))
                          }
                        />
                        用对方（{conflict.incomingLabel}）
                      </label>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">没有冲突，按时间戳合并即可。</p>
            )}
          </Panel>

          <section className="grid gap-4 md:grid-cols-2">
            <Panel>
              <h3 className="text-sm font-medium">疑似重复（{report?.possibleDuplicates.length ?? 0}）</h3>
              {report && report.possibleDuplicates.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {report.possibleDuplicates.map((item) => (
                    <li key={`${item.collection}-${item.normalizedName}`}>
                      {item.collection === 'authors' ? '作者' : '标签'}「{item.normalizedName}」：
                      {item.ids.join('、')}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">没有按名称撞车的实体。</p>
              )}
            </Panel>
            <Panel>
              <h3 className="text-sm font-medium">悬空引用（{report?.dangling.length ?? 0}）</h3>
              {report && report.dangling.length > 0 ? (
                <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-auto text-sm">
                  {report.dangling.map((issue, index) => (
                    <li key={`${issue.code}-${issue.entityId ?? ''}-${index}`}>{issue.message}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">所有引用都能解析。</p>
              )}
            </Panel>
          </section>
        </>
      )}
    </div>
  );
}
