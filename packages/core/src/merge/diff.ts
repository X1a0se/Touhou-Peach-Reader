/**
 * 轻量行级文本 Diff 算法（无外部依赖），用于合并冲突裁决时展示标题、简介、正文等差异。
 *
 * 策略：
 * 1. 统一换行符（CRLF/CR → LF），先剥离首尾相同行以大幅缩小计算规模；
 * 2. 中间段使用 Myers O(ND) 算法求最短编辑脚本（设 maxEditDistance 上限防极端长文卡顿）；
 * 3. 超出编辑距离上限时安全回退为「删去旧中间段 + 新增新中间段」，标记 `truncated: true`；
 * 4. 按 `contextLines` 折叠未改动上下文，生成可直接渲染的 `DiffHunk[]`。
 */
import type { Conflict } from './merge.js';

export type DiffLineKind = 'context' | 'added' | 'removed';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 本库（左侧）行号，1-based；新增行为 null。 */
  baseLine: number | null;
  /** 对方（右侧）行号，1-based；删除行为 null。 */
  incomingLine: number | null;
}

export interface DiffHunk {
  baseStart: number;
  baseCount: number;
  incomingStart: number;
  incomingCount: number;
  lines: DiffLine[];
}

export interface LineDiffResult {
  lines: DiffLine[];
  hunks: DiffHunk[];
  added: number;
  removed: number;
  hasChanges: boolean;
  truncated: boolean;
}

export interface LineDiffOptions {
  /** 每个变更片段前后保留的上下文行数，默认 2。 */
  contextLines?: number;
  /** Myers 搜索最大编辑距离，超出后对剩余中间段回退为整块替换，默认 1500。 */
  maxEditDistance?: number;
}

export interface ConflictFieldDiff {
  field: string;
  label: string;
  diff: LineDiffResult;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n?/gu, '\n').split('\n');
}

type RawOp = { kind: DiffLineKind; text: string };

/** Myers O(ND) 行级差分；若编辑距离超过 maxD 返回 null 由调用方回退。 */
function myersDiff(a: readonly string[], b: readonly string[], maxD: number): RawOp[] | null {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(n + m, maxD);
  const offset = limit;
  const v = new Int32Array(2 * limit + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const idx = k + offset;
      let x: number;
      if (k === -d || (k !== d && (v[idx - 1] ?? 0) < (v[idx + 1] ?? 0))) {
        x = v[idx + 1] ?? 0;
      } else {
        x = (v[idx - 1] ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[idx] = x;
      if (x >= n && y >= m) {
        return backtrackMyers(trace, a, b, d, offset);
      }
    }
  }
  return null;
}

function backtrackMyers(
  trace: readonly Int32Array[],
  a: readonly string[],
  b: readonly string[],
  finalD: number,
  offset: number,
): RawOp[] {
  const ops: RawOp[] = [];
  let x = a.length;
  let y = b.length;

  for (let d = finalD; d > 0; d -= 1) {
    const prev = trace[d];
    if (!prev) break;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && (prev[k - 1 + offset] ?? 0) < (prev[k + 1 + offset] ?? 0))) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[prevK + offset] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ kind: 'context', text: a[x] ?? '' });
    }
    if (x === prevX) {
      y -= 1;
      ops.push({ kind: 'added', text: b[y] ?? '' });
    } else {
      x -= 1;
      ops.push({ kind: 'removed', text: a[x] ?? '' });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    ops.push({ kind: 'context', text: a[x] ?? '' });
  }
  while (x > 0) {
    x -= 1;
    ops.push({ kind: 'removed', text: a[x] ?? '' });
  }
  while (y > 0) {
    y -= 1;
    ops.push({ kind: 'added', text: b[y] ?? '' });
  }

  ops.reverse();
  return ops;
}

function buildHunks(lines: readonly DiffLine[], contextLines: number): DiffHunk[] {
  const changeIndexes: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.kind !== 'context') changeIndexes.push(i);
  }
  if (changeIndexes.length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndexes) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  return ranges.map(({ start, end }) => {
    const slice = lines.slice(start, end + 1);
    const firstBase = slice.find((line) => line.baseLine !== null)?.baseLine ?? 0;
    const firstIncoming = slice.find((line) => line.incomingLine !== null)?.incomingLine ?? 0;
    let baseCount = 0;
    let incomingCount = 0;
    for (const line of slice) {
      if (line.kind !== 'added') baseCount += 1;
      if (line.kind !== 'removed') incomingCount += 1;
    }
    return {
      baseStart: firstBase,
      baseCount,
      incomingStart: firstIncoming,
      incomingCount,
      lines: slice,
    };
  });
}

/** 计算两段文本的行级差异。 */
export function diffLines(
  baseText: string,
  incomingText: string,
  options: LineDiffOptions = {},
): LineDiffResult {
  const contextLines = Math.max(0, options.contextLines ?? 2);
  const maxEditDistance = Math.max(1, options.maxEditDistance ?? 1500);
  const a = splitLines(baseText);
  const b = splitLines(incomingText);

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;

  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  let truncated = false;
  let midOps: RawOp[];
  if (midA.length === 0 && midB.length === 0) {
    midOps = [];
  } else if (midA.length === 0) {
    midOps = midB.map((text) => ({ kind: 'added' as const, text }));
  } else if (midB.length === 0) {
    midOps = midA.map((text) => ({ kind: 'removed' as const, text }));
  } else {
    const computed = myersDiff(midA, midB, maxEditDistance);
    if (computed) {
      midOps = computed;
    } else {
      truncated = true;
      midOps = [
        ...midA.map((text) => ({ kind: 'removed' as const, text })),
        ...midB.map((text) => ({ kind: 'added' as const, text })),
      ];
    }
  }

  const lines: DiffLine[] = [];
  let baseLine = 1;
  let incomingLine = 1;
  let added = 0;
  let removed = 0;

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ kind: 'context', text: a[i] ?? '', baseLine, incomingLine });
    baseLine += 1;
    incomingLine += 1;
  }

  for (const op of midOps) {
    if (op.kind === 'context') {
      lines.push({ kind: 'context', text: op.text, baseLine, incomingLine });
      baseLine += 1;
      incomingLine += 1;
    } else if (op.kind === 'removed') {
      lines.push({ kind: 'removed', text: op.text, baseLine, incomingLine: null });
      baseLine += 1;
      removed += 1;
    } else {
      lines.push({ kind: 'added', text: op.text, baseLine: null, incomingLine });
      incomingLine += 1;
      added += 1;
    }
  }

  for (let i = a.length - suffix; i < a.length; i += 1) {
    lines.push({ kind: 'context', text: a[i] ?? '', baseLine, incomingLine });
    baseLine += 1;
    incomingLine += 1;
  }

  const hunks = buildHunks(lines, contextLines);
  return {
    lines,
    hunks,
    added,
    removed,
    hasChanges: added > 0 || removed > 0,
    truncated,
  };
}

const FIELD_LABELS: Record<string, string> = {
  title: '标题',
  summary: '简介',
  content: '正文',
  sourceUrl: '原出处',
  canonicalName: '名称',
  name: '名称',
  aliases: '别名',
  notes: '备注',
  note: '说明',
  caption: '配文',
  file: '文件路径',
  status: '连载状态',
  kind: '图片分类',
};

function textOfField(entity: unknown, field: string): string | null {
  if (!entity || typeof entity !== 'object') return null;
  const value = (entity as Record<string, unknown>)[field];
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.join('\n');
  }
  return null;
}

const TEXT_FIELDS_BY_COLLECTION: Partial<Record<Conflict['collection'], readonly string[]>> = {
  articles: ['title', 'summary', 'content', 'sourceUrl'],
  series: ['title', 'summary', 'status', 'sourceUrl'],
  authors: ['canonicalName', 'aliases', 'notes', 'sourceUrl'],
  tags: ['name', 'aliases'],
  images: ['caption', 'file', 'kind'],
  credits: ['note'],
};

/**
 * 为单条冲突生成可展示的文本字段 Diff 列表（仅返回实际有变化的字段）。
 */
export function buildConflictTextDiffs(
  conflict: Conflict,
  baseEntity: unknown,
  incomingEntity: unknown,
  contents?: { baseContent?: string | undefined; incomingContent?: string | undefined },
  options?: LineDiffOptions,
): ConflictFieldDiff[] {
  const candidates = TEXT_FIELDS_BY_COLLECTION[conflict.collection] ?? [];
  const results: ConflictFieldDiff[] = [];

  for (const field of candidates) {
    let baseText: string | null;
    let incomingText: string | null;
    if (field === 'content') {
      if (contents?.baseContent === undefined && contents?.incomingContent === undefined) {
        continue;
      }
      baseText = contents?.baseContent ?? '';
      incomingText = contents?.incomingContent ?? '';
    } else {
      baseText = textOfField(baseEntity, field);
      incomingText = textOfField(incomingEntity, field);
    }
    if (baseText === null || incomingText === null) continue;
    const diff = diffLines(baseText, incomingText, options);
    if (!diff.hasChanges) continue;
    results.push({
      field,
      label: FIELD_LABELS[field] ?? field,
      diff,
    });
  }

  return results;
}
