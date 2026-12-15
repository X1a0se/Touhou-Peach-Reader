import { createServices, DEFAULT_SETTINGS } from '@tpr/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { BlocklistProvider } from './blocklist/BlocklistProvider.js';
import { ServicesProvider } from './context.js';
import { FavoritesProvider } from './favorites/FavoritesProvider.js';
import { fontStack } from './fonts/fonts.js';
import { LibraryProvider } from './library/LibraryProvider.js';
import { installGlobalLogCapture } from './logging/log-capture.js';
import { createPlatform } from './platform/index.js';
import { setNativeErrorListener } from './platform/tauri.js';
import { ReadingProvider } from './reading/ReadingProvider.js';
import { router } from './router.js';
import { applyAppearance, applyReadingTypography } from './settings/appearance.js';
import { SettingsProvider } from './settings/SettingsProvider.js';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('index.html 缺少 #root 节点');

const platform = await createPlatform();
const services = createServices(platform);

installGlobalLogCapture(services.logger, {
  appVersion: services.app.getVersion(),
  platformKind: platform.kind,
});
setNativeErrorListener((command, error) => {
  // ENOENT 常见于首次启动检查可选文件，记为 debug 避免误报噪音
  if (error.code === 'ENOENT') {
    services.logger.debug('ipc', `${command} -> ${error.code}: ${error.message}`);
  } else {
    services.logger.error('ipc', `${command} -> ${error.code}: ${error.message}`, error);
  }
});
void services.logger.init();

// 开发期调试钩子：E2E 脚本经 WebView2 远程调试端口直接调用平台/库/搜索服务。
if (import.meta.env.DEV) {
  (globalThis as { __tpr?: unknown }).__tpr = services;
}

// 先读设置再挂载：首帧就带正确的风格/配色/明暗，不闪。读失败则用默认外观，并抑制本会话的自动引导。
let initialSettings: Awaited<ReturnType<typeof services.settings.load>> | undefined;
let loadFailed = false;
try {
  initialSettings = await services.settings.load();
} catch (error) {
  loadFailed = true;
  console.warn('设置读取失败，使用默认外观启动', error);
}
const bootSettings = initialSettings ?? DEFAULT_SETTINGS;
applyAppearance(bootSettings);
applyReadingTypography(bootSettings.reading, fontStack(bootSettings.reading));

createRoot(rootElement).render(
  <StrictMode>
    <ServicesProvider value={services}>
      <SettingsProvider initialSettings={initialSettings} loadFailed={loadFailed}>
        <LibraryProvider>
          <FavoritesProvider>
            <ReadingProvider>
              <BlocklistProvider>
                <RouterProvider router={router} />
              </BlocklistProvider>
            </ReadingProvider>
          </FavoritesProvider>
        </LibraryProvider>
      </SettingsProvider>
    </ServicesProvider>
  </StrictMode>,
);
