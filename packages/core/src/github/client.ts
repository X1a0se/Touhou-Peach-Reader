/**
 * 更新清单解析与下载服务（双轨静态清单 + GitHub Releases 兼容回退 + 镜像加速）。
 *
 * - 官方源与自定义 `.json` 源优先读取静态清单（`updates/app.json`、`updates/db.json`），
 *   彻底绕开 GitHub API 匿名 60 次/小时限流；若 `updates` 分支尚未初始化则自动回退 Releases API。
 * - 桌面端优先调用 `platform.network.downloadToFile` 流式直接落盘并边下边算 SHA-256，
 *   支持镜像失败自动回退直连与取消下载。
 */

import { type Platform, PlatformError } from '@tpr/platform';
import {
  DEFAULT_APP_MANIFEST_URL,
  DEFAULT_DB_MANIFEST_URL,
  REPOSITORY_APP,
  REPOSITORY_NAME,
  REPOSITORY_OWNER,
  REPOSITORY_URL,
} from '../repo.js';
import {
  buildCandidateUrls,
  isStaticManifestUrl,
  parseAppUpdateManifest,
  parseDatabaseUpdateManifest,
} from './manifest.js';
import type { GitHubRef } from './url.js';
import { parseGitHubInput } from './url.js';
import { isAppVersionBelow, isNewerAppVersion, isNewerDatabaseVersion } from './version.js';

export interface GitHubAsset {
  readonly name: string;
  readonly url: string;
  readonly size: number;
  readonly sha256?: string | null;
}

export interface ResolvedRelease {
  readonly owner: string;
  readonly repo: string;
  readonly tag: string;
  /** GitHub 的 release 发布时间；资产直链解析时为 null */
  readonly publishedAt: string | null;
  readonly assets: readonly GitHubAsset[];
  /** 自动挑中的数据库资产（`.tpr` 优先，其次 `.zip`；都没有为 null） */
  readonly database: GitHubAsset | null;
  readonly databaseId?: string | null;
  readonly minAppVersion?: string | null;
}

export interface DownloadedDatabase {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly tag: string;
  readonly release: ResolvedRelease;
}

export interface DownloadedFileDatabase {
  readonly path: string;
  readonly size: number;
  readonly sha256: string | null;
  readonly fileName: string;
  readonly tag: string;
  readonly release: ResolvedRelease;
}

export interface UpdateCheck {
  readonly owner: string;
  readonly repo: string;
  /** 当前库的 manifest.version（原样返回）；未导入库时为 null */
  readonly current: string | null;
  /** release 标签（保留前缀，下载时要用原始标签） */
  readonly tag: string;
  readonly latest: string;
  readonly publishedAt: string | null;
  readonly upToDate: boolean;
  readonly assetName: string | null;
  /** 数据库资产直链；下载时可直接使用，避免第二次 API 请求。 */
  readonly assetUrl: string | null;
  readonly size?: number | null;
  readonly sha256?: string | null;
  readonly databaseId?: string | null;
  readonly minAppVersion?: string | null;
  /** 当前程序版本低于数据库要求的 minAppVersion 时为 true */
  readonly requiresAppUpdate?: boolean;
}

export interface AppUpdateAsset {
  readonly kind: 'portable' | 'setup';
  readonly name: string;
  readonly url: string;
  readonly size?: number | null;
  readonly sha256?: string | null;
}

/**
 * 程序本体更新检查结果。
 *
 * 优先读 `updates/app.json` 静态清单；未部署静态清单时回退扫描 GitHub Releases 列表。
 */
export interface AppUpdateCheck {
  readonly owner: string;
  readonly repo: string;
  readonly current: string | null;
  readonly latest: string;
  readonly publishedAt: string | null;
  readonly upToDate: boolean;
  readonly releaseUrl: string;
  readonly notes?: string | null;
  readonly portable: AppUpdateAsset | null;
  readonly setup: AppUpdateAsset | null;
}

export type GitHubErrorCode =
  | 'E_NETWORK'
  | 'E_API'
  | 'E_NO_ASSET'
  | 'E_TOO_LARGE'
  | 'E_CHECKSUM'
  | 'ECANCELLED';

export class GitHubError extends Error {
  readonly code: GitHubErrorCode;

  constructor(code: GitHubErrorCode, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.code = code;
  }
}

export interface CheckUpdateOptions {
  readonly localUpdatedAt?: string | null;
  readonly localSha256?: string | null;
  readonly currentAppVersion?: string | null;
  readonly mirrorUrl?: string | null;
  /** 仅测试或强制回退时设为 false，跳过静态清单直接查 GitHub API */
  readonly preferManifest?: boolean;
}

export interface CheckAppUpdateOptions {
  readonly mirrorUrl?: string | null;
  readonly preferManifest?: boolean;
}

export interface DownloadToFileOptions {
  readonly downloadId?: string;
  readonly expectedSha256?: string | null;
  readonly mirrorUrl?: string | null;
  readonly maxBytes?: number;
  readonly onProgress?: (received: number, total: number | undefined) => void;
}

export interface GitHubService {
  resolve(
    input: string,
    opts?: { mirrorUrl?: string | null | undefined; preferManifest?: boolean | undefined },
  ): Promise<ResolvedRelease>;
  download(
    input: string,
    opts?: { onProgress?: (received: number, total: number | undefined) => void },
  ): Promise<DownloadedDatabase>;
  /** 优先走桌面端 Rust 流式落盘 + SHA-256 校验，不支持时回退内存下载写盘。 */
  downloadToFile(
    input: string,
    destPath: string,
    opts?: DownloadToFileOptions,
  ): Promise<DownloadedFileDatabase>;
  /** 下载程序安装包或免安装版 exe 到 `$APPDATA/updates/`，并校验 SHA-256。 */
  downloadAppAsset(
    asset: AppUpdateAsset,
    destPath: string,
    opts?: DownloadToFileOptions,
  ): Promise<{ path: string; size: number; sha256: string | null }>;
  cancelDownload(downloadId: string): Promise<boolean>;
  checkUpdate(
    input: string,
    currentVersion: string | null,
    opts?: CheckUpdateOptions,
  ): Promise<UpdateCheck>;
  /** 检查程序本体更新（优先读 `updates/app.json`，否则回退 releases 列表）。 */
  checkAppUpdate(
    input: string,
    currentVersion: string | null,
    opts?: CheckAppUpdateOptions,
  ): Promise<AppUpdateCheck>;
}

export interface GitHubServiceOptions {
  /** GitHub API 基址（企业版/GHES 可覆盖） */
  readonly apiBase?: string;
  /** 数据库资产上限，默认 256 MB；超过直接拒绝，避免把内存打满 */
  readonly maxBytes?: number;
}

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

interface RawAsset {
  name?: unknown;
  browser_download_url?: unknown;
  url?: unknown;
  size?: unknown;
}

interface RawRelease {
  tag_name?: unknown;
  published_at?: unknown;
  html_url?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

interface RawReleaseListEntry extends RawRelease {
  name?: unknown;
}

const APP_ASSET_RE = /^(.+)-(portable|x64-setup)\.exe$/i;

/** 从 `TouhouPeachReader-0.1.10-x64-setup.exe` 里解析版本与渠道。 */
export function parseAppAsset(
  name: string,
): { version: string; kind: 'portable' | 'setup' } | null {
  const prefix = `${REPOSITORY_APP}-`;
  if (!name.startsWith(prefix)) return null;
  const match = APP_ASSET_RE.exec(name.slice(prefix.length));
  if (match === null) return null;
  const version = match[1]?.trim() ?? '';
  if (version.length === 0) return null;
  return { version, kind: match[2]?.toLowerCase() === 'portable' ? 'portable' : 'setup' };
}

function normalizeVersion(tag: string): string {
  return tag.trim().replace(/^v/i, '');
}

function isOfficialLatestRef(ref: GitHubRef): boolean {
  return (
    ref.asset === undefined &&
    ref.tag === undefined &&
    ref.owner.toLowerCase() === REPOSITORY_OWNER.toLowerCase() &&
    ref.repo.toLowerCase() === REPOSITORY_NAME.toLowerCase()
  );
}

function classifyDownloadError(cause: unknown): GitHubError {
  if (cause instanceof GitHubError) return cause;
  if (cause instanceof PlatformError) {
    if (cause.code === 'ECANCELLED') {
      return new GitHubError('ECANCELLED', '下载已取消');
    }
    if (cause.code === 'E_CHECKSUM') {
      return new GitHubError('E_CHECKSUM', cause.message);
    }
    if (cause.code === 'E_TOO_LARGE') {
      return new GitHubError('E_TOO_LARGE', cause.message);
    }
  }
  return new GitHubError(
    'E_NETWORK',
    `下载失败：${cause instanceof Error ? cause.message : String(cause)}`,
  );
}

function readAssets(raw: unknown): GitHubAsset[] {
  if (!Array.isArray(raw)) return [];
  const assets: GitHubAsset[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const asset = item as RawAsset;
    const name = typeof asset.name === 'string' ? asset.name : '';
    const url =
      typeof asset.browser_download_url === 'string'
        ? asset.browser_download_url
        : typeof asset.url === 'string'
          ? asset.url
          : '';
    if (name.length === 0 || url.length === 0) continue;
    assets.push({ name, url, size: typeof asset.size === 'number' ? asset.size : 0 });
  }
  return assets;
}

export function pickDatabaseAsset(assets: readonly GitHubAsset[]): GitHubAsset | null {
  const tpr = assets.find((a) => a.name.toLowerCase().endsWith('.tpr'));
  if (tpr !== undefined) return tpr;
  const zip = assets.find((a) => a.name.toLowerCase().endsWith('.zip'));
  return zip ?? null;
}

export function createGitHubService(
  platform: Platform,
  options: GitHubServiceOptions = {},
): GitHubService {
  const apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  async function fetchJsonWithFallback<T>(
    url: string,
    opts: { headers?: Record<string, string>; mirrorUrl?: string | null | undefined } = {},
  ): Promise<T> {
    const candidates = buildCandidateUrls(url, opts.mirrorUrl);
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return await platform.network.fetchJson<T>(candidate.url, {
          ...(opts.headers ? { headers: opts.headers } : {}),
          ...(candidate.allowCustomHttps ? { allowCustomHttps: true } : {}),
        });
      } catch (cause) {
        lastError = cause;
      }
    }
    throw lastError;
  }

  async function apiGet<T>(url: string, mirrorUrl?: string | null): Promise<T> {
    try {
      return await fetchJsonWithFallback<T>(url, {
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
        mirrorUrl,
      });
    } catch (cause) {
      throw new GitHubError(
        'E_API',
        `GitHub API 请求失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  async function resolveDatabaseManifest(
    manifestUrl: string,
    owner: string,
    repo: string,
    mirrorUrl?: string | null,
  ): Promise<ResolvedRelease> {
    let raw: unknown;
    try {
      raw = await fetchJsonWithFallback<unknown>(manifestUrl, {
        headers: { accept: 'application/json' },
        mirrorUrl,
      });
    } catch (cause) {
      throw new GitHubError(
        'E_API',
        `读取数据库更新清单失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    const parsed = parseDatabaseUpdateManifest(raw);
    if (parsed === null) {
      throw new GitHubError('E_API', '数据库更新清单格式无效');
    }
    const asset: GitHubAsset = {
      name: parsed.asset.name,
      url: parsed.asset.url,
      size: parsed.asset.size,
      sha256: parsed.asset.sha256,
    };
    return {
      owner,
      repo,
      tag: parsed.version,
      publishedAt: parsed.publishedAt,
      assets: [asset],
      database: asset,
      databaseId: parsed.databaseId,
      minAppVersion: parsed.minAppVersion,
    };
  }

  async function resolveRef(
    ref: GitHubRef,
    opts: { mirrorUrl?: string | null | undefined; preferManifest?: boolean | undefined } = {},
  ): Promise<ResolvedRelease> {
    if (ref.asset !== undefined) {
      const asset: GitHubAsset = { name: ref.asset.name, url: ref.asset.url, size: 0 };
      return {
        owner: ref.owner,
        repo: ref.repo,
        tag: ref.tag ?? 'asset',
        publishedAt: null,
        assets: [asset],
        database: asset,
      };
    }

    if (opts.preferManifest !== false && isOfficialLatestRef(ref)) {
      try {
        return await resolveDatabaseManifest(
          DEFAULT_DB_MANIFEST_URL,
          ref.owner,
          ref.repo,
          opts.mirrorUrl,
        );
      } catch {
        // updates 分支尚未部署或临时不可达时，平滑回退到传统 GitHub Releases API。
      }
    }

    const path =
      ref.tag === undefined
        ? `/repos/${ref.owner}/${ref.repo}/releases/latest`
        : `/repos/${ref.owner}/${ref.repo}/releases/tags/${encodeURIComponent(ref.tag)}`;
    const body = await apiGet<unknown>(`${apiBase}${path}`, opts.mirrorUrl);
    if (body === null || typeof body !== 'object') {
      throw new GitHubError('E_API', 'GitHub 返回了无法识别的 release 数据');
    }
    const raw = body as RawRelease;
    const tag = typeof raw.tag_name === 'string' ? raw.tag_name : (ref.tag ?? '');
    if (tag.length === 0) {
      throw new GitHubError('E_API', '该 release 没有 tag，无法判断版本');
    }
    const publishedAt = typeof raw.published_at === 'string' ? raw.published_at : null;
    const assets = readAssets(raw.assets);
    return {
      owner: ref.owner,
      repo: ref.repo,
      tag,
      publishedAt,
      assets,
      database: pickDatabaseAsset(assets),
    };
  }

  async function resolve(
    input: string,
    opts: { mirrorUrl?: string | null | undefined; preferManifest?: boolean | undefined } = {},
  ): Promise<ResolvedRelease> {
    const trimmed = input.trim();
    if (isStaticManifestUrl(trimmed)) {
      const host = new URL(trimmed).hostname;
      return resolveDatabaseManifest(trimmed, host, 'static-manifest', opts.mirrorUrl);
    }
    return resolveRef(parseGitHubInput(trimmed), opts);
  }

  async function download(
    input: string,
    opts: { onProgress?: (received: number, total: number | undefined) => void } = {},
  ): Promise<DownloadedDatabase> {
    const release = await resolve(input);
    if (release.database === null) {
      const names = release.assets.map((a) => a.name).join('、') || '（没有资产）';
      throw new GitHubError('E_NO_ASSET', `该 release 里没有 .tpr 或 .zip 资产：${names}`);
    }
    const asset = release.database;
    if (asset.size > maxBytes) {
      throw new GitHubError(
        'E_TOO_LARGE',
        `数据库包 ${(asset.size / 1024 / 1024).toFixed(1)} MB 超过上限 ${(maxBytes / 1024 / 1024).toFixed(0)} MB`,
      );
    }
    const url = asset.url;
    let bytes: Uint8Array;
    try {
      bytes = await platform.network.download(url, opts.onProgress);
    } catch (cause) {
      throw classifyDownloadError(cause);
    }
    if (bytes.byteLength > maxBytes) {
      throw new GitHubError(
        'E_TOO_LARGE',
        `下载到的包超过 ${(maxBytes / 1024 / 1024).toFixed(0)} MB 上限`,
      );
    }
    return { bytes, fileName: asset.name, tag: release.tag, release };
  }

  async function streamUrlToFile(
    targetUrl: string,
    destPath: string,
    opts: DownloadToFileOptions = {},
  ): Promise<{ path: string; size: number; sha256: string | null }> {
    const limit = opts.maxBytes ?? maxBytes;
    const candidates = buildCandidateUrls(targetUrl, opts.mirrorUrl);

    if (platform.network.downloadToFile !== undefined) {
      let lastError: unknown;
      for (const candidate of candidates) {
        try {
          const result = await platform.network.downloadToFile(candidate.url, destPath, {
            ...(opts.downloadId ? { downloadId: opts.downloadId } : {}),
            ...(opts.expectedSha256 ? { expectedSha256: opts.expectedSha256 } : {}),
            maxBytes: limit,
            allowCustomHttps: candidate.allowCustomHttps,
            ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
          });
          return { path: result.path, size: result.size, sha256: result.sha256 };
        } catch (cause) {
          const classified = classifyDownloadError(cause);
          // 用户主动取消或明确超限不再回退重试
          if (classified.code === 'ECANCELLED' || classified.code === 'E_TOO_LARGE') {
            throw classified;
          }
          lastError = classified;
        }
      }
      throw classifyDownloadError(lastError);
    }

    // 浏览器预览 / 内存平台回退：仍用 download() 后写进虚拟文件系统。
    let bytes: Uint8Array;
    try {
      bytes = await platform.network.download(targetUrl, opts.onProgress);
    } catch (cause) {
      throw classifyDownloadError(cause);
    }
    if (bytes.byteLength > limit) {
      throw new GitHubError(
        'E_TOO_LARGE',
        `下载到的文件超过 ${(limit / 1024 / 1024).toFixed(0)} MB 上限`,
      );
    }
    await platform.fs.mkdir(platform.paths.dirname(destPath));
    await platform.fs.writeBytes(destPath, bytes);
    return { path: destPath, size: bytes.byteLength, sha256: opts.expectedSha256 ?? null };
  }

  async function downloadToFile(
    input: string,
    destPath: string,
    opts: DownloadToFileOptions = {},
  ): Promise<DownloadedFileDatabase> {
    const release = await resolve(input, { mirrorUrl: opts.mirrorUrl });
    if (release.database === null) {
      const names = release.assets.map((a) => a.name).join('、') || '（没有资产）';
      throw new GitHubError('E_NO_ASSET', `该 release 里没有 .tpr 或 .zip 资产：${names}`);
    }
    const asset = release.database;
    const limit = opts.maxBytes ?? maxBytes;
    if (asset.size > limit) {
      throw new GitHubError(
        'E_TOO_LARGE',
        `数据库包 ${(asset.size / 1024 / 1024).toFixed(1)} MB 超过上限 ${(limit / 1024 / 1024).toFixed(0)} MB`,
      );
    }
    const downloaded = await streamUrlToFile(asset.url, destPath, {
      ...opts,
      expectedSha256: opts.expectedSha256 ?? asset.sha256 ?? null,
      maxBytes: limit,
    });
    return {
      ...downloaded,
      fileName: asset.name,
      tag: release.tag,
      release,
    };
  }

  async function downloadAppAsset(
    asset: AppUpdateAsset,
    destPath: string,
    opts: DownloadToFileOptions = {},
  ): Promise<{ path: string; size: number; sha256: string | null }> {
    return streamUrlToFile(asset.url, destPath, {
      ...opts,
      expectedSha256: opts.expectedSha256 ?? asset.sha256 ?? null,
      maxBytes: opts.maxBytes ?? 512 * 1024 * 1024,
    });
  }

  async function cancelDownload(downloadId: string): Promise<boolean> {
    if (platform.network.cancelDownload === undefined) return false;
    return platform.network.cancelDownload(downloadId);
  }

  async function checkUpdate(
    input: string,
    currentVersion: string | null,
    opts: CheckUpdateOptions = {},
  ): Promise<UpdateCheck> {
    const release = await resolve(input, {
      mirrorUrl: opts.mirrorUrl,
      ...(opts.preferManifest !== undefined ? { preferManifest: opts.preferManifest } : {}),
    });
    const latest = normalizeVersion(release.tag);
    const current = currentVersion;
    const remoteSha256 = release.database?.sha256 ?? null;
    const requiresAppUpdate = isAppVersionBelow(opts.currentAppVersion, release.minAppVersion);
    return {
      owner: release.owner,
      repo: release.repo,
      current,
      tag: release.tag,
      latest,
      publishedAt: release.publishedAt,
      upToDate:
        current !== null &&
        !isNewerDatabaseVersion(current, {
          version: latest,
          publishedAt: release.publishedAt,
          localUpdatedAt: opts.localUpdatedAt ?? null,
          remoteSha256,
          localSha256: opts.localSha256 ?? null,
        }),
      assetName: release.database?.name ?? null,
      assetUrl: release.database?.url ?? null,
      size: release.database?.size ?? null,
      sha256: remoteSha256,
      databaseId: release.databaseId ?? null,
      minAppVersion: release.minAppVersion ?? null,
      requiresAppUpdate,
    };
  }

  async function checkAppManifest(
    manifestUrl: string,
    owner: string,
    repo: string,
    currentVersion: string | null,
    mirrorUrl?: string | null,
  ): Promise<AppUpdateCheck> {
    const raw = await fetchJsonWithFallback<unknown>(manifestUrl, {
      headers: { accept: 'application/json' },
      mirrorUrl,
    });
    const parsed = parseAppUpdateManifest(raw);
    if (parsed === null) {
      throw new GitHubError('E_API', '程序更新清单格式无效');
    }
    const current =
      currentVersion === null || currentVersion.trim().length === 0 ? null : currentVersion.trim();
    return {
      owner,
      repo,
      current,
      latest: parsed.version,
      publishedAt: parsed.publishedAt,
      upToDate: current !== null && !isNewerAppVersion(current, parsed.version),
      releaseUrl:
        parsed.releaseUrl || `${REPOSITORY_URL}/releases/tag/${encodeURIComponent(parsed.tag)}`,
      notes: parsed.notes,
      portable: parsed.portable
        ? {
            kind: 'portable',
            name: parsed.portable.name,
            url: parsed.portable.url,
            size: parsed.portable.size,
            sha256: parsed.portable.sha256,
          }
        : null,
      setup: parsed.setup
        ? {
            kind: 'setup',
            name: parsed.setup.name,
            url: parsed.setup.url,
            size: parsed.setup.size,
            sha256: parsed.setup.sha256,
          }
        : null,
    };
  }

  async function checkAppUpdate(
    input: string,
    currentVersion: string | null,
    opts: CheckAppUpdateOptions = {},
  ): Promise<AppUpdateCheck> {
    const trimmed = input.trim();
    if (isStaticManifestUrl(trimmed)) {
      const host = new URL(trimmed).hostname;
      try {
        return await checkAppManifest(
          trimmed,
          host,
          'static-manifest',
          currentVersion,
          opts.mirrorUrl,
        );
      } catch (cause) {
        if (cause instanceof GitHubError) throw cause;
        throw new GitHubError(
          'E_API',
          `读取程序更新清单失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }

    const ref = parseGitHubInput(trimmed);
    if (opts.preferManifest !== false && isOfficialLatestRef(ref)) {
      try {
        return await checkAppManifest(
          DEFAULT_APP_MANIFEST_URL,
          ref.owner,
          ref.repo,
          currentVersion,
          opts.mirrorUrl,
        );
      } catch {
        // updates 分支未部署或暂不可达时，平滑回退扫描 GitHub Releases。
      }
    }

    const body = await apiGet<unknown>(
      `${apiBase}/repos/${ref.owner}/${ref.repo}/releases?per_page=30`,
      opts.mirrorUrl,
    );
    if (!Array.isArray(body)) {
      throw new GitHubError('E_API', 'GitHub 返回了无法识别的 release 列表');
    }

    interface Candidate {
      version: string;
      publishedAt: string | null;
      releaseUrl: string;
      portable: AppUpdateAsset | null;
      setup: AppUpdateAsset | null;
    }

    const byVersion = new Map<string, Candidate>();
    for (const item of body) {
      if (item === null || typeof item !== 'object') continue;
      const raw = item as RawReleaseListEntry;
      if (raw.draft === true || raw.prerelease === true) continue;
      const publishedAt = typeof raw.published_at === 'string' ? raw.published_at : null;
      const releaseUrl =
        typeof raw.html_url === 'string'
          ? raw.html_url
          : `https://github.com/${ref.owner}/${ref.repo}/releases`;
      for (const asset of readAssets(raw.assets)) {
        const parsed = parseAppAsset(asset.name);
        if (parsed === null) continue;
        const existing = byVersion.get(parsed.version);
        const candidate: Candidate = existing ?? {
          version: parsed.version,
          publishedAt,
          releaseUrl,
          portable: null,
          setup: null,
        };
        if (parsed.kind === 'portable') {
          candidate.portable = {
            kind: 'portable',
            name: asset.name,
            url: asset.url,
            size: asset.size,
          };
        } else {
          candidate.setup = {
            kind: 'setup',
            name: asset.name,
            url: asset.url,
            size: asset.size,
          };
        }
        byVersion.set(parsed.version, candidate);
      }
    }

    let best: Candidate | null = null;
    for (const candidate of byVersion.values()) {
      if (best === null || isNewerAppVersion(best.version, candidate.version)) {
        best = candidate;
      }
    }
    if (best === null) {
      throw new GitHubError('E_NO_ASSET', '发布页里没有找到程序安装包资产');
    }

    const current =
      currentVersion === null || currentVersion.trim().length === 0 ? null : currentVersion.trim();
    return {
      owner: ref.owner,
      repo: ref.repo,
      current,
      latest: best.version,
      publishedAt: best.publishedAt,
      upToDate: current !== null && !isNewerAppVersion(current, best.version),
      releaseUrl: best.releaseUrl,
      notes: null,
      portable: best.portable,
      setup: best.setup,
    };
  }

  return {
    resolve,
    download,
    downloadToFile,
    downloadAppAsset,
    cancelDownload,
    checkUpdate,
    checkAppUpdate,
  };
}
