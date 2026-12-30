/**
 * 静态更新清单（`updates` 分支上的 `app.json` / `db.json`）解析与镜像回退策略。
 */

export interface ManifestAsset {
  readonly name: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string | null;
}

export interface AppUpdateManifest {
  readonly schemaVersion: number;
  readonly version: string;
  readonly tag: string;
  readonly publishedAt: string | null;
  readonly releaseUrl: string;
  readonly notes: string | null;
  readonly setup: ManifestAsset | null;
  readonly portable: ManifestAsset | null;
}

export interface DatabaseUpdateManifest {
  readonly schemaVersion: number;
  readonly databaseId: string | null;
  readonly name: string | null;
  readonly version: string;
  readonly tag: string;
  readonly publishedAt: string | null;
  readonly minAppVersion: string | null;
  readonly asset: ManifestAsset;
}

export interface CandidateUrl {
  readonly url: string;
  readonly allowCustomHttps: boolean;
  readonly viaMirror: boolean;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readSha256(value: unknown): string | null {
  const text = readString(value);
  if (text === null || !SHA256_RE.test(text)) return null;
  return text.toLowerCase();
}

function parseAsset(value: unknown): ManifestAsset | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const name = readString(raw.name);
  const url = readString(raw.url);
  if (name === null || url === null) return null;
  const size =
    typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0;
  return {
    name,
    url,
    size,
    sha256: readSha256(raw.sha256),
  };
}

export function parseAppUpdateManifest(value: unknown): AppUpdateManifest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const version = readString(raw.version);
  if (version === null) return null;
  const tag = readString(raw.tag) ?? `v${version}`;
  const releaseUrl = readString(raw.releaseUrl) ?? '';
  const assetsObj =
    raw.assets !== null && typeof raw.assets === 'object' && !Array.isArray(raw.assets)
      ? (raw.assets as Record<string, unknown>)
      : {};
  const setup = parseAsset(assetsObj.setup);
  const portable = parseAsset(assetsObj.portable);
  if (setup === null && portable === null) return null;
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
    version,
    tag,
    publishedAt: readString(raw.publishedAt),
    releaseUrl,
    notes: readString(raw.notes),
    setup,
    portable,
  };
}

export function parseDatabaseUpdateManifest(value: unknown): DatabaseUpdateManifest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const version = readString(raw.version);
  const asset = parseAsset(raw.asset);
  if (version === null || asset === null) return null;
  const tag = readString(raw.tag) ?? version;
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
    databaseId: readString(raw.databaseId),
    name: readString(raw.name),
    version,
    tag,
    publishedAt: readString(raw.publishedAt),
    minAppVersion: readString(raw.minAppVersion),
    asset,
  };
}

/** 是否为静态清单 JSON 地址（如 https://.../db.json 或自定义 HTTPS 清单地址）。 */
export function isStaticManifestUrl(input: string): boolean {
  const trimmed = input.trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return url.pathname.toLowerCase().endsWith('.json');
  } catch {
    return false;
  }
}

export function isGitHubHostUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'www.github.com' ||
      host === 'api.github.com' ||
      host === 'raw.githubusercontent.com' ||
      host === 'objects.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

/** 规范化镜像加速前缀：仅接受 https:// 开头，去掉末尾斜杠；非法返回空串。 */
export function normalizeMirrorPrefix(mirrorUrl: string | null | undefined): string {
  if (typeof mirrorUrl !== 'string') return '';
  const trimmed = mirrorUrl.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return trimmed;
  } catch {
    return '';
  }
}

/**
 * 为目标 URL 生成候选访问列表：
 * - 若配置了合法镜像前缀且目标属于 GitHub 域名，优先尝试 `<mirror>/<targetUrl>`；
 * - 随后自动追加直连地址作为兜底回退。
 */
export function buildCandidateUrls(
  targetUrl: string,
  mirrorUrl?: string | null,
): readonly CandidateUrl[] {
  const prefix = normalizeMirrorPrefix(mirrorUrl);
  const directCustom = !isGitHubHostUrl(targetUrl);
  const list: CandidateUrl[] = [];
  if (prefix.length > 0 && !directCustom) {
    list.push({
      url: `${prefix}/${targetUrl}`,
      allowCustomHttps: true,
      viaMirror: true,
    });
  }
  list.push({
    url: targetUrl,
    allowCustomHttps: directCustom,
    viaMirror: false,
  });
  return list;
}
