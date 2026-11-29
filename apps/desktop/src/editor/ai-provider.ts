/**
 * 模型供应商配置：纯数据层，只管「哪个用途走哪个供应商」。
 *
 * 这里不保存任何凭据——Key 只存在原生进程内存里（见 ai_provider.rs），
 * 序列化时也只输出白名单字段，避免把内存里的密钥顺手写进设置文件。
 */

export type AiProviderProtocol = 'deepseek' | 'openai-compatible';
export type AiCapability = 'text' | 'vision' | 'deepseek-ocr';
export type AiOperation = 'text-tags' | 'vision-tags' | 'ocr';
export type AiMethod = 'chat' | 'vision-chat' | 'deepseek-ocr';

export type AiProviderProfile = {
  id: string;
  name: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  model: string;
  auth: 'bearer' | 'none';
  enabledCapabilities: AiCapability[];
};

export type AiRoute = { profileId: string; method: AiMethod };

export type AiProviderSettings = {
  profiles: AiProviderProfile[];
  routes: Partial<Record<AiOperation, AiRoute>>;
};

export const AI_OPERATIONS: readonly AiOperation[] = ['text-tags', 'vision-tags', 'ocr'];

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const DEFAULT_AI_PROVIDER_SETTINGS: AiProviderSettings = {
  profiles: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      protocol: 'deepseek',
      baseUrl: DEEPSEEK_BASE_URL,
      model: 'deepseek-flash',
      auth: 'bearer',
      enabledCapabilities: ['text', 'vision', 'deepseek-ocr'],
    },
  ],
  routes: {
    'text-tags': { profileId: 'deepseek', method: 'chat' },
    'vision-tags': { profileId: 'deepseek', method: 'vision-chat' },
    ocr: { profileId: 'deepseek', method: 'deepseek-ocr' },
  },
};

export function capabilityOf(operation: AiOperation): AiCapability {
  if (operation === 'vision-tags') return 'vision';
  if (operation === 'ocr') return 'deepseek-ocr';
  return 'text';
}

/**
 * 校验用户填写的 API 根地址。
 *
 * 云端只允许 HTTPS；只有本机回环地址可以用 HTTP。地址里不能带凭据、
 * 查询串或片段——它们既容易泄漏，也让「同一供应商」的比较失真。
 */
export function validateProviderBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') throw new Error('请填写供应商的 API 地址');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('API 地址不是合法的网址，请从 https:// 开始填写');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('API 地址不要带用户名或密码，密钥请在下面的输入框里填');
  }
  if (url.search !== '') throw new Error('API 地址不要带查询参数');
  if (url.hash !== '') throw new Error('API 地址不要带 # 片段');
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
      throw new Error('云端供应商必须用 https://，只有本机地址可以用 http://');
    }
  } else if (url.protocol !== 'https:') {
    throw new Error('API 地址必须以 https:// 开头');
  }
  return url.href.replace(/\/+$/, '');
}

function methodAllowed(profile: AiProviderProfile, method: AiMethod): boolean {
  if (method === 'deepseek-ocr') return profile.protocol === 'deepseek';
  if (method === 'vision-chat') return profile.enabledCapabilities.includes('vision');
  return profile.enabledCapabilities.includes('text');
}

function sanitizeProfile(raw: unknown): AiProviderProfile | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  const protocol = value.protocol === 'openai-compatible' ? 'openai-compatible' : 'deepseek';
  if (id === '' || name === '' || model === '') return null;
  let baseUrl: string;
  try {
    baseUrl = validateProviderBaseUrl(typeof value.baseUrl === 'string' ? value.baseUrl : '');
  } catch {
    return null;
  }
  const caps = Array.isArray(value.enabledCapabilities) ? value.enabledCapabilities : [];
  const enabledCapabilities = (['text', 'vision', 'deepseek-ocr'] as const).filter((cap) =>
    caps.includes(cap),
  );
  const auth = value.auth === 'none' ? 'none' : 'bearer';
  return { id, name, protocol, baseUrl, model, auth, enabledCapabilities };
}

function sanitizeRoute(raw: unknown): AiRoute | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const profileId = typeof value.profileId === 'string' ? value.profileId.trim() : '';
  const method = value.method;
  if (profileId === '') return null;
  if (method !== 'chat' && method !== 'vision-chat' && method !== 'deepseek-ocr') return null;
  return { profileId, method };
}

/**
 * 把设置文件里读到的东西收成可信结构。
 *
 * 旧版本只有 DeepSeek 一个供应商、没有 routes：补上固定的官方路由。
 * 指向已删除供应商、缺能力或协议不匹配的路由直接丢弃，界面显示为「未配置」。
 */
export function normalizeProviderSettings(raw: unknown): AiProviderSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawProfiles = Array.isArray(source.profiles) ? source.profiles : [];
  const profiles: AiProviderProfile[] = [];
  for (const item of rawProfiles) {
    const profile = sanitizeProfile(item);
    if (profile === null) continue;
    if (profiles.some((existing) => existing.id === profile.id)) continue;
    profiles.push(profile);
  }
  if (profiles.length === 0) {
    return {
      profiles: DEFAULT_AI_PROVIDER_SETTINGS.profiles.map((profile) => ({
        ...profile,
        enabledCapabilities: [...profile.enabledCapabilities],
      })),
      routes: { ...DEFAULT_AI_PROVIDER_SETTINGS.routes },
    };
  }

  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const routes: Partial<Record<AiOperation, AiRoute>> = {};
  const rawRoutes =
    typeof source.routes === 'object' && source.routes !== null
      ? (source.routes as Record<string, unknown>)
      : {};
  const hasAnyRoute = AI_OPERATIONS.some((operation) => rawRoutes[operation] !== undefined);

  for (const operation of AI_OPERATIONS) {
    const route = sanitizeRoute(rawRoutes[operation]);
    if (route === null) continue;
    const profile = byId.get(route.profileId);
    if (!profile) continue;
    if (!profile.enabledCapabilities.includes(capabilityOf(operation))) continue;
    if (!methodAllowed(profile, route.method)) continue;
    routes[operation] = route;
  }

  // 完全没有路由的旧配置：继承到官方 DeepSeek 配置上，不回退到兼容端点。
  if (!hasAnyRoute) {
    const official = byId.get('deepseek');
    const fallback = official ?? (profiles.length === 1 ? profiles[0]! : null);
    if (fallback) {
      if (fallback.enabledCapabilities.includes('text')) {
        routes['text-tags'] = { profileId: fallback.id, method: 'chat' };
      }
      if (fallback.enabledCapabilities.includes('vision')) {
        routes['vision-tags'] = { profileId: fallback.id, method: 'vision-chat' };
      }
      if (fallback.protocol === 'deepseek' && fallback.enabledCapabilities.includes('deepseek-ocr')) {
        routes.ocr = { profileId: fallback.id, method: 'deepseek-ocr' };
      }
    }
  }

  return { profiles, routes };
}

/** 只写白名单字段：任何藏在 profile 里的凭据字段都不会进设置文件。 */
export function serializeProviderSettings(settings: AiProviderSettings): string {
  const payload = {
    profiles: settings.profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      protocol: profile.protocol,
      baseUrl: profile.baseUrl,
      model: profile.model,
      auth: profile.auth,
      enabledCapabilities: [...profile.enabledCapabilities],
    })),
    routes: { ...settings.routes },
  };
  return JSON.stringify(payload);
}

/** 需要 Key 但还没设置的供应商名称：界面据此提示「去哪里填 API Key」。 */
export function missingKeyProfiles(
  settings: AiProviderSettings,
  keyStatus: Record<string, boolean>,
): string[] {
  return settings.profiles
    .filter((profile) => profile.auth === 'bearer' && !keyStatus[profile.id])
    .map((profile) => profile.name);
}

export function profileById(
  settings: AiProviderSettings,
  id: string,
): AiProviderProfile | null {
  return settings.profiles.find((profile) => profile.id === id) ?? null;
}

export function routeFor(
  settings: AiProviderSettings,
  operation: AiOperation,
): AiRoute | null {
  return settings.routes[operation] ?? null;
}

/** 供应商入口收起时的提示：文字层说「不联网」，联网模式则点名缺 Key 的供应商。 */
export interface ProviderHint {
  text: string;
  warning: boolean;
}

export function providerHint(
  textMode: boolean,
  pendingProfiles: string[],
): ProviderHint | null {
  if (textMode) {
    return {
      text: '直接读文字层不联网，不需要 API Key；要用图片识别文字或 AI 标签建议，点上面的「展开」填写。',
      warning: false,
    };
  }
  if (pendingProfiles.length > 0) {
    return {
      text: '还没填 API Key：' + pendingProfiles.join('、') + '。点上面的「展开」填写后再解析。',
      warning: true,
    };
  }
  return null;
}

export function profileForOperation(
  settings: AiProviderSettings,
  operation: AiOperation,
): AiProviderProfile | null {
  const route = routeFor(settings, operation);
  return route === null ? null : profileById(settings, route.profileId);
}
