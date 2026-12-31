import { Fragment, memo, type ReactNode, useId, useMemo } from 'react';
import { cn } from '../lib/cn.js';
import {
  type InlineToken,
  type MarkdownBlock,
  type MarkdownFootnote,
  parseInlineTokens,
  parseMarkdownDocument,
  splitHighlightSegments,
} from './markdown-parser.js';

export interface ResolvedMarkdownImage {
  src: string;
  caption?: string | undefined;
}

export interface MarkdownProps {
  source: string;
  /** 链接点击回调；不传则用 target=_blank 打开（浏览器） */
  onLink?: (url: string) => void;
  /** 解析正文内嵌插图 `![配文](tpr-image://<imageId>)` */
  resolveImage?: (id: string) => ResolvedMarkdownImage | null;
  /** 点击正文内嵌插图时的回调（如打开灯箱） */
  onImageClick?: (id: string, resolved: ResolvedMarkdownImage, trigger: HTMLElement | null) => void;
  /** 文内查找高亮关键词（大小写不敏感） */
  highlightQuery?: string;
  /** 当前高亮命中索引（0 基） */
  activeHighlightIndex?: number;
  /** 已加书签/批注的块索引集合，用于显示柔和边栏提示 */
  annotatedBlockIndices?: ReadonlySet<number>;
  /** 是否把单换行分隔的非空行各自渲染为独立段落（用于长文阅读器首行缩进与段距） */
  singleLineBreakParagraphs?: boolean;
  className?: string;
}

interface RenderContext {
  scopeId: string;
  onLink: ((url: string) => void) | undefined;
  resolveImage: ((id: string) => ResolvedMarkdownImage | null) | undefined;
  onImageClick:
    | ((id: string, resolved: ResolvedMarkdownImage, trigger: HTMLElement | null) => void)
    | undefined;
  footnoteNumbers: ReadonlyMap<string, number>;
  highlightQuery: string;
  activeHighlightIndex: number;
  matchCounter: { current: number };
}

function scrollElementById(id: string): void {
  if (typeof document === 'undefined') return;
  const target = document.getElementById(id);
  target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function renderTextWithHighlight(text: string, keyPrefix: string, ctx: RenderContext): ReactNode {
  if (ctx.highlightQuery === '') return text;
  const segments = splitHighlightSegments(text, ctx.highlightQuery);
  if (segments.length === 1 && !segments[0]?.match) return text;
  return segments.map((seg, idx) => {
    if (!seg.match) {
      // biome-ignore lint/suspicious/noArrayIndexKey: 静态分段文本按渲染顺序定位
      return <Fragment key={`${keyPrefix}-t${idx}`}>{seg.text}</Fragment>;
    }
    const matchIndex = ctx.matchCounter.current++;
    const isActive = matchIndex === ctx.activeHighlightIndex;
    return (
      <mark
        key={`${keyPrefix}-m${matchIndex}`}
        data-find-match={matchIndex}
        className={isActive ? 'tpr-find-mark is-active' : 'tpr-find-mark'}
      >
        {seg.text}
      </mark>
    );
  });
}

function renderImageBlock(
  imageId: string,
  alt: string,
  key: string,
  ctx: RenderContext,
  blockIndex?: number,
): ReactNode {
  const resolved = ctx.resolveImage ? ctx.resolveImage(imageId) : null;
  const caption = alt || resolved?.caption || '';

  if (!resolved) {
    return (
      <figure
        key={key}
        data-block-index={blockIndex}
        className="tpr-md-figure tpr-md-figure--missing"
      >
        <div className="tpr-md-figure-placeholder">插图未找到（{caption || imageId}）</div>
      </figure>
    );
  }

  return (
    <figure key={key} data-block-index={blockIndex} className="tpr-md-figure">
      {ctx.onImageClick ? (
        <button
          type="button"
          className="tpr-md-figure-trigger"
          aria-label={caption ? `查看大图：${caption}` : '查看大图'}
          onClick={(event) => ctx.onImageClick?.(imageId, resolved, event.currentTarget)}
        >
          <img
            src={resolved.src}
            alt={caption || '正文插图'}
            className="tpr-md-figure-img"
            loading="lazy"
            decoding="async"
          />
        </button>
      ) : (
        <img
          src={resolved.src}
          alt={caption || '正文插图'}
          className="tpr-md-figure-img"
          loading="lazy"
          decoding="async"
        />
      )}
      {caption ? <figcaption className="tpr-md-figure-caption">{caption}</figcaption> : null}
    </figure>
  );
}

function renderTokens(
  tokens: readonly InlineToken[],
  keyPrefix: string,
  ctx: RenderContext,
): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-i${idx}`;
    switch (token.kind) {
      case 'text':
        return <Fragment key={key}>{renderTextWithHighlight(token.text, key, ctx)}</Fragment>;
      case 'code':
        return (
          <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
            {renderTextWithHighlight(token.text, key, ctx)}
          </code>
        );
      case 'boldItalic':
        return (
          <strong key={key} className="font-semibold text-foreground">
            <em className="italic">{renderTokens(token.children, key, ctx)}</em>
          </strong>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderTokens(token.children, key, ctx)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderTokens(token.children, key, ctx)}
          </em>
        );
      case 'strike':
        return (
          <del key={key} className="tpr-md-del">
            {renderTokens(token.children, key, ctx)}
          </del>
        );
      case 'ruby':
        return (
          <ruby key={key} className="tpr-md-ruby">
            {renderTextWithHighlight(token.base, key, ctx)}
            <rp>(</rp>
            <rt>{token.ruby}</rt>
            <rp>)</rp>
          </ruby>
        );
      case 'footnoteRef': {
        const num = ctx.footnoteNumbers.get(token.id);
        if (num === undefined) {
          return <Fragment key={key}>{`[^${token.id}]`}</Fragment>;
        }
        const refId = `${ctx.scopeId}-fnref-${token.id}`;
        const targetId = `${ctx.scopeId}-fn-${token.id}`;
        return (
          <sup key={key} id={refId} className="tpr-md-fn-ref">
            <a
              href={`#${targetId}`}
              aria-label={`跳转到脚注 ${num}`}
              onClick={(event) => {
                event.preventDefault();
                scrollElementById(targetId);
              }}
            >
              [{num}]
            </a>
          </sup>
        );
      }
      case 'image':
        return renderImageBlock(token.imageId, token.alt, key, ctx);
      case 'link':
        return (
          <a
            key={key}
            href={token.url}
            target="_blank"
            rel="noreferrer noopener"
            className="text-accent underline underline-offset-2 hover:opacity-85"
            onClick={(event) => {
              if (!ctx.onLink) return;
              event.preventDefault();
              ctx.onLink(token.url);
            }}
          >
            {renderTextWithHighlight(token.label, key, ctx)}
          </a>
        );
      default:
        return null;
    }
  });
}

type PreparsedBlock =
  | { kind: 'heading'; level: number; tokens: InlineToken[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'quote'; lines: InlineToken[][] }
  | { kind: 'list'; ordered: boolean; items: InlineToken[][] }
  | { kind: 'rule' }
  | { kind: 'image'; imageId: string; alt: string }
  | { kind: 'paragraph'; lines: InlineToken[][] };

interface PreparsedFootnote {
  id: string;
  number: number;
  tokens: InlineToken[];
}

interface PreparsedDocument {
  blocks: PreparsedBlock[];
  footnotes: PreparsedFootnote[];
  footnoteNumbers: ReadonlyMap<string, number>;
}

function preparseBlock(block: MarkdownBlock): PreparsedBlock {
  switch (block.kind) {
    case 'heading':
      return { kind: 'heading', level: block.level, tokens: parseInlineTokens(block.text) };
    case 'code':
      return block;
    case 'quote':
      return { kind: 'quote', lines: block.lines.map((line) => parseInlineTokens(line)) };
    case 'list':
      return {
        kind: 'list',
        ordered: block.ordered,
        items: block.items.map((item) => parseInlineTokens(item)),
      };
    case 'rule':
    case 'image':
      return block;
    case 'paragraph':
      return { kind: 'paragraph', lines: block.lines.map((line) => parseInlineTokens(line)) };
  }
}

function preparseFootnote(fn: MarkdownFootnote): PreparsedFootnote {
  return {
    id: fn.id,
    number: fn.number,
    tokens: parseInlineTokens(fn.text),
  };
}

const headingClass: Record<number, string> = {
  1: 'font-semibold text-foreground',
  2: 'font-semibold text-foreground',
  3: 'font-semibold text-foreground',
  4: 'font-semibold text-foreground',
  5: 'font-semibold text-foreground',
  6: 'font-semibold text-muted-foreground',
};

/**
 * 受控的 Markdown 渲染：绝不注入原始 HTML。
 * 支持标题/段落/列表/引用/代码/分割线/本地插图/脚注 + 粗斜体/粗体/斜体/删除线/注音/链接。
 *
 * 使用 React.memo 并在 useMemo 中一次性预解析全部行内 token，
 * 避免父组件因滚动进度、顶栏显隐等局部状态重渲染时重复对全文执行正则解析。
 */
export const Markdown = memo(function Markdown({
  source,
  onLink,
  resolveImage,
  onImageClick,
  highlightQuery = '',
  activeHighlightIndex = -1,
  annotatedBlockIndices,
  singleLineBreakParagraphs = false,
  className,
}: MarkdownProps) {
  const scopeId = useId();
  const doc = useMemo<PreparsedDocument>(() => {
    const parsed = parseMarkdownDocument(source, { singleLineBreakParagraphs });
    return {
      blocks: parsed.blocks.map(preparseBlock),
      footnotes: parsed.footnotes.map(preparseFootnote),
      footnoteNumbers: parsed.footnoteNumbers,
    };
  }, [source, singleLineBreakParagraphs]);

  const ctx: RenderContext = {
    scopeId,
    onLink,
    resolveImage,
    onImageClick,
    footnoteNumbers: doc.footnoteNumbers,
    highlightQuery: highlightQuery.trim(),
    activeHighlightIndex,
    matchCounter: { current: 0 },
  };

  return (
    <div className={cn('markdown-body text-foreground/90', className)}>
      {doc.blocks.map((block, index) => {
        const key = `b${index}`;
        const blockIndexAttr = annotatedBlockIndices !== undefined ? index : undefined;
        const annotatedClass = annotatedBlockIndices?.has(index) ? 'tpr-md-block-annotated' : '';
        switch (block.kind) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h1';
            return (
              <Tag
                key={key}
                data-block-index={blockIndexAttr}
                className={cn(headingClass[block.level] ?? headingClass[6], annotatedClass)}
              >
                {renderTokens(block.tokens, key, ctx)}
              </Tag>
            );
          }
          case 'code':
            return (
              <pre
                key={key}
                data-block-index={blockIndexAttr}
                className={cn(
                  'overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 text-xs leading-6 text-foreground/90',
                  annotatedClass,
                )}
              >
                <code>{renderTextWithHighlight(block.text, key, ctx)}</code>
              </pre>
            );
          case 'quote':
            return (
              <blockquote
                key={key}
                data-block-index={blockIndexAttr}
                className={cn(
                  'border-l-2 border-accent pl-3 text-muted-foreground',
                  annotatedClass,
                )}
              >
                {block.lines.map((lineTokens, lineIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: Markdown 静态引用行按渲染顺序定位
                  <Fragment key={`${key}-q${lineIndex}`}>
                    {lineIndex > 0 ? <br /> : null}
                    {renderTokens(lineTokens, `${key}-q${lineIndex}`, ctx)}
                  </Fragment>
                ))}
              </blockquote>
            );
          case 'list': {
            const List = block.ordered ? 'ol' : 'ul';
            return (
              <List
                key={key}
                data-block-index={blockIndexAttr}
                className={cn(
                  'ml-5 space-y-1',
                  block.ordered ? 'list-decimal' : 'list-disc',
                  annotatedClass,
                )}
              >
                {block.items.map((itemTokens, itemIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: Markdown 静态列表项按渲染顺序定位
                  <li key={`${key}-${itemIndex}`}>
                    {renderTokens(itemTokens, `${key}-${itemIndex}`, ctx)}
                  </li>
                ))}
              </List>
            );
          }
          case 'rule':
            return (
              <hr key={key} data-block-index={blockIndexAttr} className="my-5 border-border" />
            );
          case 'image':
            return renderImageBlock(block.imageId, block.alt, key, ctx, blockIndexAttr);
          case 'paragraph':
          default:
            return (
              <p
                key={key}
                data-block-index={blockIndexAttr}
                className={annotatedClass || undefined}
              >
                {block.lines.map((lineTokens, lineIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: Markdown 静态段落行按渲染顺序定位
                  <Fragment key={`${key}-${lineIndex}`}>
                    {lineIndex > 0 ? <br /> : null}
                    {renderTokens(lineTokens, `${key}-${lineIndex}`, ctx)}
                  </Fragment>
                ))}
              </p>
            );
        }
      })}

      {doc.footnotes.length > 0 ? (
        <section className="tpr-md-footnotes" aria-label="脚注">
          <ol className="tpr-md-footnotes-list">
            {doc.footnotes.map((fn) => {
              const fnId = `${scopeId}-fn-${fn.id}`;
              const refId = `${scopeId}-fnref-${fn.id}`;
              return (
                <li key={fn.id} id={fnId} className="tpr-md-footnote-item">
                  <span>{renderTokens(fn.tokens, `fn-${fn.id}`, ctx)}</span>
                  <a
                    href={`#${refId}`}
                    className="tpr-md-fn-back"
                    aria-label={`返回脚注 ${fn.number} 引用处`}
                    onClick={(event) => {
                      event.preventDefault();
                      scrollElementById(refId);
                    }}
                  >
                    ↩
                  </a>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
});
