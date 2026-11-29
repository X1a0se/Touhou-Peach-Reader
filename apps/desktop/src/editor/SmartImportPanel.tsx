/**
 * 智能导入面板：选来源 → 解析 / OCR → 预览编辑 → 一次事务提交。
 *
 * 网络、密钥与文件暂存都留在桌面层；这里只编排任务，状态变化走 import-session 的纯函数。
 */
import { invoke } from '@tauri-apps/api/core';
import {
  type ConfirmedAuthor,
  type DBSnapshot,
  type Editor,
  type ImportChapter,
  type ImportOptions,
  type ImportPlan,
  type StagedImportImage,
  buildImportPlan,
} from '@tpr/core';
import { isR18Tag, type Author, type Tag } from '@tpr/schema';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { R18Badge } from '@tpr/ui';
import { readImportFiles, type ImportAsset } from '../editor/import-file.js';
import { readImportUrl } from '../editor/import-url.js';
import {
  buildTiebaImport,
  isTiebaThreadUrl,
  onlineIdentityWarnings,
  onlineOpFilter,
  parseTiebaUrl,
  tiebaPageWarnings,
} from '../editor/import-tieba.js';
import { readTiebaBundle } from '../editor/import-tieba-bundle.js';
import {
  captureTiebaThread,
  hasTiebaBrowserHost,
} from '../editor/tieba-browser.js';
import {
  probeAiRoute,
  recognizeImageDetailed,
  setAiProviderSettings,
  suggestTags,
  type AiProbeResult,
  type TagCandidate,
} from '../editor/import-api.js';
import {
  type AiOperation,
  type AiProviderSettings,
  missingKeyProfiles,
} from '../editor/ai-provider.js';
import { captureCaret } from '../editor/caret.js';
import {
  AiProviderSettingsPanel,
  OPERATION_LABELS,
  consentSatisfied,
  destinationSignature,
  sendNotice,
} from '../editor/AiProviderSettings.js';
import { writeProviderSettings, readProviderSettings } from '../editor/ai-provider-store.js';
import { clearProviderKey, providerKeyStatus, setProviderKey } from '../editor/ai-provider-keys.js';
import { createImportSession, reduceImportSession } from '../editor/import-session.js';
import { isTauri } from '../platform/index.js';

const inputClass =
  'w-full rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-[var(--ring)]';
const labelClass = 'text-xs font-medium text-muted-foreground';
const buttonClass =
  'tpr-pressable rounded-lg border border-border px-3 py-1.5 text-sm transition-colors hover:bg-surface-strong disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass =
  'tpr-pressable rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50';
const chipClass =
  'rounded-full bg-surface-strong px-2 py-0.5 text-xs text-muted-foreground';

const CONTENT_OPTIONS: { value: ImportOptions['content']; label: string; hint: string }[] = [
  { value: 'text', label: '文字层', hint: '直接读文档与 PDF 的文字层，不联网' },
  { value: 'ocr', label: '图片识别文本', hint: '把图片上传到所选供应商识别文字，按该供应商计费' },
  { value: 'images', label: '纯图片', hint: '不识别文字，按页或按张组成图片章节' },
];

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const MEMORY_STORAGE = { getItem: () => null, setItem: () => {} };

/** 浏览器里没有 localStorage（或测试环境）时退回内存实现，界面状态仍然可用。 */
function settingsStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // 隐私模式禁用存储时继续用内存
  }
  return MEMORY_STORAGE;
}

function extensionOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return (match?.[1] ?? 'png').toLowerCase();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/** 把内存里的图片落到应用数据目录，交给 core 在事务里读。 */
async function stageAssets(assets: readonly ImportAsset[]): Promise<StagedImportImage[]> {
  const staged: StagedImportImage[] = [];
  for (const asset of assets) {
    const ext = extensionOf(asset.file.name);
    const stagedFile = 'imports/' + asset.id + '.' + ext;
    const bytes = new Uint8Array(await asset.file.arrayBuffer());
    await invoke('fs_write_bytes', { path: stagedFile, base64: toBase64(bytes) });
    staged.push({ sourceId: asset.id, ext, stagedFile });
  }
  return staged;
}

function candidatesOf(tags: readonly Tag[]): TagCandidate[] {
  return tags
    .filter((tag) => tag.category === 'character' || tag.category === 'plot')
    .map((tag) => ({
      id: tag.id,
      category: tag.category as 'character' | 'plot',
      name: tag.name,
      aliases: [...(tag.aliases ?? [])],
    }));
}

const charCount = (text: string): number => [...text].length;

/** exactOptionalPropertyTypes 下，清空可选字段要真的移除键而不是写 undefined。 */
function withoutCover(plan: ImportPlan): ImportPlan {
  const { coverId, ...rest } = plan;
  void coverId;
  return rest;
}

function unionIds(current: readonly string[], next: readonly string[]): string[] {
  return [...current, ...next.filter((id) => !current.includes(id))];
}

function withChapter(plan: ImportPlan, index: number, patch: Partial<ImportChapter>): ImportPlan {
  const chapters = plan.chapters.map((chapter, at) =>
    at === index ? { ...chapter, ...patch } : chapter,
  );
  return { ...plan, chapters };
}

export interface SmartImportPanelProps {
  snapshot: DBSnapshot;
  editor: Editor;
  databaseId: string;
  /** 提交成功后刷新库快照 */
  onCommitted: () => void;
  /** 打开刚保存的文章（编辑器页的既有入口） */
  onOpenArticle: (articleId: string) => void;
}

export function SmartImportPanel({
  snapshot,
  editor,
  databaseId,
  onCommitted,
  onOpenArticle,
}: SmartImportPanelProps) {
  const [session, dispatch] = useReducer(reduceImportSession, createImportSession(databaseId));
  const [options, setOptions] = useState<ImportOptions>({
    mode: 'short',
    content: 'text',
    ocrPlacement: 'after',
  });
  const [sourceKind, setSourceKind] = useState<'file' | 'url' | 'tieba'>('file');
  const [urlDraft, setUrlDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  /** 贴吧采集文件（thread.json）与单独挑选的本地图片。 */
  const [threadFile, setThreadFile] = useState<File | null>(null);
  const [tiebaImages, setTiebaImages] = useState<File[]>([]);
  /** 只拿到部分内容时，预览里要用户勾选确认才能入库。 */
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const [partialAck, setPartialAck] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const finishCapture = useRef<(() => void) | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [providerSettings, setProviderSettings] = useState<AiProviderSettings>(() =>
    readProviderSettings(settingsStorage()),
  );
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [probes, setProbes] = useState<Partial<Record<AiOperation, AiProbeResult>>>({});
  const [providerMessage, setProviderMessage] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  /** 已确认过的发送对象签名；切换供应商会换签名，旧的确认自动失效。 */
  const [consent, setConsent] = useState<string | null>(null);
  const [consentPrompt, setConsentPrompt] = useState<{ operation: AiOperation; notice: string } | null>(null);
  const [authorChoice, setAuthorChoice] = useState('none');
  const [authorName, setAuthorName] = useState('');
  const [status, setStatus] = useState<'ongoing' | 'completed'>('ongoing');
  const [r18, setR18] = useState(false);
  const [suggesting, setSuggesting] = useState<string | null>(null);
  const [splitAt, setSplitAt] = useState<Record<string, number>>({});
  /** 供应商与 API Key 默认收起，但入口始终可见；切到需要联网的模式时自动展开。 */
  const [providerOpen, setProviderOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const taskSeq = useRef(1);
  const importIdRef = useRef<string | null>(null);
  const committingRef = useRef(false);

  useEffect(() => {
    dispatch({ type: 'library', databaseId });
    importIdRef.current = null;
  }, [databaseId]);

  useEffect(() => {
    writeProviderSettings(settingsStorage(), providerSettings);
    setAiProviderSettings(providerSettings);
  }, [providerSettings]);

  useEffect(() => {
    let alive = true;
    const bearers = providerSettings.profiles.filter((profile) => profile.auth === 'bearer');
    void Promise.all(
      bearers.map(async (profile) => {
        const ready = await providerKeyStatus(profile.baseUrl, profile.auth).catch(() => false);
        return [profile.id, ready] as const;
      }),
    ).then((entries) => {
      if (alive) setKeyStatus(Object.fromEntries(entries));
    });
    return () => {
      alive = false;
    };
  }, [providerSettings]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // 切到需要联网的模式时自动展开供应商设置：用户点「解析预览」前就能看到要填的 Key。
  useEffect(() => {
    if (options.content !== 'text') setProviderOpen(true);
  }, [options.content]);

  const pendingKeyProfiles = useMemo(
    () => missingKeyProfiles(providerSettings, keyStatus),
    [providerSettings, keyStatus],
  );

  const candidates = useMemo(() => candidatesOf(snapshot.tags), [snapshot.tags]);
  const plan = session.plan;

  const thumbs = useMemo(
    () => session.assets.map((asset) => ({ id: asset.id, url: URL.createObjectURL(asset.file) })),
    [session.assets],
  );
  useEffect(() => () => thumbs.forEach((thumb) => URL.revokeObjectURL(thumb.url)), [thumbs]);

  const resetImportId = useCallback(() => {
    importIdRef.current = null;
  }, []);

  const updatePlan = useCallback(
    (next: ImportPlan) => {
      resetImportId();
      dispatch({ type: 'plan', plan: next });
    },
    [resetImportId],
  );

  async function parseSource(): Promise<void> {
    const viaUrl = sourceKind === 'url';
    const viaTieba = sourceKind === 'tieba';
    let capture: File | null = null;
    if (viaUrl) {
      if (urlDraft.trim() === '') {
        setLocalError('先填写网页地址');
        return;
      }
      if (options.content === 'images') {
        setLocalError('网页导入不支持纯图片模式，请先把图片保存到本地再导入');
        return;
      }
    } else if (viaTieba) {
      capture = threadFile;
      if (capture === null) {
        setLocalError('先选择采集文件 thread.json');
        return;
      }
    } else if (files.length === 0) {
      setLocalError('先选择文件');
      return;
    }
    if (options.content !== 'text' && !isTauri()) {
      setLocalError('图片识别与纯图片模式只在桌面应用里可用');
      return;
    }
    if (options.content === 'ocr' && !consentSatisfied(consent, providerSettings, 'ocr')) {
      setConsentPrompt({ operation: 'ocr', notice: sendNotice(providerSettings, 'ocr') });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const taskId = taskSeq.current++;
    dispatch({ type: 'start', taskId, options });
    setLocalError(null);
    setProgress(viaUrl ? '正在抓取网页…' : viaTieba ? '正在读取贴吧采集文件…' : '正在读取文件…');
    setBusy(true);
    try {
      const resolved =
        viaUrl
          ? await readImportUrl(urlDraft.trim(), options.content, controller.signal)
          : capture !== null
            ? await readTiebaBundle(capture, tiebaImages, options.content, controller.signal)
            : await readImportFiles(files, options.content, controller.signal);
      const warnings = [...resolved.source.warnings];
      const ocr = new Map<string, string>();
      if (!viaUrl && options.content === 'ocr') {
        const assets = resolved.assets;
        for (const [index, asset] of assets.entries()) {
          if (controller.signal.aborted) return;
          setProgress('正在识别第 ' + (index + 1) + ' / ' + assets.length + ' 张图片…');
          try {
            const parsed = await recognizeImageDetailed(asset, controller.signal);
            if (parsed.text) ocr.set(asset.id, parsed.text);
            warnings.push(...parsed.notices);
          } catch (cause) {
            warnings.push('图片 ' + asset.file.name + ' 识别失败：' + errorText(cause));
          }
        }
      }
      if (controller.signal.aborted) return;
      const nextPlan = buildImportPlan(resolved.source, options, ocr);
      dispatch({
        type: 'resolved',
        taskId,
        source: resolved.source,
        plan: nextPlan,
        assets: resolved.assets,
        warnings: [...warnings, ...nextPlan.warnings],
      });
      resetImportId();
      setPartialNotice(resolved.needsConfirmation ?? null);
      setPartialAck(false);
      setOptions((current) => ({ ...current }));
    } catch (cause) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'failed', taskId, message: errorText(cause) });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  /** 浏览器协助采集：窗口里翻页，用户点「用已采集内容预览」后进预览。 */
  async function beginBrowserCapture(): Promise<void> {
    let tid = '';
    try {
      tid = parseTiebaUrl(urlDraft).tid;
    } catch (cause) {
      setLocalError(errorText(cause));
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const taskId = taskSeq.current++;
    dispatch({ type: 'start', taskId, options });
    setLocalError(null);
    setBusy(true);
    setCapturing(true);
    setProgress('贴吧窗口已打开：请登录并翻到有正文的页面，然后点「用已采集内容预览」');
    const finish = new Promise<void>((resolve) => {
      finishCapture.current = resolve;
    });
    try {
      const thread = await captureTiebaThread(
        tid,
        (event) => {
          if (event.kind !== 'page') return;
          setProgress(
            event.totalPages === undefined
              ? '已采集第 ' + event.page + ' 页'
              : '已采集第 ' + event.page + ' / ' + event.totalPages + ' 页',
          );
        },
        finish,
        controller.signal,
      );
      const filter = onlineOpFilter(thread);
      if (filter.floors.length === 0) {
        throw new Error('贴吧窗口没有采集到楼主的内容，请确认已翻到有正文的页面');
      }
      const warnings = onlineIdentityWarnings(filter);
      const pageIssues = tiebaPageWarnings(thread);
      if (options.content === 'ocr') {
        warnings.push('浏览器采集没有本地图片，OCR 没有可识别的素材');
      }
      const source = buildTiebaImport({
        thread,
        floors: filter.floors,
        assets: [],
        warnings,
        resolve: () => null,
      });
      const nextPlan = buildImportPlan(source, options, new Map());
      dispatch({
        type: 'resolved',
        taskId,
        source,
        plan: nextPlan,
        assets: [],
        warnings: [...warnings, ...nextPlan.warnings],
      });
      resetImportId();
      setPartialNotice(pageIssues.length > 0 ? pageIssues.join('；') : null);
      setPartialAck(false);
    } catch (cause) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'failed', taskId, message: errorText(cause) });
    } finally {
      finishCapture.current = null;
      setCapturing(false);
      setBusy(false);
      setProgress(null);
    }
  }

  function cancel(): void {
    abortRef.current?.abort();
    abortRef.current = null;
    dispatch({ type: 'cancel' });
    setProgress(null);
    setBusy(false);
  }


  async function retryOcr(imageId: string): Promise<void> {
    const asset = session.assets.find((item) => item.id === imageId);
    if (!asset) return;
    if (!consentSatisfied(consent, providerSettings, 'ocr')) {
      setConsentPrompt({ operation: 'ocr', notice: sendNotice(providerSettings, 'ocr') });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLocalError(null);
    setProgress('正在重新识别 ' + asset.file.name + '…');
    try {
      const parsed = await recognizeImageDetailed(asset, controller.signal);
      dispatch({ type: 'ocr', imageId, text: parsed.text });
      if (parsed.notices.length > 0) setLocalError(parsed.notices.join('；'));
      if (plan) {
        const ocr = { ...session.ocr, [imageId]: parsed.text };
        updatePlan(buildImportPlan(session.source ?? { title: plan.title, blocks: [], warnings: [] }, options, new Map(Object.entries(ocr))));
      }
    } catch (cause) {
      setLocalError('图片 ' + asset.file.name + ' 识别失败：' + errorText(cause));
    } finally {
      setProgress(null);
    }
  }

  async function suggest(index: number): Promise<void> {
    if (!plan) return;
    const chapter = plan.chapters[index];
    if (!chapter) return;
    const images = session.assets.filter((asset) => chapter.imageIds.includes(asset.id));
    const operation: AiOperation =
      images.length > 0 && chapter.markdown.trim() === '' ? 'vision-tags' : 'text-tags';
    if (!consentSatisfied(consent, providerSettings, operation)) {
      setConsentPrompt({ operation, notice: sendNotice(providerSettings, operation) });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setSuggesting(chapter.key);
    setLocalError(null);
    try {
      const picked = await suggestTags(chapter, candidates, images, controller.signal);
      if (picked.characterTagIds.length === 0 && picked.plotTagIds.length === 0) {
        setLocalError('没有匹配到合适的标签，请在候选里手动选择');
        return;
      }
      updatePlan(
        withChapter(plan, index, {
          characterTagIds: unionIds(chapter.characterTagIds, picked.characterTagIds),
          plotTagIds: unionIds(chapter.plotTagIds, picked.plotTagIds),
        }),
      );
    } catch (cause) {
      setLocalError('标签建议失败：' + errorText(cause));
    } finally {
      setSuggesting(null);
    }
  }

  function toggleChapterTag(index: number, category: 'character' | 'plot', tagId: string): void {
    if (!plan) return;
    const chapter = plan.chapters[index];
    if (!chapter) return;
    const key = category === 'character' ? 'characterTagIds' : 'plotTagIds';
    const current = chapter[key];
    updatePlan(
      withChapter(plan, index, {
        [key]: current.includes(tagId) ? current.filter((id) => id !== tagId) : [...current, tagId],
      }),
    );
  }

  function moveChapter(index: number, delta: number): void {
    if (!plan) return;
    const target = index + delta;
    if (target < 0 || target >= plan.chapters.length) return;
    const chapters = [...plan.chapters];
    const [moved] = chapters.splice(index, 1);
    if (!moved) return;
    chapters.splice(target, 0, moved);
    updatePlan({ ...plan, chapters });
  }

  /** 用正文里的拆分点把一章切成两章：上半章沿用原 key，下半章给新 key。 */
  function splitChapter(index: number, at: number): void {
    if (!plan) return;
    const chapter = plan.chapters[index];
    if (!chapter || at <= 0 || at >= chapter.markdown.length) return;
    const head = chapter.markdown.slice(0, at);
    const tail = chapter.markdown.slice(at);
    const stamp = Date.now().toString(36);
    const chapters = [...plan.chapters];
    chapters.splice(
      index,
      1,
      { ...chapter, markdown: head },
      {
        ...chapter,
        key: chapter.key + '-b' + stamp,
        title: chapter.title + '（下）',
        markdown: tail,
        blockIds: [],
        characterTagIds: [...chapter.characterTagIds],
        plotTagIds: [...chapter.plotTagIds],
      },
    );
    updatePlan({ ...plan, chapters });
  }

  function mergeChapter(index: number): void {
    if (!plan) return;
    const first = plan.chapters[index];
    const second = plan.chapters[index + 1];
    if (!first || !second) return;
    const chapters = [...plan.chapters];
    chapters.splice(index, 2, {
      ...first,
      markdown: [first.markdown, second.markdown].filter(Boolean).join('\n\n'),
      imageIds: [...first.imageIds, ...second.imageIds],
      blockIds: [...first.blockIds, ...second.blockIds],
      characterTagIds: unionIds(first.characterTagIds, second.characterTagIds),
      plotTagIds: unionIds(first.plotTagIds, second.plotTagIds),
    });
    updatePlan({ ...plan, chapters });
  }

  function removeChapter(index: number): void {
    if (!plan || plan.chapters.length <= 1) return;
    updatePlan({ ...plan, chapters: plan.chapters.filter((_, at) => at !== index) });
  }

  function authorOf(): ConfirmedAuthor | null {
    if (authorChoice === 'none') return null;
    if (authorChoice === 'new') {
      const name = authorName.trim();
      return name ? { newName: name } : null;
    }
    return { existingId: authorChoice };
  }

  async function commit(): Promise<void> {
    if (!plan || !session.databaseId || committingRef.current) return;
    if (partialNotice !== null && !partialAck) {
      setLocalError('这是部分采集结果，请先勾选「确认只导入已取到的内容」');
      return;
    }
    committingRef.current = true;
    const taskId = taskSeq.current++;
    const importId = importIdRef.current ?? crypto.randomUUID();
    importIdRef.current = importId;
    dispatch({ type: 'confirm', taskId, importId });
    setBusy(true);
    setLocalError(null);
    setProgress('正在保存…');
    try {
      const images = await stageAssets(session.assets);
      const receipt = await editor.commitImport({
        databaseId: session.databaseId,
        importId,
        plan,
        images,
        author: authorOf(),
        status,
        r18,
      });
      dispatch({
        type: 'committed',
        taskId,
        receipt: {
          articleIds: receipt.articleIds,
          ...(receipt.seriesId ? { seriesId: receipt.seriesId } : {}),
          imageCount: receipt.imageCount,
        },
      });
      importIdRef.current = null;
      onCommitted();
    } catch (cause) {
      dispatch({ type: 'api-failed', message: errorText(cause) });
    } finally {
      committingRef.current = false;
      setBusy(false);
      setProgress(null);
    }
  }

  function startOver(): void {
    abortRef.current?.abort();
    abortRef.current = null;
    dispatch({ type: 'reset' });
    importIdRef.current = null;
    setFiles([]);
    setUrlDraft('');
    setThreadFile(null);
    setTiebaImages([]);
    setPartialNotice(null);
    setPartialAck(false);
    setLocalError(null);
    setProgress(null);
  }

  function changeProviders(next: AiProviderSettings): void {
    setProviderSettings(next);
    setConsent(null);
    setProbes({});
    setConsentPrompt(null);
  }

  async function saveKey(profileId: string, key: string): Promise<void> {
    const profile = providerSettings.profiles.find((item) => item.id === profileId);
    if (!profile || key.trim() === '') return;
    setProviderMessage(null);
    try {
      await setProviderKey(profile.baseUrl, profile.auth, key.trim());
      setKeyStatus((current) => ({ ...current, [profile.id]: true }));
      setProviderMessage('已保存「' + profile.name + '」的 API Key');
    } catch (cause) {
      setProviderMessage(errorText(cause));
    }
  }

  async function forgetKey(profileId: string): Promise<void> {
    const profile = providerSettings.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    setProviderMessage(null);
    try {
      await clearProviderKey(profile.baseUrl, profile.auth);
      setKeyStatus((current) => ({ ...current, [profile.id]: false }));
      setProviderMessage('已清除「' + profile.name + '」的 API Key');
    } catch (cause) {
      setProviderMessage(errorText(cause));
    }
  }

  async function probe(operation: AiOperation): Promise<void> {
    setProviderMessage(null);
    setProbing(true);
    try {
      const result = await probeAiRoute(operation, new AbortController().signal);
      setProbes((current) => ({ ...current, [operation]: result }));
      setProviderMessage(
        result.verified
          ? '「' + OPERATION_LABELS[operation] + '」连接正常'
          : '「' + OPERATION_LABELS[operation] + '」测试失败：' + result.detail,
      );
    } catch (cause) {
      setProviderMessage('「' + OPERATION_LABELS[operation] + '」测试失败：' + errorText(cause));
    } finally {
      setProbing(false);
    }
  }

  function confirmSend(): void {
    if (consentPrompt === null) return;
    setConsent(destinationSignature(providerSettings, consentPrompt.operation));
    setConsentPrompt(null);
  }

  const tauri = isTauri();
  const canParse =
    !busy &&
    (options.content === 'text' || tauri) &&
    (sourceKind === 'url'
      ? urlDraft.trim() !== ''
      : sourceKind === 'tieba'
        ? threadFile !== null
        : files.length > 0);
  const contentOptions =
    sourceKind === 'url' ? CONTENT_OPTIONS.filter((option) => option.value !== 'images') : CONTENT_OPTIONS;
  const phaseLabel: Record<string, string> = {
    idle: '待选来源',
    resolving: '解析中',
    preview: '预览',
    committing: '提交中',
    done: '完成',
  };

  return (
    <section className="space-y-4 rounded-xl border border-border bg-surface/40 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">AI 智能导入</h2>
          <span className={chipClass}>{phaseLabel[session.phase] ?? session.phase}</span>
          {plan ? <span className={chipClass}>{'目标库：' + snapshot.manifest.name}</span> : null}
        </div>
        <button type="button" className={buttonClass} onClick={startOver} disabled={busy}>
          重新开始
        </button>
      </header>

      {session.phase === 'idle' || session.phase === 'resolving' ? (
        <div className="space-y-3 rounded-lg border border-border bg-background/40 p-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={sourceKind === 'file' ? primaryClass : buttonClass}
              onClick={() => {
                setSourceKind('file');
                setLocalError(null);
              }}
              disabled={busy}
            >
              本地文件
            </button>
            <button
              type="button"
              className={sourceKind === 'url' ? primaryClass : buttonClass}
              onClick={() => {
                setSourceKind('url');
                setOptions((current) =>
                  current.content === 'images' ? { ...current, content: 'text' } : current,
                );
                setLocalError(null);
              }}
              disabled={busy}
            >
              网页链接
            </button>
            <button
              type="button"
              className={sourceKind === 'tieba' ? primaryClass : buttonClass}
              onClick={() => {
                setSourceKind('tieba');
                setLocalError(null);
              }}
              disabled={busy}
            >
              导入贴吧采集结果
            </button>
          </div>

          {sourceKind === 'tieba' ? (
            <div className="space-y-2">
              <label className="space-y-1">
                <span className={labelClass}>采集文件（thread.json）</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  className={inputClass}
                  disabled={busy}
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    setThreadFile(picked ?? null);
                    setLocalError(null);
                  }}
                />
              </label>
              <label className="space-y-1">
                <span className={labelClass}>本地图片（可选，按采集文件里的文件名匹配）</span>
                <input
                  type="file"
                  multiple
                  accept="image/*"
                  className={inputClass}
                  disabled={busy}
                  onChange={(event) => {
                    setTiebaImages(Array.from(event.target.files ?? []));
                    setLocalError(null);
                  }}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                先跑 tieba-peach-import 技能脚本拿到 thread.json 和图片，再一起选中；粘贴到这里的路径不会上传到任何地方。
              </p>
              {threadFile ? (
                <p className="text-xs text-muted-foreground">
                  {'已选采集文件：' + threadFile.name + '；已选 ' + tiebaImages.length + ' 张图片'}
                </p>
              ) : null}
            </div>
          ) : sourceKind === 'file' ? (
            <div className="space-y-1">
              <span className={labelClass}>来源文件</span>
              <input
                type="file"
                multiple
                accept=".txt,.md,.markdown,.pdf,.docx,image/*"
                className={inputClass}
                disabled={busy}
                onChange={(event) => {
                  setFiles(Array.from(event.target.files ?? []));
                  setLocalError(null);
                }}
              />
              <p className="text-xs text-muted-foreground">
                一次导入一个文档，或最多 100 张图片；合计不超过 100 MB。
              </p>
              {files.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {'已选 ' + files.length + ' 个文件：' + files.map((file) => file.name).join('、')}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1">
              <span className={labelClass}>网页地址</span>
              <input
                type="url"
                className={inputClass}
                placeholder="https://example.com/article"
                value={urlDraft}
                disabled={busy}
                onChange={(event) => {
                  setUrlDraft(event.target.value);
                  setLocalError(null);
                }}
              />
              <p className="text-xs text-muted-foreground">
                只抓取公开网页：本机与内网地址会被拒绝；抓不到时请保存成网页文件再导入。
              </p>
              {isTiebaThreadUrl(urlDraft) ? (
                hasTiebaBrowserHost() ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {capturing ? (
                      <button
                        type="button"
                        className={primaryClass}
                        onClick={() => finishCapture.current?.()}
                      >
                        用已采集内容预览
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => void beginBrowserCapture()}
                      >
                        通过浏览器导入
                      </button>
                    )}
                    <span className="text-xs text-muted-foreground">
                      在贴吧窗口里登录、翻页，采完点「用已采集内容预览」。
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    贴吧直链导入还没启用（需要通过浏览器协助抓取）。请先用技能脚本采集，再用「导入贴吧采集结果」导入 thread.json 和图片。
                  </p>
                )
              ) : null}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={labelClass}>成篇方式</span>
              <select
                className={inputClass}
                value={options.mode}
                disabled={busy}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, mode: event.target.value as ImportOptions['mode'] }))
                }
              >
                <option value="short">短篇（一整篇）</option>
                <option value="series">系列（每 3000 字左右一章）</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className={labelClass}>内容来源</span>
              <select
                className={inputClass}
                value={options.content}
                disabled={busy}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, content: event.target.value as ImportOptions['content'] }))
                }
              >
                {contentOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">
                {contentOptions.find((option) => option.value === options.content)?.hint}
              </span>
            </label>
          </div>

          {options.content === 'ocr' ? (
            <label className="space-y-1">
              <span className={labelClass}>OCR 文本位置</span>
              <select
                className={inputClass}
                value={options.ocrPlacement}
                disabled={busy}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, ocrPlacement: event.target.value as ImportOptions['ocrPlacement'] }))
                }
              >
                <option value="after">图片之后</option>
                <option value="before">图片之前</option>
                <option value="only">只放文字</option>
              </select>
            </label>
          ) : null}

          {options.content !== 'text' && !tauri ? (
            <p className="text-xs text-destructive">图片识别与纯图片模式只在桌面应用里可用，网页版请用文字层。</p>
          ) : null}

          <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 text-left text-sm font-medium"
              aria-expanded={providerOpen}
              onClick={() => setProviderOpen((current) => !current)}
            >
              <span>AI 供应商与 API Key</span>
              <span className="text-xs text-muted-foreground">{providerOpen ? '收起' : '展开'}</span>
            </button>
            {!providerOpen && options.content === 'text' ? (
              <p className="text-xs text-muted-foreground">
                直接读文字层不联网，不需要 API Key；要用图片识别文字或 AI 标签建议，点上面的「展开」填写。
              </p>
            ) : null}
            {!providerOpen && options.content !== 'text' && pendingKeyProfiles.length > 0 ? (
              <p className="text-xs text-destructive">
                {'还没填 API Key：' + pendingKeyProfiles.join('、') + '。点上面的「展开」填写后再解析。'}
              </p>
            ) : null}
            {providerOpen ? (
              <AiProviderSettingsPanel
                settings={providerSettings}
                keyStatus={keyStatus}
                probes={probes}
                busy={busy || probing}
                message={providerMessage}
                onChange={changeProviders}
                onSaveKey={(profileId, key) => void saveKey(profileId, key)}
                onForgetKey={(profileId) => void forgetKey(profileId)}
                onProbe={(operation) => void probe(operation)}
              />
            ) : null}
          </div>

          {consentPrompt ? (
            <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
              <p className="text-xs text-muted-foreground">{consentPrompt.notice}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primaryClass} onClick={confirmSend}>
                  确认发送
                </button>
                <button type="button" className={buttonClass} onClick={() => setConsentPrompt(null)}>
                  取消
                </button>
              </div>
            </div>
          ) : null}

          {progress ? <p className="text-xs text-muted-foreground">{progress}</p> : null}
          {localError ? <p className="text-xs text-destructive">{localError}</p> : null}
          {session.error ? <p className="text-xs text-destructive">{session.error}</p> : null}

          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryClass} onClick={() => void parseSource()} disabled={!canParse}>
              {options.content === 'ocr' ? '解析并识别' : '解析预览'}
            </button>
            {session.phase === 'resolving' ? (
              <button type="button" className={buttonClass} onClick={cancel}>
                取消
              </button>
            ) : null}
          </div>
          {sourceKind === 'file' && files.length === 0 ? (
            <p className="text-xs text-muted-foreground">选择文件后才能解析。</p>
          ) : null}
          {sourceKind === 'url' && urlDraft.trim() === '' ? (
            <p className="text-xs text-muted-foreground">填写网页地址后才能解析。</p>
          ) : null}
        </div>
      ) : null}

      {plan && (session.phase === 'preview' || session.phase === 'committing' || session.phase === 'done') ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={labelClass}>标题</span>
              <input
                className={inputClass}
                value={plan.title}
                disabled={session.phase !== 'preview'}
                onChange={(event) => updatePlan({ ...plan, title: event.target.value })}
              />
            </label>
            <label className="space-y-1">
              <span className={labelClass}>原出处</span>
              <input
                className={inputClass}
                placeholder="可选：原文链接或出处说明"
                value={plan.sourceUrl ?? ''}
                disabled={session.phase !== 'preview'}
                onChange={(event) => updatePlan({ ...plan, sourceUrl: event.target.value })}
              />
            </label>
            <label className="space-y-1">
              <span className={labelClass}>作者</span>
              <select
                className={inputClass}
                value={authorChoice}
                disabled={session.phase !== 'preview'}
                onChange={(event) => setAuthorChoice(event.target.value)}
              >
                <option value="none">（不填作者）</option>
                <option value="new">新建作者</option>
                {snapshot.authors.map((author: Author) => (
                  <option key={author.id} value={author.id}>
                    {author.canonicalName}
                  </option>
                ))}
              </select>
            </label>
            {authorChoice === 'new' ? (
              <label className="space-y-1">
                <span className={labelClass}>新作者名</span>
                <input
                  className={inputClass}
                  value={authorName}
                  disabled={session.phase !== 'preview'}
                  onChange={(event) => setAuthorName(event.target.value)}
                />
              </label>
            ) : null}
            <label className="space-y-1">
              <span className={labelClass}>封面</span>
              <select
                className={inputClass}
                value={plan.coverId ?? ''}
                disabled={session.phase !== 'preview'}
                onChange={(event) => {
                  const next = event.target.value;
                  updatePlan(next ? { ...withoutCover(plan), coverId: next } : withoutCover(plan));
                }}
              >
                <option value="">（不用封面）</option>
                {session.assets.map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.file.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={labelClass}>{'章节 · 共 ' + plan.chapters.length + ' 篇'}</span>
              <button
                type="button"
                className={buttonClass}
                disabled={session.phase !== 'preview'}
                onClick={() =>
                  updatePlan({
                    ...plan,
                    chapters: [
                      ...plan.chapters,
                      {
                        key: 'manual-' + Date.now().toString(36),
                        title: '新章节 ' + (plan.chapters.length + 1),
                        markdown: '',
                        blockIds: [],
                        imageIds: [],
                        characterTagIds: [],
                        plotTagIds: [],
                      },
                    ],
                  })
                }
              >
                新建章节
              </button>
            </div>

            {plan.chapters.map((chapter, index) => (
              <article key={chapter.key} className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={chipClass}>{'第 ' + (index + 1) + ' 篇'}</span>
                  <input
                    className={inputClass + ' flex-1'}
                    value={chapter.title}
                    disabled={session.phase !== 'preview'}
                    onChange={(event) => updatePlan(withChapter(plan, index, { title: event.target.value }))}
                  />
                  <span className="text-xs text-muted-foreground">{charCount(chapter.markdown) + ' 字'}</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={buttonClass} disabled={index === 0 || session.phase !== 'preview'} onClick={() => moveChapter(index, -1)}>
                    上移
                  </button>
                  <button type="button" className={buttonClass} disabled={index === plan.chapters.length - 1 || session.phase !== 'preview'} onClick={() => moveChapter(index, 1)}>
                    下移
                  </button>
                  <button type="button" className={buttonClass} disabled={session.phase !== 'preview'} onClick={() => splitChapter(index, splitAt[chapter.key] ?? 0)}>
                    在光标处拆分
                  </button>
                  <button type="button" className={buttonClass} disabled={index === plan.chapters.length - 1 || session.phase !== 'preview'} onClick={() => mergeChapter(index)}>
                    与下一篇合并
                  </button>
                  <button type="button" className={buttonClass} disabled={plan.chapters.length <= 1 || session.phase !== 'preview'} onClick={() => removeChapter(index)}>
                    删除
                  </button>
                </div>
                <textarea
                  className={inputClass + ' min-h-40 font-mono text-xs leading-relaxed'}
                  value={chapter.markdown}
                  disabled={session.phase !== 'preview'}
                  onChange={(event) => updatePlan(withChapter(plan, index, { markdown: event.target.value }))}
                  onSelect={(event) => {
                    const caret = captureCaret(event);
                    setSplitAt((current) => ({ ...current, [chapter.key]: caret }));
                  }}
                />
                {chapter.imageIds.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {chapter.imageIds.map((imageId) => {
                      const thumb = thumbs.find((item) => item.id === imageId);
                      return (
                        <div key={imageId} className="space-y-1 rounded border border-border p-1">
                          {thumb ? (
                            <img src={thumb.url} alt={imageId} className="h-16 w-16 rounded object-cover" />
                          ) : (
                            <span className={chipClass}>{imageId}</span>
                          )}
                          <button
                            type="button"
                            className="block w-full text-xs text-muted-foreground hover:text-foreground"
                            disabled={session.phase !== 'preview'}
                            onClick={() => void retryOcr(imageId)}
                          >
                            重试识别
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={labelClass}>标签</span>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={session.phase !== 'preview' || suggesting === chapter.key}
                      onClick={() => void suggest(index)}
                    >
                      {suggesting === chapter.key ? '正在建议…' : 'AI 建议标签'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {[...chapter.characterTagIds, ...chapter.plotTagIds].map((tagId) => {
                      const tag = snapshot.tags.find((item) => item.id === tagId);
                      const category = chapter.characterTagIds.includes(tagId) ? 'character' : 'plot';
                      return (
                        <button
                          key={tagId}
                          type="button"
                          className={chipClass}
                          disabled={session.phase !== 'preview'}
                          onClick={() => toggleChapterTag(index, category, tagId)}
                        >
                          {tag ? tag.name : tagId}
                          {tag && isR18Tag(tag) ? <R18Badge /> : null}
                          <span className="ml-1">×</span>
                        </button>
                      );
                    })}
                    {chapter.characterTagIds.length + chapter.plotTagIds.length === 0 ? (
                      <span className="text-xs text-muted-foreground">还没有标签</span>
                    ) : null}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(['character', 'plot'] as const).map((category) => (
                      <select
                        key={category}
                        className={inputClass}
                        value=""
                        disabled={session.phase !== 'preview'}
                        onChange={(event) => {
                          const tagId = event.target.value;
                          if (tagId) toggleChapterTag(index, category, tagId);
                          event.target.value = '';
                        }}
                      >
                        <option value="">{category === 'character' ? '+ 添加人物标签' : '+ 添加情节标签'}</option>
                        {candidates
                          .filter((candidate) => candidate.category === category)
                          .map((candidate) => (
                            <option key={candidate.id} value={candidate.id}>
                              {candidate.name}
                            </option>
                          ))}
                      </select>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>

          {session.warnings.length > 0 ? (
            <ul className="space-y-1 rounded-lg border border-border bg-background/40 p-3 text-xs text-muted-foreground">
              {session.warnings.map((warning, index) => (
                <li key={warning + index}>{warning}</li>
              ))}
            </ul>
          ) : null}

          {partialNotice !== null ? (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <p className="text-amber-700 dark:text-amber-300">{partialNotice}</p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={partialAck}
                  disabled={session.phase !== 'preview'}
                  onChange={(event) => setPartialAck(event.target.checked)}
                />
                确认只导入已取到的内容
              </label>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={r18}
                disabled={session.phase !== 'preview'}
                onChange={(event) => setR18(event.target.checked)}
              />
              标记为 R18
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className={labelClass}>状态</span>
              <select
                className={inputClass + ' w-auto'}
                value={status}
                disabled={session.phase !== 'preview'}
                onChange={(event) => setStatus(event.target.value as 'ongoing' | 'completed')}
              >
                <option value="ongoing">连载中</option>
                <option value="completed">已完结</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/40 p-3">
            <span className="text-xs text-muted-foreground">
              {'目标库：' + snapshot.manifest.name + ' · 共 ' + plan.chapters.length + ' 篇 · ' + plan.chapters.reduce((sum, chapter) => sum + chapter.imageIds.length, 0) + ' 张图片'}
            </span>
            <button
              type="button"
              className={primaryClass}
              disabled={session.phase !== 'preview' || busy || (partialNotice !== null && !partialAck)}
              onClick={() => void commit()}
            >
              {session.phase === 'committing' ? '正在提交…' : '确认导入'}
            </button>
          </div>

          {progress ? <p className="text-xs text-muted-foreground">{progress}</p> : null}
          {localError ? <p className="text-xs text-destructive">{localError}</p> : null}
          {session.error ? <p className="text-xs text-destructive">{session.error}</p> : null}

          {session.phase === 'done' && session.receipt ? (
            <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
              <p className="text-sm">
                {'已保存 ' + session.receipt.articleIds.length + ' 篇，' + session.receipt.imageCount + ' 张图片。'}
              </p>
              <div className="flex flex-wrap gap-1">
                {session.receipt.articleIds.map((articleId, index) => (
                  <button
                    key={articleId}
                    type="button"
                    className={buttonClass}
                    onClick={() => onOpenArticle(articleId)}
                  >
                    {'打开第 ' + (index + 1) + ' 篇'}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
