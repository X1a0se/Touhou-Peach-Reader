/**
 * 「AI 智能导入」的贴吧浏览器协助采集层。
 *
 * 贴吧 PC 页是虚拟列表、纯 HTTP 一律 403，正文只能从带 sign 的 page_pc 响应里
 * 截获，所以采集必须借一个可见的 WebView2 窗口：用户自己登录、翻页，
 * 窗口把「待导入帖」的页面数据回传，这里只负责会话隔离、页号去重和取消。
 *
 * 窗口实现由原生层注入（TiebaBrowserHost）；默认没有实现，直链入口保持关闭，
 * 面板里显示「导入贴吧采集结果」这条文件回退路径。
 */

import {
  normalizeTiebaText,
  type TiebaFloor,
  type TiebaThread,
} from './import-tieba.js';

/** 原生窗口回传的一条消息；tid 用来拒绝别的帖子的响应。 */
export type TiebaBrowserMessage =
  | {
      sessionId: string;
      tid: string;
      kind: 'page';
      page: number;
      totalPages?: number;
      floors: TiebaFloor[];
    }
  | { sessionId: string; tid: string; kind: 'closed' | 'denied' | 'timeout' };

export type TiebaCaptureEvent =
  | { sessionId: string; kind: 'page'; page: number; totalPages?: number }
  | { sessionId: string; kind: 'closed' | 'denied' | 'timeout' };

export interface TiebaBrowserSession {
  sessionId: string;
  close(): Promise<void>;
}

export interface TiebaBrowserHost {
  /** 打开一个可见、无编辑器桥接能力的窗口，并把消息回调接到这里。 */
  open(input: {
    tid: string;
    onMessage: (message: TiebaBrowserMessage) => void;
  }): Promise<TiebaBrowserSession>;
}

let host: TiebaBrowserHost | null = null;

export function setTiebaBrowserHost(next: TiebaBrowserHost | null): void {
  host = next;
}

/** 面板据此决定是否显示「通过浏览器导入」；没注入原生窗口时不显示。 */
export function hasTiebaBrowserHost(): boolean {
  return host !== null;
}

function cancelled(): Error {
  const error = new Error('已取消导入');
  error.name = 'AbortError';
  return error;
}

function noHost(): Error {
  return new Error(
    '贴吧浏览器协助导入还没启用；请先用技能脚本采集，再选「导入贴吧采集结果」',
  );
}

const REASONS: Record<string, string> = {
  closed: '贴吧窗口被关闭，采集已停止',
  denied: '贴吧拒绝了这次访问（可能需要登录或验证码），请改用采集文件导入',
  timeout: '贴吧窗口等待超时，采集已停止',
};

/**
 * 启动一次可见窗口采集：只收当前帖的页面数据，按页号去重，按楼层号去重。
 *
 * finish 由面板的「用已采集内容预览」触发；窗口关闭、拒绝或超时会立即以错误结束。
 */
export async function captureTiebaThread(
  tid: string,
  onEvent: (event: TiebaCaptureEvent) => void,
  finish: Promise<void>,
  signal: AbortSignal,
): Promise<TiebaThread> {
  if (signal.aborted) throw cancelled();
  const currentHost = host;
  if (currentHost === null) throw noHost();

  const pages = new Map<number, TiebaFloor[]>();
  const floors = new Map<number, TiebaFloor>();
  let totalPages: number | undefined;
  let sessionId = '';
  let settled: 'finish' | 'closed' | 'denied' | 'timeout' | 'abort' | null = null;
  let rejectFn: (error: Error) => void = () => {};
  const done = new Promise<never>((_resolve, reject) => {
    rejectFn = reject;
  });

  const session = await currentHost.open({
    tid,
    onMessage: (message) => {
      if (settled !== null) return;
      if (message.sessionId !== sessionId) return;
      if (message.tid !== tid) return;
      if (message.kind !== 'page') {
        settled = message.kind;
        rejectFn(new Error(REASONS[message.kind] ?? '贴吧窗口已停止'));
        onEvent({ sessionId, kind: message.kind });
        return;
      }

      const page = Number(message.page);
      if (!Number.isFinite(page)) return;
      const total = message.totalPages === undefined ? undefined : Number(message.totalPages);
      if (total !== undefined && Number.isFinite(total)) {
        totalPages = totalPages === undefined ? total : Math.max(totalPages, total);
      }
      if (pages.has(page)) return;
      onEvent(
        totalPages === undefined
          ? { sessionId, kind: 'page', page }
          : { sessionId, kind: 'page', page, totalPages },
      );

      const normalized: TiebaFloor[] = [];
      for (const floor of message.floors ?? []) {
        const no = Number(floor.floor);
        if (!Number.isFinite(no) || floors.has(no)) continue;
        const text = normalizeTiebaText(floor.text ?? '');
        const images = (floor.images ?? []).filter(
          (image) => typeof image.url === 'string' && image.url.trim() !== '',
        );
        if (text === '' && images.length === 0) continue;
        const kept: TiebaFloor = { ...floor, floor: no, text };
        if (images.length > 0) kept.images = images;
        floors.set(no, kept);
        normalized.push(kept);
      }
      pages.set(page, normalized);
    },
  });
  sessionId = session.sessionId;

  const close = async (): Promise<void> => {
    try {
      await session.close();
    } catch {
      // 窗口已经关掉时 close 可能失败，这里不覆盖主错误。
    }
  };

  const abortListener = (): void => {
    if (settled !== null) return;
    settled = 'abort';
    rejectFn(cancelled());
  };
  signal.addEventListener('abort', abortListener, { once: true });

  const cleanup = async (): Promise<void> => {
    signal.removeEventListener('abort', abortListener);
    await close();
  };

  const outcome = await Promise.race([
    finish.then(() => 'finish' as const),
    done,
  ]).finally(cleanup);

  if (outcome !== 'finish') throw new Error('贴吧采集已停止');
  if (settled !== null) {
    const error = new Error(REASONS[settled] ?? '贴吧窗口已停止');
    throw error;
  }
  const ordered = [...floors.keys()].sort((left, right) => left - right);
  const capturedPages = [...pages.keys()].sort((left, right) => left - right);
  if (ordered.length === 0) {
    throw new Error('贴吧窗口没有采集到楼主的内容，请确认已翻到有正文的页面');
  }
  return {
    tid,
    url: 'https://tieba.baidu.com/p/' + tid,
    totalPages: totalPages ?? capturedPages.length,
    crawledPages: capturedPages.length,
    capturedPages,
    floors: ordered.map((no) => floors.get(no)!),
  };
}
