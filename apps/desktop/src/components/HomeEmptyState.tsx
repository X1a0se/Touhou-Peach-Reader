import { Button, DropZone, Panel } from '@tpr/ui';

export interface HomeEmptyStateProps {
  busy: boolean;
  onDownload(): void;
  onPick(): void;
  onFiles(files: File[]): void;
}

/**
 * 空书库首页（前端重构 Task 5）：先引导在线下载，再给本地导入入口。
 *
 * 在线下载不在首页复制一份逻辑——由调用方跳到 /import 完成。
 */
export function HomeEmptyState({ busy, onDownload, onPick, onFiles }: HomeEmptyStateProps) {
  return (
    <Panel className="flex flex-col gap-5 py-6">
      <div className="flex flex-col items-center gap-2 text-center">
        <h2 className="tpr-heading text-xl font-semibold text-foreground">书库还是空的</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          导入一份 .tpr 数据库包就能开始阅读；也可以直接下载官方数据库。
        </p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button variant="primary" disabled={busy} onClick={onDownload}>
            下载官方数据库
          </Button>
          <Button disabled={busy} onClick={onPick}>
            选择本地 .tpr 文件
          </Button>
        </div>
      </div>
      <DropZone busy={busy} onFiles={onFiles} onPick={onPick} />
    </Panel>
  );
}
