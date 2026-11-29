import { Link, useRouteError } from 'react-router';

/** 把任意抛出物转成一行可读文本，避免错误页只显示 [object Object]。 */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return '未知错误';
  }
}

/**
 * 路由级错误页：任何页面崩溃都落到这里，而不是 react-router 默认的英文
 * 「Unexpected Application Error!」。书库数据在磁盘上，崩溃不会写坏它。
 */
export function ErrorPage() {
  const error = useRouteError();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-xl space-y-3 rounded-xl border border-border bg-surface/60 p-6 shadow-sm">
        <h1 className="text-lg font-semibold">这个页面出错了</h1>
        <p className="text-sm text-muted-foreground">
          界面遇到了一个未预料的问题，书库文件本身没有受影响。可以回到首页重试，或者重新加载窗口。
        </p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-strong/60 p-3 text-xs text-muted-foreground">
          {errorMessageOf(error)}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/"
            className="tpr-pressable rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
          >
            回到首页
          </Link>
          <button
            type="button"
            className="tpr-pressable rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-surface-strong"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      </div>
    </div>
  );
}
