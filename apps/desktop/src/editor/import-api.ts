/**
 * 「AI 智能导入」的调用层：按用途选择供应商与协议。
 *
 * 关键边界：
 * - 网络与密钥只在桌面端的 Rust 命令里（ai_import.rs / ai_provider.rs）；本文件不接触 API Key；
 * - 每条请求都带目标任务（text-tags / vision-tags / ocr）路由到的配置；
 * - 供应商返回的内容一律当数据处理：标签只保留本次候选里存在、且类别匹配的 ID；
 * - 取消（AbortSignal）后丢弃迟到的结果；
 * - 传输层可注入（setAiTransport），测试与浏览器预览都不需要真的联网。
 */

import { invoke } from '@tauri-apps/api/core';
import type { ImportChapter } from '@tpr/core';
import { isTauri } from '../platform/index.js';
import {
  DEFAULT_AI_PROVIDER_SETTINGS,
  capabilityOf,
  normalizeProviderSettings,
  profileById,
  profileForOperation,
  routeFor,
  type AiCapability,
  type AiOperation,
  type AiProviderSettings,
} from './ai-provider.js';

/** 只允许这两类标签进入建议：与计划一致，人物/情节 */
export type TagCandidate = {
  id: string;
  category: 'character' | 'plot';
  name: string;
  aliases: string[];
};

export type SuggestedTags = Pick<ImportChapter, 'characterTagIds' | 'plotTagIds'>;

/** 一次请求要去的目标；由配置里的 Route 展开而来，原生层会再校验一遍地址。 */
export interface AiRouteRequest {
  profileId: string;
  profileName: string;
  protocol: 'deepseek' | 'openai-compatible';
  baseUrl: string;
  model: string;
  auth: 'bearer' | 'none';
  method: 'chat' | 'vision-chat' | 'deepseek-ocr';
}

export interface ChatTextMessage {
  role: 'system' | 'user';
  content: string;
}

export interface ChatImagePart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string };
}

export interface ChatMessage {
  role: 'system' | 'user';
  /** 纯文本，或 OpenAI 兼容的多段内容（视觉请求用） */
  content: string | ChatImagePart[];
}

export interface ChatPayload {
  route: AiRouteRequest;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** 要求结构化 JSON；供应商明确不支持时同配置回退一次 */
  json: boolean;
  /** false = 非思考模式（标签建议用），true = 允许思考 */
  thinking: boolean;
}

export type OcrPurpose = 'text_recognition' | 'rich_layout_recognition';

export interface OcrPayload {
  route: AiRouteRequest;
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

/** 探测用的一像素 PNG，保证合成图片也能走视觉请求 */
const PROBE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let injected: AiTransport | null = null;

export function setAiTransport(transport: AiTransport | null): void {
  injected = transport;
}

let providerSettings: AiProviderSettings = DEFAULT_AI_PROVIDER_SETTINGS;

/** 面板与设置页把当前配置交进来；null 表示回到 DeepSeek 默认。 */
export function setAiProviderSettings(settings: AiProviderSettings | null): void {
  providerSettings = settings === null ? DEFAULT_AI_PROVIDER_SETTINGS : normalizeProviderSettings(settings);
}

export function currentProviderSettings(): AiProviderSettings {
  return providerSettings;
}

/** 把配置里的 Route 展开成一次请求的目标；缺配置时给可操作的中文。 */
export function resolveAiRoute(operation: AiOperation): AiRouteRequest {
  const route = routeFor(providerSettings, operation);
  if (route === null) {
    throw new Error(`还没有为「${operationLabel(operation)}」选择供应商，请先在设置里配置模型服务`);
  }
  const profile = profileById(providerSettings, route.profileId);
  if (profile === null) {
    throw new Error(`「${operationLabel(operation)}」指向的供应商配置已被删除，请重新选择`);
  }
  if (!profile.enabledCapabilities.includes(capabilityOf(operation))) {
    throw new Error(`${profile.name} 没有开启「${operationLabel(operation)}」能力，请换一个供应商`);
  }
  return {
    profileId: profile.id,
    profileName: profile.name,
    protocol: profile.protocol,
    baseUrl: profile.baseUrl,
    model: profile.model,
    auth: profile.auth,
    method: route.method,
  };
}

export function operationLabel(operation: AiOperation): string {
  if (operation === 'text-tags') return '文字标签';
  if (operation === 'vision-tags') return '纯图标签';
  return '图片识别文字';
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
          invoke('ai_ocr', { path, purpose: payload.purpose, route: payload.route }),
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

/** 从原生层抛回的错误串里取 <code> 与 <message> */
function parseNativeError(error: unknown): { code: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const match = /^([A-Z][A-Z0-9_]*):\s*([\s\S]*)$/.exec(raw.trim());
  if (match === null) return { code: '', message: raw.trim() };
  return { code: match[1] ?? '', message: (match[2] ?? '').trim() };
}

/** HTTP 状态与传输错误 → 用户能看懂的中文（不包含请求正文、Key 或图片） */
export function aiErrorMessage(status: number, code?: string): string {
  if (code === 'AI_TIMEOUT') return '请求超时，请检查网络后重试';
  if (code === 'AI_NETWORK') return '无法连接模型服务，请检查网络或代理设置';
  if (code === 'AI_BAD_RESPONSE') return '模型服务返回了无法解析的结果';
  if (code === 'AI_JSON_UNSUPPORTED') return '该模型不支持结构化输出，已改用普通回复';
  if (code === 'AI_MODEL_UNAVAILABLE') return '该模型不存在或当前账户不可用，请检查模型 ID';
  switch (status) {
    case 401:
      return 'API Key 无效或已过期，请在设置里重新填写';
    case 402:
      return '账户余额不足，请充值后重试';
    case 403:
      return '这次请求被供应商拒绝（可能是模型权限或内容策略）';
    case 404:
      return '接口地址或模型不存在，请检查供应商地址与模型 ID';
    case 429:
      return '请求过于频繁或已达额度限制，请稍后再试';
    default:
      return `请求失败（HTTP ${status}），请稍后重试`;
  }
}

/** 把原生层错误串翻译成界面文案；认不出就原样返回供应商 message。 */
export function aiErrorText(error: unknown): string {
  const { code, message } = parseNativeError(error);
  if (code === 'AI_NO_KEY') return '还没有为这个供应商填写 API Key';
  const status = /^AI_(\d{3})$/.exec(code)?.[1];
  if (status !== undefined) return aiErrorMessage(Number(status), code);
  if (code.startsWith('AI_')) return aiErrorMessage(0, code);
  return message === '' ? '请求失败' : message;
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
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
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

/** 供应商明确说自己不认 response_format 时，同配置允许回退一次普通回复。 */
function isJsonModeUnsupported(error: unknown): boolean {
  const { code, message } = parseNativeError(error);
  if (code === 'AI_JSON_UNSUPPORTED') return true;
  return /response_format|json_object|json mode|不支持.*json/i.test(message);
}

async function chatOnce(
  request: Omit<ChatPayload, 'route' | 'json'>,
  route: AiRouteRequest,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    return await transport().chat({ ...request, route, json: true }, signal);
  } catch (error) {
    if (!isJsonModeUnsupported(error)) throw error;
    return await transport().chat({ ...request, route, json: false }, signal);
  }
}

/**
 * 为单章推荐标签。候选为空或正文为空时直接返回空结果，不发起请求。
 * 有图无正文走 vision-tags 路由，其余走 text-tags 路由。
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

  const operation: AiOperation = pureImage ? 'vision-tags' : 'text-tags';
  const route = resolveAiRoute(operation);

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

  const attachments = pureImage ? await imageParts(images) : [];
  const userContent: ChatMessage['content'] =
    attachments.length === 0
      ? prompt
      : [{ type: 'text', text: prompt }, ...attachments];

  const response = await chatOnce(
    {
      messages: [
        { role: 'system', content: '你是标签分类器，只输出 JSON，不写解释。' },
        { role: 'user', content: userContent },
      ],
      maxTokens: 800,
      temperature: 0,
      thinking: false,
    },
    route,
    signal,
  );

  return filterSuggestedTags(chatContent(response), shortlist);
}

/** 把章节图片转成 OpenAI 兼容的 data URL 段；超限的图直接略过 */
async function imageParts(
  images: readonly { id: string; file: File }[],
): Promise<ChatImagePart[]> {
  const parts: ChatImagePart[] = [];
  for (const asset of images.slice(0, MAX_VISION_IMAGES)) {
    if (asset.file.size > MAX_VISION_IMAGE_BYTES) continue;
    const bytes = new Uint8Array(await asset.file.arrayBuffer());
    const mime = asset.file.type === '' ? 'image/png' : asset.file.type;
    parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${bytesToBase64(bytes)}` } });
  }
  return parts;
}

/** OCR 结果详情：调用方需要把「不完整」提示写进预览 */
export async function recognizeImageDetailed(
  asset: { id: string; file: File },
  signal: AbortSignal,
): Promise<ParsedOcr> {
  const route = resolveAiRoute('ocr');
  const bytes = new Uint8Array(await asset.file.arrayBuffer());

  if (route.method === 'deepseek-ocr') {
    const response = await transport().ocr(
      { route, fileName: asset.file.name, bytes, purpose: 'text_recognition' },
      signal,
    );
    return parseOcrResponse(response);
  }

  const mime = asset.file.type === '' ? 'image/png' : asset.file.type;
  const response = await transport().chat(
    {
      route,
      messages: [
        { role: 'system', content: '你是 OCR 引擎，只输出图片里的文字，不要解释。' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '把这张图片里的文字按阅读顺序输出，保留换行。' },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${bytesToBase64(bytes)}` } },
          ],
        },
      ],
      maxTokens: 4000,
      temperature: 0,
      json: false,
      thinking: false,
    },
    signal,
  );

  const content = chatContent(response);
  if (typeof content !== 'string' || content.trim() === '') {
    throw new Error('视觉模型没有返回文字，请换一个支持图片的模型');
  }
  return {
    text: content.trim(),
    incomplete: false,
    notices: [`这张图片用「${route.profileName}」的视觉模型识别，排版与位置可能和原图不同`],
  };
}

/** 识别单张图片里的文字；失败或取消由调用方处理 */
export async function recognizeImage(
  asset: { id: string; file: File },
  signal: AbortSignal,
): Promise<string> {
  const result = await recognizeImageDetailed(asset, signal);
  return result.text;
}

export interface AiProbeResult {
  capability: AiCapability;
  verified: boolean;
  detail: string;
}

/**
 * 连接测试：只发一句短提示（视觉能力配一张内置的一像素图），不使用用户文章。
 * 结果只覆盖本次询问的能力，失败不会改投另一家供应商。
 */
export async function probeAiRoute(
  operation: AiOperation,
  signal: AbortSignal,
): Promise<AiProbeResult> {
  const capability = capabilityOf(operation);
  let route: AiRouteRequest;
  try {
    route = resolveAiRoute(operation);
  } catch (error) {
    return { capability, verified: false, detail: aiErrorText(error) };
  }

  try {
    if (route.method === 'deepseek-ocr') {
      await transport().ocr(
        { route, fileName: 'probe.png', bytes: PROBE_PNG, purpose: 'text_recognition' },
        signal,
      );
    } else if (capability === 'vision') {
      await transport().chat(
        {
          route,
          messages: [
            { role: 'user', content: [{ type: 'text', text: '这张图是什么颜色？只回答一个词。' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${bytesToBase64(PROBE_PNG)}` } }] },
          ],
          maxTokens: 16,
          temperature: 0,
          json: false,
          thinking: false,
        },
        signal,
      );
    } else {
      await transport().chat(
        {
          route,
          messages: [{ role: 'user', content: '只回答「ok」两个字母。' }],
          maxTokens: 16,
          temperature: 0,
          json: false,
          thinking: false,
        },
        signal,
      );
    }
    return {
      capability,
      verified: true,
      detail: `${route.profileName} · ${route.model} 可用（测试请求可能计费）`,
    };
  } catch (error) {
    return { capability, verified: false, detail: aiErrorText(error) };
  }
}

/** 旧入口：DeepSeek 官方目标上的 Key 状态。新配置请用 ai-provider-keys.ts。 */
const LEGACY_BASE_URL = 'https://api.deepseek.com';

export async function aiKeyStatus(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>('ai_provider_key_status', { baseUrl: LEGACY_BASE_URL, auth: 'bearer' });
}

export async function setAiKey(key: string): Promise<void> {
  if (!isTauri()) throw new Error('AI 标签建议只在桌面应用里可用');
  await invoke('ai_provider_set_key', { baseUrl: LEGACY_BASE_URL, auth: 'bearer', key });
}

export async function clearAiKey(): Promise<void> {
  if (!isTauri()) return;
  await invoke('ai_provider_clear_key', { baseUrl: LEGACY_BASE_URL, auth: 'bearer' });
}

/**
 * 按「发送前先说明供应商、数据类型与估算用量」的要求生成一行提示。
 * destination 由调用方从当前 Route 取，费用说明按是否已知官方 OCR 计价区分。
 */
export function uploadNotice(kind: 'chat' | 'ocr', bytes = 0, destination = 'DeepSeek 官方接口'): string {
  if (kind === 'ocr') {
    if (destination.includes('DeepSeek')) {
      return `将把这张图片上传到 ${destination} 识别文字（按页计费 1.5 元 / 1000 页，可能产生费用）。`;
    }
    return `将把这张图片上传到 ${destination} 识别文字（按该供应商计费，可能产生费用）。`;
  }
  return `将把章节正文（约 ${bytes} 字）与候选标签名发送到 ${destination}，按 token 计费，可能产生费用。`;
}
