import { afterEach, describe, expect, it } from 'vitest';
import type { TiebaFloor } from '../src/editor/import-tieba.js';
import {
  captureTiebaThread,
  setTiebaBrowserHost,
  type TiebaBrowserHost,
  type TiebaBrowserMessage,
  type TiebaCaptureEvent,
} from '../src/editor/tieba-browser.js';

const TID = '9000000001';

type Session = {
  sessionId: string;
  handler: ((message: TiebaBrowserMessage) => void) | null;
  closed: number;
};

function createHost(): { host: TiebaBrowserHost; sessions: Session[] } {
  const sessions: Session[] = [];
  const host: TiebaBrowserHost = {
    async open({ onMessage }) {
      const session: Session = {
        sessionId: 'session-' + String(sessions.length + 1),
        handler: onMessage,
        closed: 0,
      };
      sessions.push(session);
      return {
        sessionId: session.sessionId,
        async close() {
          session.closed += 1;
        },
      };
    },
  };
  return { host, sessions };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let settle: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function pageEvent(session: Session, page: number, floors: TiebaFloor[], totalPages?: number): TiebaBrowserMessage {
  const message: TiebaBrowserMessage = {
    sessionId: session.sessionId,
    tid: TID,
    kind: 'page',
    page,
    floors,
  };
  if (totalPages !== undefined) message.totalPages = totalPages;
  return message;
}

afterEach(() => {
  setTiebaBrowserHost(null);
});

describe('captureTiebaThread', () => {
  it('rejectsWrongThreadAndOutOfScopeNavigation', async () => {
    const { host, sessions } = createHost();
    setTiebaBrowserHost(host);
    const events: TiebaCaptureEvent[] = [];
    const done = deferred();
    const promise = captureTiebaThread(
      TID,
      (event) => events.push(event),
      done.promise,
      new AbortController().signal,
    );
    await flush();
    const session = sessions[0]!;

    session.handler!({
      sessionId: session.sessionId,
      tid: '111111',
      kind: 'page',
      page: 1,
      floors: [{ floor: 1, text: '别的帖子' }],
    });
    session.handler!(pageEvent(session, 1, [{ floor: 1, text: '本贴一楼' }], 2));
    expect(events.map((event) => (event.kind === 'page' ? event.page : -1))).toEqual([1]);

    session.handler!({ sessionId: session.sessionId, tid: TID, kind: 'denied' });
    await expect(promise).rejects.toThrow(/拒绝/);
    expect(session.closed).toBe(1);
    expect(events.at(-1)?.kind).toBe('denied');
  });

  it('ignoresClosedOrReplacedSession', async () => {
    const { host, sessions } = createHost();
    setTiebaBrowserHost(host);
    const events: TiebaCaptureEvent[] = [];
    const first = deferred();
    const a = captureTiebaThread(
      TID,
      (event) => events.push(event),
      first.promise,
      new AbortController().signal,
    );
    await flush();
    const sessionA = sessions[0]!;
    sessionA.handler!(pageEvent(sessionA, 1, [{ floor: 1, text: '一楼' }], 2));
    sessionA.handler!({ sessionId: sessionA.sessionId, tid: TID, kind: 'closed' });
    await expect(a).rejects.toThrow(/关闭/);
    expect(sessionA.closed).toBe(1);

    const before = events.length;
    sessionA.handler!(pageEvent(sessionA, 9, [{ floor: 9, text: '迟到' }], 2));
    expect(events.length).toBe(before);

    const second = deferred();
    const b = captureTiebaThread(
      TID,
      (event) => events.push(event),
      second.promise,
      new AbortController().signal,
    );
    await flush();
    const sessionB = sessions[1]!;
    sessionB.handler!(pageEvent(sessionA, 5, [{ floor: 5, text: '旧会话' }], 2));
    sessionB.handler!(pageEvent(sessionB, 2, [{ floor: 2, text: '二楼' }], 2));
    second.resolve();
    const thread = await b;
    expect(thread.floors.map((floor) => floor.floor)).toEqual([2]);
    expect(thread.crawledPages).toBe(1);
  });

  it('keepsDistinctPageNumbers', async () => {
    const { host, sessions } = createHost();
    setTiebaBrowserHost(host);
    const events: TiebaCaptureEvent[] = [];
    const done = deferred();
    const promise = captureTiebaThread(
      TID,
      (event) => events.push(event),
      done.promise,
      new AbortController().signal,
    );
    await flush();
    const session = sessions[0]!;

    session.handler!(pageEvent(session, 1, [
      { floor: 1, text: '甲' },
      { floor: 2, text: '乙' },
    ], 3));
    session.handler!(pageEvent(session, 3, [{ floor: 3, text: '丙' }], 3));
    session.handler!(pageEvent(session, 3, [{ floor: 99, text: '重复页' }], 3));
    session.handler!(pageEvent(session, 1, [{ floor: 98, text: '重复页' }], 3));

    expect(events.map((event) => (event.kind === 'page' ? event.page : -1))).toEqual([1, 3]);

    done.resolve();
    const thread = await promise;
    expect(thread.url).toBe('https://tieba.baidu.com/p/' + TID);
    expect(thread.totalPages).toBe(3);
    expect(thread.crawledPages).toBe(2);
    expect(thread.capturedPages).toEqual([1, 3]);
    expect(thread.floors.map((floor) => floor.floor)).toEqual([1, 2, 3]);
  });
});
