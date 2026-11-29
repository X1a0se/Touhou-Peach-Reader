/**
 * 供应商密钥的原生命令封装。
 *
 * Key 只存在原生进程内存里：这里只能「设置 / 清除 / 问有没有」，
 * 没有任何读回内容的接口；切换地址或认证方式会让旧 Key 失效。
 */

import { invoke } from '@tauri-apps/api/core';

export type ProviderAuth = 'bearer' | 'none';

export async function setProviderKey(
  baseUrl: string,
  auth: ProviderAuth,
  key: string,
): Promise<void> {
  await invoke('ai_provider_set_key', { baseUrl, auth, key });
}

export async function clearProviderKey(baseUrl: string, auth: ProviderAuth): Promise<void> {
  await invoke('ai_provider_clear_key', { baseUrl, auth });
}

export async function providerKeyStatus(baseUrl: string, auth: ProviderAuth): Promise<boolean> {
  return await invoke<boolean>('ai_provider_key_status', { baseUrl, auth });
}
