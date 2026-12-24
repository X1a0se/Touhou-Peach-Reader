import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DATABASE_SOURCE, REPOSITORY_URL } from '../src/repo.js';
import {
  clampWallpaperBlur,
  clampWallpaperOpacity,
  createSettings,
  DEFAULT_SETTINGS,
  DEFAULT_WALLPAPER,
  parseSettings,
  sanitizeWallpaperFile,
  wallpaperPath,
} from '../src/settings/index.js';

describe('settings: 全局设置持久化（Goal 11）', () => {
  it('settings-defaults: 文件不存在时用默认值，不抛错', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const settings = createSettings(platform);
    const loaded = await settings.load();
    expect(loaded).toEqual(DEFAULT_SETTINGS);
    expect(settings.path).toBe('/app/settings.json');
  });

  it('settings-default-source: 内置默认源指向本项目最新 Release', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const loaded = await createSettings(platform).load();
    expect(loaded.defaultSource).toBe(DEFAULT_DATABASE_SOURCE);
    expect(DEFAULT_DATABASE_SOURCE).toBe(`${REPOSITORY_URL}/releases/latest`);
  });

  it('settings-roundtrip: 保存后重开服务仍能读回（重启保留）', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ defaultSource: 'example/tpr-db', theme: 'dark' });

    const second = createSettings(platform);
    const loaded = await second.load();
    expect(loaded.defaultSource).toBe('example/tpr-db');
    expect(loaded.theme).toBe('dark');

    const text = await platform.fs.readText('/app/settings.json');
    expect(JSON.parse(text).defaultSource).toBe('example/tpr-db');
  });

  it('settings-corrupt: 坏 JSON / 坏字段回退默认值，不让启动失败', async () => {
    const broken = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{oops' },
    });
    expect((await createSettings(broken).load()).theme).toBe('system');

    const wrongTypes = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":3,"language":null,"defaultSource":["x"]}' },
    });
    const loaded = await createSettings(wrongTypes).load();
    expect(loaded.theme).toBe('system');
    expect(loaded.language).toBe('zh-CN');
    expect(loaded.defaultSource).toBe(DEFAULT_DATABASE_SOURCE);
  });

  it('settings-reset: reset 删掉文件并回到默认值', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const settings = createSettings(platform);
    await settings.save({ theme: 'dark' });
    expect(await platform.fs.exists('/app/settings.json')).toBe(true);
    await settings.reset();
    expect(await platform.fs.exists('/app/settings.json')).toBe(false);
    expect(settings.get().theme).toBe('system');
  });

  it('parseSettings: 部分字段合法时保留合法值', () => {
    const parsed = parseSettings({
      theme: 'light',
      language: 'ja-JP',
      defaultSource: '  example/tpr-db  ',
      extractLimits: { maxEntries: 100, maxFileBytes: -1 },
    });
    expect(parsed?.theme).toBe('light');
    expect(parsed?.language).toBe('ja-JP');
    expect(parsed?.defaultSource).toBe('  example/tpr-db  ');
    expect(parsed?.extractLimits).toEqual({ maxEntries: 100 });
  });
});

describe('settings: 图片压缩开关（Goal 25）', () => {
  it('compress-default: 默认开启，旧设置缺字段也回退开启', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).compressImages).toBe(true);

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark"}' },
    });
    expect((await createSettings(legacy).load()).compressImages).toBe(true);
  });

  it('compress-roundtrip: 关闭后重启仍保持关闭', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ compressImages: false });

    const loaded = await createSettings(platform).load();
    expect(loaded.compressImages).toBe(false);
    expect(JSON.parse(await platform.fs.readText('/app/settings.json')).compressImages).toBe(false);
  });

  it('compress-parse: 非布尔值回退默认开启', () => {
    expect(parseSettings({ compressImages: 'yes' })?.compressImages).toBe(true);
    expect(parseSettings({ compressImages: false })?.compressImages).toBe(false);
  });
});

describe('settings: 数据库自动更新开关', () => {
  it('update-check-default: 默认自动检查开启、自动导入关闭，旧设置缺字段也回退', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const loaded = await createSettings(platform).load();
    expect(loaded.autoCheckDatabaseUpdate).toBe(true);
    expect(loaded.autoImportDatabaseUpdate).toBe(false);

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark"}' },
    });
    const old = await createSettings(legacy).load();
    expect(old.autoCheckDatabaseUpdate).toBe(true);
    expect(old.autoImportDatabaseUpdate).toBe(false);
  });

  it('update-check-roundtrip: 两个开关能分别保存，重启仍保持', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ autoCheckDatabaseUpdate: false, autoImportDatabaseUpdate: true });

    const loaded = await createSettings(platform).load();
    expect(loaded.autoCheckDatabaseUpdate).toBe(false);
    expect(loaded.autoImportDatabaseUpdate).toBe(true);
    const saved = JSON.parse(await platform.fs.readText('/app/settings.json'));
    expect(saved.autoCheckDatabaseUpdate).toBe(false);
    expect(saved.autoImportDatabaseUpdate).toBe(true);
  });

  it('update-check-parse: 非布尔值逐项回退默认值', () => {
    expect(parseSettings({ autoCheckDatabaseUpdate: 'no' })?.autoCheckDatabaseUpdate).toBe(true);
    expect(parseSettings({ autoImportDatabaseUpdate: 'yes' })?.autoImportDatabaseUpdate).toBe(
      false,
    );
    expect(
      parseSettings({ autoCheckDatabaseUpdate: false, autoImportDatabaseUpdate: true }),
    ).toMatchObject({ autoCheckDatabaseUpdate: false, autoImportDatabaseUpdate: true });
  });
});

describe('settings: 外观（Goal 14）', () => {
  it('appearance-defaults: 默认 peach + 两个空壁纸槽', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const loaded = await createSettings(platform).load();
    expect(loaded.palette).toBe('peach');
    expect(loaded.wallpapers).toEqual({ home: DEFAULT_WALLPAPER, article: DEFAULT_WALLPAPER });
  });

  it('appearance-roundtrip: 配色与两处壁纸各自保存、重启读回', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ palette: 'moon' });
    await first.save({
      wallpapers: { home: { file: 'wp-1.png', opacity: 0.7, blur: 6 } },
    });

    const loaded = await createSettings(platform).load();
    expect(loaded.palette).toBe('moon');
    expect(loaded.wallpapers.home).toEqual({ file: 'wp-1.png', opacity: 0.7, blur: 6 });
    // 只 patch home 时 article 不被覆盖
    expect(loaded.wallpapers.article).toEqual(DEFAULT_WALLPAPER);
  });

  it('appearance-parse: 非法配色回退 peach，壁纸字段逐项收敛', () => {
    const parsed = parseSettings({
      palette: 'neon',
      wallpapers: {
        home: { file: '../../etc/passwd', opacity: 9, blur: -4 },
        article: { file: 'wp-2.webp', opacity: 0.2, blur: 99 },
      },
    });
    expect(parsed?.palette).toBe('peach');
    expect(parsed?.wallpapers.home.file).toBe('');
    expect(parsed?.wallpapers.home.opacity).toBe(1);
    expect(parsed?.wallpapers.home.blur).toBe(0);
    expect(parsed?.wallpapers.article.file).toBe('wp-2.webp');
    expect(parsed?.wallpapers.article.opacity).toBe(0.2);
    expect(parsed?.wallpapers.article.blur).toBe(20);
  });

  it('wallpaper-sanitize: 只收壁纸目录里的裸文件名', () => {
    expect(sanitizeWallpaperFile('wp-171234.png')).toBe('wp-171234.png');
    expect(sanitizeWallpaperFile('a.jpg')).toBe('a.jpg');
    expect(sanitizeWallpaperFile('../a.png')).toBe('');
    expect(sanitizeWallpaperFile('C:\\a.png')).toBe('');
    expect(sanitizeWallpaperFile('a.gif')).toBe('');
    expect(sanitizeWallpaperFile('')).toBe('');
    expect(sanitizeWallpaperFile(42)).toBe('');
  });

  it('wallpaper-limits: 不透明度 0.1–1、模糊 0–20 取整', () => {
    expect(clampWallpaperOpacity(0)).toBe(0.1);
    expect(clampWallpaperOpacity(2)).toBe(1);
    expect(clampWallpaperOpacity(Number.NaN)).toBe(DEFAULT_WALLPAPER.opacity);
    expect(clampWallpaperBlur(-1)).toBe(0);
    expect(clampWallpaperBlur(7.6)).toBe(8);
    expect(clampWallpaperBlur(999)).toBe(20);
  });

  it('wallpaper-path: 拼出 app data 下的绝对路径，空名返回空串', () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect(wallpaperPath(platform, 'wp-1.png')).toBe('/app/wallpapers/wp-1.png');
    expect(wallpaperPath(platform, '')).toBe('');
    expect(wallpaperPath(platform, '../x.png')).toBe('');
  });
});

describe('settings: 文章页编辑器快捷入口', () => {
  it('editor-link-default: 默认关闭，旧设置缺字段也关闭', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).showArticleEditorLink).toBe(false);

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark"}' },
    });
    expect((await createSettings(legacy).load()).showArticleEditorLink).toBe(false);
  });

  it('editor-link-roundtrip: 开启后重启仍保持开启', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ showArticleEditorLink: true });

    const loaded = await createSettings(platform).load();
    expect(loaded.showArticleEditorLink).toBe(true);
    expect(JSON.parse(await platform.fs.readText('/app/settings.json')).showArticleEditorLink).toBe(
      true,
    );
  });

  it('editor-link-parse: 非布尔值回退关闭，true 保留', () => {
    expect(parseSettings({ showArticleEditorLink: 'yes' })?.showArticleEditorLink).toBe(false);
    expect(parseSettings({ showArticleEditorLink: true })?.showArticleEditorLink).toBe(true);
  });
});

describe('settings: 阅读排版', () => {
  it('reading-default: 默认字体/字号/行距/段距/栏宽/缩进，旧设置缺字段也回退', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).reading).toEqual({
      fontFamily: 'system',
      customFontId: null,
      fontSize: 16,
      lineHeight: 1.85,
      paragraphSpacing: 0.9,
      columnWidth: '40em',
      textIndent: true,
    });

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark"}' },
    });
    expect((await createSettings(legacy).load()).reading.fontFamily).toBe('system');
    expect((await createSettings(legacy).load()).reading.columnWidth).toBe('40em');
    expect((await createSettings(legacy).load()).reading.textIndent).toBe(true);
  });

  it('reading-roundtrip: 部分字段深合并后重启仍在，其余保持默认', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({
      reading: { fontFamily: 'serif', fontSize: 20, columnWidth: '46em', textIndent: false },
    });

    const loaded = await createSettings(platform).load();
    expect(loaded.reading).toEqual({
      fontFamily: 'serif',
      customFontId: null,
      fontSize: 20,
      lineHeight: 1.85,
      paragraphSpacing: 0.9,
      columnWidth: '46em',
      textIndent: false,
    });
    expect(JSON.parse(await platform.fs.readText('/app/settings.json')).reading.fontSize).toBe(20);
  });

  it('reading-clamp: 越界字号/行距/段距夹紧，未知字体与栏宽回退默认值', () => {
    expect(
      parseSettings({
        reading: {
          fontFamily: 'comic',
          fontSize: 99,
          lineHeight: 0.5,
          paragraphSpacing: -3,
          columnWidth: '99em',
          textIndent: 'nope',
        },
      })?.reading,
    ).toEqual({
      fontFamily: 'system',
      customFontId: null,
      fontSize: 24,
      lineHeight: 1.4,
      paragraphSpacing: 0,
      columnWidth: '40em',
      textIndent: true,
    });
    expect(
      parseSettings({
        reading: {
          fontFamily: 'kai',
          fontSize: 2,
          lineHeight: 9,
          paragraphSpacing: 1.25,
          columnWidth: '34em',
          textIndent: false,
        },
      })?.reading,
    ).toEqual({
      fontFamily: 'kai',
      customFontId: null,
      fontSize: 14,
      lineHeight: 2.2,
      paragraphSpacing: 1.25,
      columnWidth: '34em',
      textIndent: false,
    });
  });

  it('reading-fonts: 本地字体元数据持久化并能选中', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const settings = createSettings(platform);
    await settings.load();
    const font = {
      id: 'font_alpha',
      name: '霞鹜文楷',
      fileName: 'font_alpha.ttf',
      format: 'ttf' as const,
      importedAt: '2026-01-01T00:00:00.000Z',
    };
    await settings.save({ fonts: [font], reading: { customFontId: font.id } });

    const loaded = await createSettings(platform).load();
    expect(loaded.fonts).toEqual([font]);
    expect(loaded.reading.customFontId).toBe('font_alpha');
  });

  it('reading-fonts-parse: 非法字体与重复字体被过滤，缺失的自定义字体回退系统字体', () => {
    const parsed = parseSettings({
      fonts: [
        {
          id: 'font_ok',
          name: '合格字体',
          fileName: 'font_ok.woff2',
          format: 'woff2',
          importedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'bad id',
          name: '坏 id',
          fileName: 'bad.ttf',
          format: 'ttf',
          importedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'font_ext',
          name: '扩展名不符',
          fileName: 'font_ext.woff',
          format: 'ttf',
          importedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'font_ok',
          name: '重复字体',
          fileName: 'font_ok.woff2',
          format: 'woff2',
          importedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
      reading: { customFontId: 'font_missing' },
    });
    expect(parsed?.fonts.map((font) => font.id)).toEqual(['font_ok']);
    expect(parsed?.reading.customFontId).toBeNull();
  });

  it('reading-fonts-limit: 最多保留 20 个本地字体', () => {
    const fonts = Array.from({ length: 25 }, (_, index) => ({
      id: `font_${index}`,
      name: `字体 ${index}`,
      fileName: `font_${index}.ttf`,
      format: 'ttf' as const,
      importedAt: '2026-01-01T00:00:00.000Z',
    }));
    expect(parseSettings({ fonts })?.fonts).toHaveLength(20);
  });
});

describe('settings: 新手引导完成标记', () => {
  it('全新安装（没有设置文件）默认未完成', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).onboardingCompleted).toBe(false);
  });

  it('已有设置文件但缺字段：视为老用户，已完成', () => {
    expect(parseSettings({ theme: 'dark' })?.onboardingCompleted).toBe(true);
  });

  it('显式 false 保持 false，非布尔值视为已完成', () => {
    expect(parseSettings({ onboardingCompleted: false })?.onboardingCompleted).toBe(false);
    expect(parseSettings({ onboardingCompleted: 'no' })?.onboardingCompleted).toBe(true);
  });

  it('设置文件存在但不是合法 JSON：回退默认值，但视为已完成', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    await platform.fs.writeText('/app/settings.json', '{oops');
    const loaded = await createSettings(platform).load();
    expect(loaded.onboardingCompleted).toBe(true);
    expect(loaded.theme).toBe(DEFAULT_SETTINGS.theme);
  });

  it('界面风格：缺省和非法值都回退 paper', () => {
    expect(parseSettings({})?.uiStyle).toBe('paper');
    expect(parseSettings({ uiStyle: 'night' })?.uiStyle).toBe('night');
    expect(parseSettings({ uiStyle: 'classic' })?.uiStyle).toBe('paper');
  });

  it('减少动效：缺省 false，只接受布尔值', () => {
    expect(parseSettings({})?.reduceMotion).toBe(false);
    expect(parseSettings({ reduceMotion: true })?.reduceMotion).toBe(true);
    expect(parseSettings({ reduceMotion: 1 })?.reduceMotion).toBe(false);
  });

  it('保存后重开读回，且不动其它字段', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ theme: 'dark' });
    await first.save({ onboardingCompleted: true, uiStyle: 'minimal' });
    const loaded = await createSettings(platform).load();
    expect(loaded.onboardingCompleted).toBe(true);
    expect(loaded.uiStyle).toBe('minimal');
    expect(loaded.theme).toBe('dark');
  });
});

describe('settings: 全局 R18 显示开关', () => {
  it('showR18-default: 默认开启，旧配置缺少该字段时回退开启', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).showR18).toBe(true);

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark"}' },
    });
    expect((await createSettings(legacy).load()).showR18).toBe(true);
  });

  it('showR18-roundtrip: 关闭后持久化并在重启后保持关闭', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ showR18: false });

    const loaded = await createSettings(platform).load();
    expect(loaded.showR18).toBe(false);
    expect(JSON.parse(await platform.fs.readText('/app/settings.json')).showR18).toBe(false);
  });

  it('showR18-parse: 非布尔值回退默认开启，显式布尔值保留', () => {
    expect(parseSettings({ showR18: 'no' })?.showR18).toBe(true);
    expect(parseSettings({ showR18: 0 })?.showR18).toBe(true);
    expect(parseSettings({ showR18: false })?.showR18).toBe(false);
    expect(parseSettings({ showR18: true })?.showR18).toBe(true);
  });
});

describe('settings: 被屏蔽作品展示方式（placeholder / hide）', () => {
  it('blockedDisplayMode-default: 默认 placeholder，旧配置缺字段自动回退 placeholder', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).blockedDisplayMode).toBe('placeholder');

    const legacy = createMemoryPlatform({
      dataDir: '/app',
      files: { '/app/settings.json': '{"theme":"dark","showR18":false}' },
    });
    expect((await createSettings(legacy).load()).blockedDisplayMode).toBe('placeholder');
  });

  it('blockedDisplayMode-roundtrip: 切换为 hide 后持久化，重启仍保持', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ blockedDisplayMode: 'hide' });

    const loaded = await createSettings(platform).load();
    expect(loaded.blockedDisplayMode).toBe('hide');
    expect(JSON.parse(await platform.fs.readText('/app/settings.json')).blockedDisplayMode).toBe(
      'hide',
    );
  });

  it('blockedDisplayMode-parse: 非法枚举值回退 placeholder', () => {
    expect(parseSettings({ blockedDisplayMode: 'blur' })?.blockedDisplayMode).toBe('placeholder');
    expect(parseSettings({ blockedDisplayMode: 'hide' })?.blockedDisplayMode).toBe('hide');
    expect(parseSettings({ blockedDisplayMode: 'placeholder' })?.blockedDisplayMode).toBe(
      'placeholder',
    );
  });
});
