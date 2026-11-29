/**
 * 「AI 智能导入」的 DeepSeek 调用层。
 *
 * 关键边界：
 * - 网络与密钥只在桌面端的 Rust 命令里（ai_import.rs）；本文件不直接接触 API Key；
 * - 供应商返回的内容一律当数据处理：标签只保留「本次候选里存在、且类别匹配」的 ID；
 * - 取消（AbortSignal）后丢弃迟到的结果；
 * - 传输层可注入（setAiTransport），测试与浏览器预览都不需要真的联网。
 */

import { invoke } from '@tauri-apps/api/core';
import type { ImportChapter } from '@tpr/core';
import { isTauri } from '../platform/index.js';

/** 只允许这两类标签进入建议：与计划一致，人物/情节 */
export type TagCandidate = {
  id: string;
  category: 'character' | 'plot';
  name: string;
  aliases: string[];
};

export type SuggestedTags = Pick<ImportChapter, 'characterTagIds' | 'plotTagIds'>;

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface ChatPayload {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  json: boolean;
  /** false = 非思考模式（标签建议用），true = 允许思考 */
  thinking: boolean;
}

export type OcrPurpose = 'text_recognition' | 'rich_layout_recognition';

export interface OcrPayload {
  fileName: string;
  bytes: Uint8Array;
  purpose: OcrPurpose;
}

/** 可替换的传输层：桌面端走 Rust，测试与 Web 预览注入假实现 */
export interface AiTransport {
  chat(payload: ChatPayload, signal: AbortSignal): Promise<unknown>;
  ocr(payload: OcrPayload, signal: AbortSignal): Promise<unknown>;
}

/** 每章送进模型的正文字符上限 */
export const MAX_SUGGEST_CHARS = 12_000;

/** 一次检索的候选上限 */
export const MAX_SUGGEST_CANDIDATES = 60;

/** 图片理解时最多带的图片数与单图字节上限 */
export const MAX_VISION_IMAGES = 3;
export const MAX_VISION_IMAGE_BYTES = 4 * 1024 * 1024;

let injected: AiTransport | null = null;

export function setAiTransport(transport: AiTransport | null): void {
  injected = transport;
}

function abortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    run().then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned === '' ? 'image.png' : cleaned.slice(-80);
}

function desktopTransport(): AiTransport {
  return {
    async chat(payload, signal) {
      if (!isTauri()) throw new Error('AI 标签建议只在桌面应用里可用');
      const { invoke } = await import('@tauri-apps/api/core');
      return abortable(signal, () => invoke('ai_chat', { request: payload }));
    },
    async ocr(payload, signal) {
      if (!isTauri()) throw new Error('图片识别只在桌面应用里可用');
      const { invoke } = await import('@tauri-apps/api/core');
      const path = `ai-import/${Date.now()}-${safeFileName(payload.fileName)}`;
      await invoke('fs_write_bytes', { path, base64: bytesToBase64(payload.bytes) });
      try {
        return await abortable(signal, () =>
          invoke('ai_ocr', { path, purpose: payload.purpose }),
        );
      } finally {
        await invoke('fs_remove', { path }).catch(() => undefined);
      }
    },
  };
}

function transport(): AiTransport {
  return injected ?? desktopTransport();
}

/** HTTP 状态与传输错误 → 用户能看懂的中文（不包含请求正文、Key 或图片） */
export function aiErrorMessage(status: number, code?: string): string {
  if (code === 'AI_TIMEOUT') return 'DeepSeek 请求超时，请检查网络后重试';
  if (code === 'AI_NETWORK') return '无法连接 DeepSeek，请检查网络或代理设置';
  switch (status) {
    case 401:
      return 'DeepSeek API Key 无效或已过期，请在设置里重新填写';
    case 402:
      return 'DeepSeek 账户余额不足，请充值后重试';
    case 429:
      return 'DeepSeek 请求过于频繁或已达额度限制，请稍后再试';
    default:
      return `DeepSeek 请求失败（HTTP ${status}），请稍后重试`;
  }
}

export interface ParsedOcr {
  text: string;
  /** 任意一页被截断（finish_reason=length）就是 true */
  incomplete: boolean;
  notices: string[];
}

interface OcrPageLike {
  index?: number;
  text?: string;
  finish_reason?: string;
}

/** 解析 DeepSeek OCR 响应；错误负载直接抛出可读文案 */
export function parseOcrResponse(body: unknown): ParsedOcr {
  if (typeof body !== 'object' || body === null) throw new Error('OCR 返回了无法识别的结果');
  const record = body as Record<string, unknown>;

  const error = record.error;
  if (error !== undefined && error !== null) {
    const message =
      typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : 'OCR 识别失败';
    throw new Error(`OCR 识别失败：${message}`);
  }

  const pages = Array.isArray(record.pages) ? (record.pages as OcrPageLike[]) : [];
  if (pages.length === 0) throw new Error('OCR 没有返回任何页面');

  const notices: string[] = [];
  let incomplete = false;
  const texts: string[] = [];

  pages.forEach((page, index) => {
    const text = typeof page.text === 'string' ? page.text : '';
    const pageNumber = typeof page.index === 'number' ? page.index + 1 : index + 1;
    texts.push(text);
    if (page.finish_reason === 'length') {
      incomplete = true;
      notices.push(`第 ${pageNumber} 页文字超过单页上限，识别可能不完整`);
    }
  });

  return { text: texts.join('\n').trim(), incomplete, notices };
}

/** 从 chat 响应里取正文；兼容字符串 JSON 与直接对象 */
function chatContent(response: unknown): unknown {
  if (typeof response === 'string') return response;
  if (typeof response !== 'object' || response === null) return null;
  const choices = (response as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const message = (choices[0] as { message?: { content?: unknown } } | null)?.message;
  return message?.content ?? null;
}

function parseJsonLoose(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  const fenced = /^\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`$/i.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** 过滤模型输出：只保留候选里存在且类别匹配的 ID，去重并按候选顺序 */
export function filterSuggestedTags(output: unknown, candidates: readonly TagCandidate[]): SuggestedTags {
  const parsed = parseJsonLoose(output);
  if (typeof parsed !== 'object' || parsed === null) {
    return { characterTagIds: [], plotTagIds: [] };
  }
  const record = parsed as Record<string, unknown>;

  const pick = (key: 'characterTagIds' | 'plotTagIds', category: TagCandidate['category']): string[] => {
    const raw = record[key];
    if (!Array.isArray(raw)) return [];
    const wanted = new Set(raw.filter((id): id is string => typeof id === 'string'));
    return candidates.filter((candidate) => candidate.category === category && wanted.has(candidate.id)).map((candidate) => candidate.id);
  };

  return {
    characterTagIds: pick('characterTagIds', 'character'),
    plotTagIds: pick('plotTagIds', 'plot'),
  };
}

function truncateChars(text: string, limit: number): { text: string; truncated: boolean } {
  const characters = [...text];
  if (characters.length <= limit) return { text, truncated: false };
  return { text: characters.slice(0, limit).join(''), truncated: true };
}

function candidateLines(candidates: readonly TagCandidate[]): string {
  const character = candidates.filter((candidate) => candidate.category === 'character');
  const plot = candidates.filter((candidate) => candidate.category === 'plot');
  const format = (candidate: TagCandidate): string =>
    `- ${candidate.id} | ${candidate.name}${candidate.aliases.length > 0 ? `（别名：${candidate.aliases.join('、')}）` : ''}`;
  return [
    '【人物标签】',
    ...(character.length > 0 ? character.map(format) : ['（无）']),
    '【情节标签】',
    ...(plot.length > 0 ? plot.map(format) : ['（无）']),
  ].join('\n');
}

/**
 * 为单章推荐标签。候选为空或正文为空时直接返回空结果，不发起请求。
 * images 仅在纯图章节使用，最多带 MAX_VISION_IMAGES 张、单图 ≤ 4 MB。
 */
export async function suggestTags(
  chapter: ImportChapter,
  candidates: readonly TagCandidate[],
  images: readonly { id: string; file: File }[],
  signal: AbortSignal,
): Promise<SuggestedTags> {
  const shortlist = candidates.slice(0, MAX_SUGGEST_CANDIDATES);
  if (shortlist.length === 0) return { characterTagIds: [], plotTagIds: [] };

  const body = truncateChars(chapter.markdown ?? '', MAX_SUGGEST_CHARS);
  const pureImage = body.text.trim() === '';
  if (pureImage && images.length === 0) return { characterTagIds: [], plotTagIds: [] };

  const prompt = [
    `你在为东方 Project 同人文章的章节挑选标签。只能从下列候选中选择，禁止编造 ID。`,
    '候选：',
    candidateLines(shortlist),
    '',
    `章节标题：${chapter.title}`,
    `章节正文${body.truncated ? `（已截取前 ${MAX_SUGGEST_CHARS} 字）` : ''}：`,
    body.text,
    '',
    '只输出 JSON：{"characterTagIds":[],"plotTagIds":[]}，没有合适的就留空数组。',
  ].join('\n');

  const response = await transport().chat(
    {
      model: 'deepseek-flash',
      messages: [
        { role: 'system', content: '你是标签分类器，只输出 JSON，不写解释。' },
        { role: 'user', content: prompt },
      ],
      maxTokens: 800,
      temperature: 0,
      json: true,
      thinking: false,
    },
    signal,
  );

  return filterSuggestedTags(chatContent(response), shortlist);
}

/** OCR 结果详情：调用方需要把「不完整」提示写进预览 */
export async function recognizeImageDetailed(
  asset: { id: string; file: File },
  signal: AbortSignal,
): Promise<ParsedOcr> {
  const bytes = new Uint8Array(await asset.file.arrayBuffer());
  const response = await transport().ocr(
    { fileName: asset.file.name, bytes, purpose: 'text_recognition' },
    signal,
  );
  return parseOcrResponse(response);
}

/** 识别单张图片里的文字；失败或取消由调用方处理 */
export async function recognizeImage(
  asset: { id: string; file: File },
  signal: AbortSignal,
): Promise<string> {
  const result = await recognizeImageDetailed(asset, signal);
  return result.text;
}

/** DeepSeek Key 只在桌面主进程内存里：这里只做薄包装。 */
export async function aiKeyStatus(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>('ai_key_status');
}

export async function setAiKey(key: string): Promise<void> {
  if (!isTauri()) throw new Error('AI 标签建议只在桌面应用里可用');
  await invoke('ai_set_key', { key });
}

export async function clearAiKey(): Promise<void> {
  if (!isTauri()) return;
  await invoke('ai_clear_key');
}

/** 按「发送前先说明供应商、数据类型与估算用量」的要求生成一行提示。 */
export function uploadNotice(kind: 'chat' | 'ocr', bytes = 0): string {
  if (kind === 'ocr') {
    return '将把这张图片上传到 DeepSeek 官方接口识别文字（按页计费 1.5 元 / 1000 页，可能产生费用）。';
  }
  return (
    '将把章节正文（约 ' +
    bytes +
    ' 字）与候选标签名发送到 DeepSeek 官方接口，按 token 计费，可能产生费用。'
  );
}

