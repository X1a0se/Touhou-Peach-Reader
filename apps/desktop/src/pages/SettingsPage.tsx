import type {
  AppUpdateCheck,
  PersonalBackupImportMode,
  PersonalBackupSummary,
  ReadingFontAsset,
  ReadingFontFamily,
  ReadingTypographySettings,
  SettingsPatch,
  ThemeMode,
  UpdateCheck,
} from '@tpr/core';
import {
  DB_LAYOUT,
  DEFAULT_DATABASE_SOURCE,
  DEFAULT_READING_TYPOGRAPHY,
  formatLogEntry,
  MAX_READING_FONTS,
  PERSONAL_BACKUP_SCHEMA_VERSION,
  READING_COLUMN_WIDTHS,
  READING_FONT_FAMILIES,
  REPOSITORY_URL,
} from '@tpr/core';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useBlocklist } from '../blocklist/BlocklistProvider.js';
import { useAppUpdate } from '../components/AppUpdateModal.js';
import { useDatabaseUpdate } from '../components/DatabaseUpdateModal.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import {
  FONT_ACCEPT,
  fontStack,
  importFontAsset,
  removeFontAsset,
  validateFontFile,
} from '../fonts/fonts.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { exportDiagnosticLog } from '../logging/log-capture.js';
import { prefersReducedMotion } from '../motion/viewTransition.js';
import { useOnboarding } from '../onboarding/OnboardingProvider.js';
import { type AppRuntimeInfo, getAppRuntimeInfo, hasTauriInvoke } from '../platform/app-info.js';
import { readTextFile, saveJsonBackupFile } from '../platform/files.js';
import { useReading } from '../reading/ReadingProvider.js';
import { loadReaderLayoutPrefs, saveReaderLayoutPrefs } from '../reading/readerPrefs.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const THEMES: readonly { value: ThemeMode; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const THEME_LABELS: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

const FONT_DISPLAY_LABELS: Record<ReadingFontFamily, string> = {
  system: '系统默认',
  serif: '宋体 / 衬线',
  sans: '黑体 / 无衬线',
  kai: '楷体',
};

const SECTIONS: readonly { id: string; label: string }[] = [
  { id: 'appearance', label: '外观' },
  { id: 'typography', label: '阅读排版' },
  { id: 'blocklist', label: '屏蔽标签' },
  { id: 'personal-backup', label: '数据备份' },
  { id: 'source', label: '数据库源' },
  { id: 'app-update', label: '程序更新' },
  { id: 'logs', label: '诊断日志' },
  { id: 'about', label: '关于' },
];

interface ConfirmState {
  title: string;
  body: string;
  note?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

interface UndoToastState {
  message: string;
  onUndo?: () => void;
}

export function SettingsPage() {
  const services = useServices();
  const library = useLibraryContext();
  const { settings, ready, save, syncFromService } = useSettingsContext();
  const favorites = useFavorites();
  const reading = useReading();
  const blocklist = useBlocklist();
  const { start: startTour } = useOnboarding();

  const [activeSection, setActiveSection] = useState<string>('appearance');
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  const showUndoToast = (message: string, onUndo?: () => void): void => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    setUndoToast(onUndo ? { message, onUndo } : { message });
    undoTimerRef.current = window.setTimeout(() => {
      setUndoToast(null);
      undoTimerRef.current = null;
    }, 4800);
  };

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const scrollToSection = (id: string): void => {
    setActiveSection(id);
    document.getElementById(`settings-${id}`)?.scrollIntoView({
      behavior: prefersReducedMotion(settings.reduceMotion) ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  useEffect(() => {
    const workspace = document.querySelector<HTMLElement>('.tpr-app-workspace');
    if (!workspace) return;
    const onScroll = (): void => {
      const wsTop = workspace.getBoundingClientRect().top;
      let current = SECTIONS[0]?.id ?? 'appearance';
      for (const section of SECTIONS) {
        const el = document.getElementById(`settings-${section.id}`);
        if (el && el.getBoundingClientRect().top - wsTop <= 140) {
          current = section.id;
        }
      }
      setActiveSection(current);
    };
    workspace.addEventListener('scroll', onScroll, { passive: true });
    return () => workspace.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!confirmState) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmState(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmState]);

  const snapshot = library.snapshot;
  const currentVersion = snapshot?.manifest.version ?? null;

  const [source, setSource] = useState(settings.defaultSource);
  const [mirrorUrl, setMirrorUrl] = useState(settings.mirrorUrl);
  const [status, setStatus] = useState<string | null>(null);
  const appUpdateController = useAppUpdate();
  const dbUpdate = useDatabaseUpdate();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [appChecking, setAppChecking] = useState(false);
  const [appUpdate, setAppUpdate] = useState<AppUpdateCheck | null>(null);
  const [appError, setAppError] = useState<string | null>(null);
  const [readingDraft, setReadingDraft] = useState<ReadingTypographySettings>(settings.reading);
  const [fontError, setFontError] = useState<string | null>(null);
  const [fontBusy, setFontBusy] = useState(false);
  const fontInputRef = useRef<HTMLInputElement | null>(null);
  const [tagQuery, setTagQuery] = useState('');
  const [runtime, setRuntime] = useState<AppRuntimeInfo | null>(null);
  const [runtimeLoading, setRuntimeLoading] = useState(true);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [databaseName, setDatabaseName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameNotice, setNameNotice] = useState<string | null>(null);
  const [logRevision, setLogRevision] = useState(0);
  const [logExporting, setLogExporting] = useState(false);
  const [logClearing, setLogClearing] = useState(false);
  const [logNotice, setLogNotice] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [showLogPreview, setShowLogPreview] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupImportMode, setBackupImportMode] = useState<PersonalBackupImportMode>('merge');
  const [pendingBackup, setPendingBackup] = useState<{
    fileName: string;
    jsonText: string;
    summary: PersonalBackupSummary;
  } | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const appVersion = runtime?.version ?? services.app.getVersion();

  useEffect(() => {
    void services.logger.init();
    return services.logger.subscribe(() => {
      setLogRevision((rev) => rev + 1);
    });
  }, [services.logger]);

  const logStats = useMemo(() => {
    void logRevision;
    return services.logger.getStats();
  }, [services.logger, logRevision]);

  const recentLogText = useMemo(() => {
    if (!showLogPreview) return '';
    void logRevision;
    const recent = services.logger.getRecent(50);
    if (recent.length === 0) return '（本次会话暂无日志记录）';
    return recent.map(formatLogEntry).join('\n');
  }, [services.logger, showLogPreview, logRevision]);

  const availableTags = useMemo(() => {
    const keyword = tagQuery.trim().toLowerCase();
    const blocked = new Set(blocklist.ids);
    return (snapshot?.tags ?? [])
      .filter((tag) => !blocked.has(tag.id))
      .filter(
        (tag) =>
          keyword === '' ||
          tag.name.toLowerCase().includes(keyword) ||
          tag.aliases?.some((alias) => alias.toLowerCase().includes(keyword)) === true,
      )
      .slice(0, 60);
  }, [snapshot?.tags, blocklist.ids, tagQuery]);

  const activeFontLabel = useMemo(() => {
    if (readingDraft.customFontId !== null) {
      const found = settings.fonts.find((font) => font.id === readingDraft.customFontId);
      if (found) return `${found.name}（本地）`;
    }
    return FONT_DISPLAY_LABELS[readingDraft.fontFamily] ?? readingDraft.fontFamily;
  }, [readingDraft.customFontId, readingDraft.fontFamily, settings.fonts]);

  useEffect(() => {
    let alive = true;
    void getAppRuntimeInfo().then((info) => {
      if (!alive) return;
      setRuntimeLoading(false);
      if (info) setRuntime(info);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    setSource(settings.defaultSource);
    setMirrorUrl(settings.mirrorUrl);
  }, [ready, settings.defaultSource, settings.mirrorUrl]);

  useEffect(() => {
    setDatabaseName(snapshot?.manifest.name ?? '');
  }, [snapshot?.manifest.name]);

  useEffect(() => {
    if (!ready) return;
    setReadingDraft(settings.reading);
  }, [
    ready,
    settings.reading.fontFamily,
    settings.reading.customFontId,
    settings.reading.fontSize,
    settings.reading.lineHeight,
    settings.reading.paragraphSpacing,
    settings.reading.columnWidth,
    settings.reading.textIndent,
    settings.reading,
  ]);

  const persist = async (patch: SettingsPatch): Promise<void> => {
    setError(null);
    try {
      await save(patch);
      setStatus('已保存');
    } catch (cause) {
      setError(describe(cause));
    }
  };

  const openRepository = async (): Promise<void> => {
    setRepoError(null);
    try {
      await services.platform.opener.openExternal(REPOSITORY_URL);
    } catch (cause) {
      setRepoError(describe(cause));
    }
  };

  const checkUpdate = async (): Promise<void> => {
    const target = source.trim() || settings.defaultSource;
    if (target.length === 0) {
      setError('先填一个默认数据库源地址');
      return;
    }
    setChecking(true);
    setError(null);
    setUpdate(null);
    try {
      const result = await services.github.checkUpdate(target, currentVersion, {
        localUpdatedAt: snapshot?.manifest.updatedAt ?? null,
        localSha256: library.localEditState.lastImportedSha256 ?? null,
        currentAppVersion: appVersion,
        mirrorUrl: mirrorUrl.trim() || settings.mirrorUrl,
      });
      setUpdate(result);
      if (!result.upToDate && result.assetName !== null) {
        dbUpdate?.openCheckResult(result, target);
      }
    } catch (cause) {
      const message = describe(cause);
      setError(message);
      dbUpdate?.openCheckError(target, message);
    } finally {
      setChecking(false);
    }
  };

  const checkAppUpdate = async (): Promise<void> => {
    setAppChecking(true);
    setAppError(null);
    setAppUpdate(null);
    try {
      const result = await services.github.checkAppUpdate(REPOSITORY_URL, appVersion, {
        mirrorUrl: mirrorUrl.trim() || settings.mirrorUrl,
      });
      setAppUpdate(result);
      if (!result.upToDate) {
        appUpdateController?.openAppUpdate(result);
      }
    } catch (cause) {
      setAppError(describe(cause));
    } finally {
      setAppChecking(false);
    }
  };

  const openAppLink = async (url: string): Promise<void> => {
    setAppError(null);
    try {
      await services.platform.opener.openExternal(url);
    } catch (cause) {
      setAppError(describe(cause));
    }
  };

  const commitReadingDraft = (): void => {
    void persist({ reading: readingDraft });
  };

  const chooseReadingFont = (fontFamily: ReadingTypographySettings['fontFamily']): void => {
    const next = { ...readingDraft, fontFamily, customFontId: null };
    setReadingDraft(next);
    void persist({ reading: next });
  };

  const requestResetTypography = (): void => {
    const prev = { ...readingDraft };
    setConfirmState({
      title: '确认恢复默认书房排版？',
      body: `将把阅读器字体、字号、行高与段距重置为默认推荐值（${FONT_DISPLAY_LABELS[DEFAULT_READING_TYPOGRAPHY.fontFamily]} · ${DEFAULT_READING_TYPOGRAPHY.fontSize}px · 行高 ${DEFAULT_READING_TYPOGRAPHY.lineHeight.toFixed(2)} · 段距 ${DEFAULT_READING_TYPOGRAPHY.paragraphSpacing.toFixed(1)}em）。`,
      confirmLabel: '恢复默认排版',
      onConfirm: async () => {
        const next = { ...DEFAULT_READING_TYPOGRAPHY };
        setReadingDraft(next);
        await persist({ reading: next });
        showUndoToast('已恢复默认书房排版', () => {
          setReadingDraft(prev);
          void persist({ reading: prev });
        });
      },
    });
  };

  const importLocalFont = async (file: File): Promise<void> => {
    setFontError(null);
    const invalid = validateFontFile(file);
    if (invalid !== null) {
      setFontError(invalid);
      return;
    }
    if (settings.fonts.length >= MAX_READING_FONTS) {
      setFontError(`最多只能导入 ${MAX_READING_FONTS} 个本地字体`);
      return;
    }
    setFontBusy(true);
    try {
      const asset = await importFontAsset(services.platform, file);
      const nextReading = { ...readingDraft, customFontId: asset.id };
      await persist({ fonts: [...settings.fonts, asset], reading: nextReading });
      setReadingDraft(nextReading);
    } catch (cause) {
      setFontError(describe(cause));
    } finally {
      setFontBusy(false);
    }
  };

  const applyLocalFont = (asset: ReadingFontAsset): void => {
    const next = { ...readingDraft, customFontId: asset.id };
    setReadingDraft(next);
    void persist({ reading: next });
  };

  const requestDeleteLocalFont = (asset: ReadingFontAsset): void => {
    setConfirmState({
      title: `删除本地字体「${asset.name}」？`,
      body: '将从本机应用数据目录移除该字体文件；若当前正在使用该字体，会自动切回预设字体。',
      confirmLabel: '删除字体',
      danger: true,
      onConfirm: async () => {
        setFontError(null);
        setFontBusy(true);
        try {
          await removeFontAsset(services.platform, asset);
          const nextReading =
            readingDraft.customFontId === asset.id
              ? { ...readingDraft, customFontId: null }
              : readingDraft;
          await persist({
            fonts: settings.fonts.filter((font) => font.id !== asset.id),
            reading: nextReading,
          });
          setReadingDraft(nextReading);
        } catch (cause) {
          setFontError(describe(cause));
        } finally {
          setFontBusy(false);
        }
      },
    });
  };

  const executeRedownload = async (target: string): Promise<void> => {
    setError(null);
    setStatus('正在下载…');
    const destPath = services.platform.paths.join(
      services.platform.paths.dataDir,
      DB_LAYOUT.importsDir,
      `redownload-${Date.now()}.tpr`,
    );
    try {
      const result = await services.github.downloadToFile(target, destPath, {
        mirrorUrl: mirrorUrl.trim() || settings.mirrorUrl,
        onProgress: (received, total) => {
          const mb = (received / 1024 / 1024).toFixed(1);
          setStatus(
            total
              ? `正在下载 ${mb} / ${(total / 1024 / 1024).toFixed(1)} MB…`
              : `正在下载 ${mb} MB…`,
          );
        },
      });
      const outcome = await library.importDownloadedFile(result.path, {
        sha256: result.sha256,
      });
      if (!outcome.ok) {
        setStatus(null);
        setError(outcome.error);
        return;
      }
      setStatus(`已导入 ${result.fileName}（${result.tag}）`);
      setUpdate(null);
    } catch (cause) {
      setStatus(null);
      setError(describe(cause));
    }
  };

  const redownload = (): void => {
    const target = source.trim() || settings.defaultSource;
    if (target.length === 0) {
      setError('先填一个默认数据库源地址');
      return;
    }
    library.guardOverwrite({
      sourceLabel: '从数据库源重新下载并覆盖当前书库',
      onProceed: () => executeRedownload(target),
    });
  };

  const renameDatabase = async (): Promise<void> => {
    if (!snapshot) return;
    setNameError(null);
    setNameNotice(null);
    setRenaming(true);
    try {
      await services.library.rename(databaseName);
      await library.refresh();
      setNameNotice('数据库名称已保存');
    } catch (cause) {
      setNameError(describe(cause));
    } finally {
      setRenaming(false);
    }
  };

  const exportPersonalBackup = async (): Promise<void> => {
    setBackupBusy(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const exported = await services.backup.exportBackup({
        readerLayout: loadReaderLayoutPrefs(),
        ...(snapshot?.manifest.name ? { databaseName: snapshot.manifest.name } : {}),
      });
      const savedName = await saveJsonBackupFile(
        services.platform,
        exported.suggestedFileName,
        exported.json,
      );
      if (savedName !== null) {
        setBackupNotice(
          `个人数据备份已导出：${savedName}（收藏 ${exported.summary.favoriteArticles + exported.summary.favoriteSeries} 项 · 分组 ${exported.summary.favoriteGroups} 个 · 阅读足迹 ${exported.summary.readingHistory} 条）`,
        );
      }
    } catch (cause) {
      setBackupError(`导出个人数据失败：${describe(cause)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const selectPersonalBackupFile = async (file: File): Promise<void> => {
    setBackupError(null);
    setBackupNotice(null);
    setPendingBackup(null);
    try {
      const jsonText = await readTextFile(file);
      const preview = services.backup.previewImport(jsonText);
      if (!preview.ok) {
        const detail = preview.errors
          .slice(0, 4)
          .map((item) => `${item.path}: ${item.message}`)
          .join('；');
        setBackupError(`备份文件校验未通过（现有数据未受影响）：${detail}`);
        return;
      }
      setPendingBackup({
        fileName: file.name,
        jsonText,
        summary: preview.summary,
      });
    } catch (cause) {
      setBackupError(`读取备份文件失败：${describe(cause)}`);
    }
  };

  const executePersonalBackupImport = async (mode: PersonalBackupImportMode): Promise<void> => {
    if (!pendingBackup) return;
    setBackupBusy(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const result = await services.backup.importBackup(pendingBackup.jsonText, mode, {
        currentReaderLayout: loadReaderLayoutPrefs(),
        snapshot,
      });
      if (!result.ok) {
        const detail = result.errors
          .slice(0, 4)
          .map((item) => `${item.path}: ${item.message}`)
          .join('；');
        setBackupError(`导入校验失败（现有数据未受影响）：${detail}`);
        return;
      }
      if (result.readerLayout) {
        saveReaderLayoutPrefs(result.readerLayout);
      }
      favorites.refresh();
      reading.refresh();
      blocklist.refresh();
      syncFromService();
      setPendingBackup(null);
      const modeLabel = mode === 'merge' ? '合并导入' : '覆盖恢复';
      const msg = `${modeLabel}完成：收藏 ${result.summary.favoriteArticles + result.summary.favoriteSeries} 项、分组 ${result.summary.favoriteGroups} 个、阅读足迹 ${result.summary.readingHistory} 条、屏蔽标签 ${result.summary.blockedTags} 个。`;
      setBackupNotice(msg);
      showUndoToast(msg);
    } catch (cause) {
      setBackupError(`导入个人数据失败：${describe(cause)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const requestImportPersonalBackup = (): void => {
    if (!pendingBackup) return;
    if (backupImportMode === 'overwrite') {
      setConfirmState({
        title: '确认以备份文件覆盖本机个人数据？',
        body: `将使用「${pendingBackup.fileName}」覆盖当前数据库的收藏夹、自定义分组、阅读历史与进度、书签/笔记、屏蔽标签及外观排版偏好。`,
        note: '仅影响个人阅读资产，不会修改书库正文与 .tpr 文件；建议覆盖前先导出一份当前备份。',
        confirmLabel: '确认覆盖恢复',
        danger: true,
        onConfirm: () => executePersonalBackupImport('overwrite'),
      });
      return;
    }
    void executePersonalBackupImport('merge');
  };

  const exportLogs = async (): Promise<void> => {
    setLogExporting(true);
    setLogError(null);
    setLogNotice(null);
    try {
      const saved = await exportDiagnosticLog(services.logger, {
        appName: services.app.getName(),
        appVersion,
        platformKind: services.platform.kind,
        runMode: runtime
          ? runtime.mode === 'installed'
            ? '安装版'
            : '免安装版'
          : hasTauriInvoke()
            ? '桌面端 Tauri'
            : '浏览器预览',
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        database: snapshot
          ? {
              loaded: true,
              databaseId: snapshot.manifest.databaseId,
              name: snapshot.manifest.name,
              version: snapshot.manifest.version,
              schemaVersion: snapshot.manifest.schemaVersion,
              articles: snapshot.articles.length,
              series: snapshot.series.length,
              tags: snapshot.tags.length,
            }
          : { loaded: false },
        settings: {
          theme: settings.theme,
          uiStyle: settings.uiStyle,
          readingFont: activeFontLabel,
          fontSize: settings.reading.fontSize,
          autoCheckDatabaseUpdate: settings.autoCheckDatabaseUpdate,
        },
      });
      if (saved !== null) {
        setLogNotice(`诊断日志已导出：${saved}`);
      }
    } catch (cause) {
      setLogError(`导出日志失败：${describe(cause)}`);
    } finally {
      setLogExporting(false);
    }
  };

  const copyRecentLogs = async (): Promise<void> => {
    setLogError(null);
    setLogNotice(null);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard) {
        setLogError('当前环境不支持剪贴板复制，请使用「导出诊断日志」按钮。');
        return;
      }
      await navigator.clipboard.writeText(recentLogText);
      setLogNotice('已复制最近日志到剪贴板');
    } catch (cause) {
      setLogError(`复制失败：${describe(cause)}`);
    }
  };

  const requestClearLogs = (): void => {
    setConfirmState({
      title: '清空本地诊断日志？',
      body: '将清除本会话内存缓冲以及本机保存的历史日志文件（不会影响书库与设置）。',
      confirmLabel: '清空日志',
      danger: true,
      onConfirm: async () => {
        setLogClearing(true);
        setLogError(null);
        setLogNotice(null);
        try {
          await services.logger.clear();
          setLogNotice('本地诊断日志已清空');
        } catch (cause) {
          setLogError(`清空日志失败：${describe(cause)}`);
        } finally {
          setLogClearing(false);
        }
      },
    });
  };

  return (
    <div className="mx-auto w-full max-w-[1040px]">
      {/* Simplified Page Header */}
      <header className="mb-3">
        <h1 className="tpr-font-display m-0 text-[26px] font-bold leading-[1.3] text-[var(--tpr-fg)]">
          设置
        </h1>
      </header>

      {/* Sticky Section Anchor Navigation Bar */}
      <nav className="tpr-anchor-nav" aria-label="设置分区快捷导航">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {SECTIONS.map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => scrollToSection(section.id)}
              className={`tpr-anchor-pill${activeSection === section.id ? ' is-active' : ''}`}
            >
              {section.label}
            </button>
          ))}
        </div>
      </nav>

      {/* Global Error / Status Banners */}
      {error !== null ? (
        <div className="tpr-status-banner tpr-status-banner--danger mb-5" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="tpr-btn-icon-only h-7 w-7 shrink-0"
            aria-label="关闭错误提示"
            onClick={() => setError(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {status !== null ? (
        <div className="tpr-status-banner tpr-status-banner--success mb-5" role="status">
          <span>{status}</span>
          <button
            type="button"
            className="tpr-btn-icon-only h-7 w-7 shrink-0"
            aria-label="关闭状态提示"
            onClick={() => setStatus(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      <div className="flex flex-col gap-5">
        {/* ==================== 1. 外观 (#settings-appearance) ==================== */}
        <section
          id="settings-appearance"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-appearance"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-appearance"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                外观
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                切换浅色与深色模式及动效偏好，所有界面均为纯色纸感表面。
              </p>
            </div>
            <span className="tpr-font-mono-num rounded bg-[var(--tpr-surface-warm)] px-2.5 py-1 text-[12px] text-[var(--tpr-fg-2)]">
              {THEME_LABELS[settings.theme]}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-5 pt-5 md:grid-cols-2">
            <div>
              <div className="mb-2 text-[13.5px] font-semibold text-[var(--tpr-fg)]">明暗</div>
              <fieldset className="tpr-seg-group m-0" aria-label="明暗模式">
                {THEMES.map((item) => {
                  const active = settings.theme === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={active}
                      disabled={!ready}
                      onClick={() => void persist({ theme: item.value })}
                      className={`tpr-seg-btn${active ? ' is-active' : ''}`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </fieldset>
              <p className="mt-1.5 mb-0 text-[12px] text-[var(--tpr-muted)]">
                浅色与深色模式独立校准正文对比度，长时间阅读不刺眼。
              </p>
            </div>

            <div className="flex items-start pt-1 md:pt-6">
              <label className="flex cursor-pointer select-none items-start gap-2.5">
                <input
                  type="checkbox"
                  className="tpr-checkbox mt-0.5"
                  checked={settings.reduceMotion}
                  disabled={!ready}
                  onChange={(event) => void persist({ reduceMotion: event.target.checked })}
                />
                <span className="grid gap-0.5">
                  <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">减少动效</span>
                  <span className="text-[12.5px] text-[var(--tpr-muted)]">
                    关闭页面切换、列表淡入等动画；系统已开启「减少动态效果」时会自动生效。
                  </span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* ==================== 2. 阅读排版 (#settings-typography) ==================== */}
        <section
          id="settings-typography"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-typography"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-typography"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                阅读排版
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                只作用于文章正文，右侧预览框实时同步效果；滑动后松手即保存。
              </p>
            </div>
            <button
              type="button"
              disabled={!ready}
              onClick={requestResetTypography}
              className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
            >
              恢复默认排版
            </button>
          </div>

          <div className="grid grid-cols-1 gap-6 pt-5 lg:grid-cols-12">
            {/* Left Controls Column */}
            <div className="flex flex-col gap-5 lg:col-span-6">
              {/* 2.1 内置字体 (4选1) */}
              <div>
                <div className="mb-2 text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                  内置字体
                </div>
                <fieldset
                  className="m-0 grid grid-cols-2 gap-2 border-0 p-0"
                  aria-label="内置阅读字体"
                >
                  {READING_FONT_FAMILIES.map((item) => {
                    const active =
                      readingDraft.customFontId === null && readingDraft.fontFamily === item.value;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        aria-pressed={active}
                        disabled={!ready}
                        onClick={() => chooseReadingFont(item.value)}
                        className={`tpr-btn-ghost h-auto justify-between px-3 py-2${active ? ' is-active' : ''}`}
                      >
                        <span
                          style={
                            item.value === 'serif'
                              ? { fontFamily: 'var(--tpr-font-display)' }
                              : item.value === 'kai'
                                ? { fontFamily: 'var(--tpr-font-kai)' }
                                : undefined
                          }
                        >
                          {FONT_DISPLAY_LABELS[item.value]}
                        </span>
                        <span className="tpr-font-mono-num text-[11px] text-[var(--tpr-muted)]">
                          {item.value}
                        </span>
                      </button>
                    );
                  })}
                </fieldset>
              </div>

              {/* 2.2 自定义本地字体管理 */}
              <div className="tpr-paper-well p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                      自定义本地字体
                    </div>
                    <div className="text-[12px] text-[var(--tpr-muted)]">
                      支持 <span className="tpr-font-mono-num">.ttf / .otf / .woff / .woff2</span>
                      ，单个最大 <span className="tpr-font-mono-num">20 MB</span> · 已导入{' '}
                      <span className="tpr-font-mono-num">
                        {settings.fonts.length}/{MAX_READING_FONTS}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!ready || fontBusy || settings.fonts.length >= MAX_READING_FONTS}
                    onClick={() => fontInputRef.current?.click()}
                    className="tpr-btn-secondary-accent min-h-[30px] px-3 text-[12.5px]"
                  >
                    <svg
                      className="h-3.5 w-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                    <span>{fontBusy ? '处理中…' : '导入本地字体'}</span>
                  </button>
                  <input
                    ref={fontInputRef}
                    type="file"
                    accept={FONT_ACCEPT}
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void importLocalFont(file);
                    }}
                  />
                </div>

                {fontError !== null ? (
                  <p className="mb-2 text-[12.5px] text-[var(--tpr-danger)]">{fontError}</p>
                ) : null}

                {settings.fonts.length === 0 ? (
                  <div className="py-1 text-[12.5px] text-[var(--tpr-muted)]">
                    尚未导入自定义本地字体。
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {settings.fonts.map((asset) => {
                      const active = readingDraft.customFontId === asset.id;
                      return (
                        <div
                          key={asset.id}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                            active
                              ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)]'
                              : 'border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="tpr-truncate text-[13px] font-medium text-[var(--tpr-fg)]">
                              {asset.name}
                            </span>
                            <span className="tpr-font-mono-num shrink-0 rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-fg-2)]">
                              {asset.format.toUpperCase()}
                            </span>
                            <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
                              {asset.importedAt.slice(0, 10)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={!ready || fontBusy}
                              onClick={() => applyLocalFont(asset)}
                              className={
                                active
                                  ? 'tpr-btn-primary min-h-[28px] px-2.5 text-[12px]'
                                  : 'tpr-btn-ghost min-h-[28px] px-2.5 text-[12px]'
                              }
                            >
                              {active ? '使用中' : '使用'}
                            </button>
                            <button
                              type="button"
                              disabled={!ready || fontBusy}
                              onClick={() => requestDeleteLocalFont(asset)}
                              className="tpr-btn-danger-ghost min-h-[28px] px-2 text-[12px]"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2.3 三组范围滑块 */}
              <div className="flex flex-col gap-4 pt-1">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="rangeFontSize"
                      className="text-[13.5px] font-semibold text-[var(--tpr-fg)]"
                    >
                      正文字号
                    </label>
                    <span className="tpr-font-mono-num text-[13px] font-semibold text-[var(--tpr-accent-text)]">
                      {readingDraft.fontSize}px
                    </span>
                  </div>
                  <input
                    id="rangeFontSize"
                    type="range"
                    min={14}
                    max={24}
                    step={1}
                    value={readingDraft.fontSize}
                    disabled={!ready}
                    aria-label="正文字号"
                    className="tpr-range"
                    onChange={(event) =>
                      setReadingDraft((prev) => ({ ...prev, fontSize: Number(event.target.value) }))
                    }
                    onPointerUp={commitReadingDraft}
                    onKeyUp={commitReadingDraft}
                  />
                  <div className="tpr-font-mono-num mt-1 flex justify-between text-[11px] text-[var(--tpr-muted)]">
                    <span>14px</span>
                    <span>18px</span>
                    <span>24px</span>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="rangeLineHeight"
                      className="text-[13.5px] font-semibold text-[var(--tpr-fg)]"
                    >
                      行间距
                    </label>
                    <span className="tpr-font-mono-num text-[13px] font-semibold text-[var(--tpr-accent-text)]">
                      {readingDraft.lineHeight.toFixed(2)}
                    </span>
                  </div>
                  <input
                    id="rangeLineHeight"
                    type="range"
                    min={1.4}
                    max={2.2}
                    step={0.05}
                    value={readingDraft.lineHeight}
                    disabled={!ready}
                    aria-label="正文行间距"
                    className="tpr-range"
                    onChange={(event) =>
                      setReadingDraft((prev) => ({
                        ...prev,
                        lineHeight: Number(event.target.value),
                      }))
                    }
                    onPointerUp={commitReadingDraft}
                    onKeyUp={commitReadingDraft}
                  />
                  <div className="tpr-font-mono-num mt-1 flex justify-between text-[11px] text-[var(--tpr-muted)]">
                    <span>1.40</span>
                    <span>1.80</span>
                    <span>2.20</span>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="rangeParaSpace"
                      className="text-[13.5px] font-semibold text-[var(--tpr-fg)]"
                    >
                      段间距
                    </label>
                    <span className="tpr-font-mono-num text-[13px] font-semibold text-[var(--tpr-accent-text)]">
                      {readingDraft.paragraphSpacing.toFixed(2)}em
                    </span>
                  </div>
                  <input
                    id="rangeParaSpace"
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={readingDraft.paragraphSpacing}
                    disabled={!ready}
                    aria-label="正文段间距"
                    className="tpr-range"
                    onChange={(event) =>
                      setReadingDraft((prev) => ({
                        ...prev,
                        paragraphSpacing: Number(event.target.value),
                      }))
                    }
                    onPointerUp={commitReadingDraft}
                    onKeyUp={commitReadingDraft}
                  />
                  <div className="tpr-font-mono-num mt-1 flex justify-between text-[11px] text-[var(--tpr-muted)]">
                    <span>0.0em</span>
                    <span>1.0em</span>
                    <span>2.0em</span>
                  </div>
                </div>

                {/* 2.4 版心行宽与段首缩进（与阅读器排版浮层统一收口到 settings.reading） */}
                <div className="border-t border-[var(--tpr-border-soft)] pt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                      版心行宽
                    </span>
                    <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                      {READING_COLUMN_WIDTHS.find((w) => w.value === readingDraft.columnWidth)
                        ?.desc ?? readingDraft.columnWidth}
                    </span>
                  </div>
                  <fieldset className="tpr-seg-group m-0" aria-label="版心行宽">
                    {READING_COLUMN_WIDTHS.map((item) => {
                      const active = readingDraft.columnWidth === item.value;
                      return (
                        <button
                          key={item.value}
                          type="button"
                          aria-pressed={active}
                          disabled={!ready}
                          onClick={() => {
                            const next = { ...readingDraft, columnWidth: item.value };
                            setReadingDraft(next);
                            void persist({ reading: next });
                          }}
                          className={`tpr-seg-btn${active ? ' is-active' : ''}`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </fieldset>
                </div>

                <label className="flex cursor-pointer select-none items-start gap-2.5">
                  <input
                    type="checkbox"
                    className="tpr-checkbox mt-0.5"
                    checked={readingDraft.textIndent}
                    disabled={!ready}
                    onChange={(event) => {
                      const next = { ...readingDraft, textIndent: event.target.checked };
                      setReadingDraft(next);
                      void persist({ reading: next });
                    }}
                  />
                  <span className="grid gap-0.5">
                    <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                      中文段首缩进两字
                    </span>
                    <span className="text-[12px] text-[var(--tpr-muted)]">
                      对话体或诗歌体可按需关闭，阅读器内可随时同步切换。
                    </span>
                  </span>
                </label>
              </div>
            </div>

            {/* Right Live Typography Preview Column */}
            <div className="flex flex-col lg:col-span-6">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--tpr-fg)]">实时排版预览</span>
                <span className="tpr-font-mono-num tpr-truncate text-[12px] text-[var(--tpr-muted)]">
                  当前字体：{activeFontLabel}
                </span>
              </div>
              <article
                className="tpr-typo-preview-box flex-1"
                aria-label="阅读排版实时预览"
                style={
                  {
                    '--reading-font-family': fontStack(readingDraft),
                    '--reading-font-size': `${readingDraft.fontSize}px`,
                    '--reading-line-height': String(readingDraft.lineHeight),
                    '--reading-paragraph-gap': `${readingDraft.paragraphSpacing}em`,
                    '--tpr-reader-text-indent': readingDraft.textIndent ? '2em' : '0',
                  } as CSSProperties
                }
              >
                <h4>幻想乡的午后</h4>
                <p>
                  博丽神社的台阶被春日的阳光晒得发暖。灵梦把扫帚靠在柱子上，端起还冒着热气的茶，雾气在微凉的空气里慢慢散开。
                </p>
                <p>
                  「今天的香客，大概又只有风吧。」她小声嘟囔，却并不真的在意，任由日影沿着木板一寸寸移向西边。
                </p>
                <blockquote>段落之间留出呼吸的余地，读起来才不累。</blockquote>
                <ul>
                  <li>字号随滑杆实时变化</li>
                  <li>行距与段距各自独立调节</li>
                </ul>
              </article>
            </div>
          </div>
        </section>

        {/* ==================== 3. 编辑器入口（独立轻量面板） ==================== */}
        <section className="tpr-paper-card px-6 py-5" aria-labelledby="heading-editor-entry">
          <div className="flex items-start justify-between gap-4">
            <label className="flex flex-1 cursor-pointer select-none items-start gap-3">
              <input
                type="checkbox"
                className="tpr-checkbox mt-0.5"
                checked={settings.showArticleEditorLink}
                disabled={!ready}
                onChange={(event) => void persist({ showArticleEditorLink: event.target.checked })}
              />
              <span className="grid gap-0.5">
                <span
                  id="heading-editor-entry"
                  className="text-[15px] font-semibold text-[var(--tpr-fg)]"
                >
                  在文章详情页显示「编辑」入口
                </span>
                <span className="text-[13px] text-[var(--tpr-muted)]">
                  默认关闭。开启后，可直接从文章详情页跳转至编辑器中的对应文章条目。
                </span>
              </span>
            </label>
            <span
              className={`tpr-font-mono-num shrink-0 rounded px-2 py-0.5 text-[12px] ${
                settings.showArticleEditorLink
                  ? 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                  : 'bg-[var(--tpr-surface-warm)] text-[var(--tpr-muted)]'
              }`}
            >
              {settings.showArticleEditorLink ? '已开启' : '已关闭'}
            </span>
          </div>
        </section>

        {/* ==================== 4. 屏蔽标签 (#settings-blocklist) ==================== */}
        <section
          id="settings-blocklist"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-blocklist"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-blocklist"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                内容过滤与屏蔽标签
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                控制全局 R18
                显示开关与标签屏蔽名单；被屏蔽标签的作品会在文章库、首页抽卡、精选、顶栏搜索与全文搜索中排除（全文搜索页支持临时关闭）。
              </p>
            </div>
            <button
              type="button"
              disabled={blocklist.tags.length === 0}
              onClick={() =>
                setConfirmState({
                  title: '确认清空屏蔽列表？',
                  body: `将取消全部 ${blocklist.tags.length} 个已屏蔽标签，相关作品会重新在列表与搜索结果中显示。`,
                  confirmLabel: '全部取消',
                  danger: true,
                  onConfirm: () => blocklist.clear(),
                })
              }
              className="tpr-btn-danger-ghost"
            >
              全部取消
            </button>
          </div>

          <div className="flex flex-col gap-5 pt-5">
            {/* 被屏蔽作品展示方式（显示屏蔽态占位 vs 彻底隐藏） */}
            <div>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                  被屏蔽作品展示方式
                </span>
                <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                  {settings.blockedDisplayMode === 'placeholder' ? '折叠显示屏蔽态' : '彻底隐藏'} ·{' '}
                  {settings.showR18 ? '允许 R18' : '屏蔽 R18'} · {blocklist.tags.length} 个屏蔽标签
                </span>
              </div>
              <p className="mt-0 mb-3 text-[12.5px] text-[var(--tpr-muted)]">
                决定命中屏蔽规则的作品在文章库、搜索结果与首页抽卡中的呈现方式，更改会立即持久化并同步。
              </p>
              <fieldset
                className="m-0 grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2"
                aria-label="被屏蔽作品展示方式"
              >
                <button
                  type="button"
                  aria-pressed={settings.blockedDisplayMode === 'placeholder'}
                  disabled={!ready}
                  onClick={() => void persist({ blockedDisplayMode: 'placeholder' })}
                  className={`tpr-mode-choice-card ${
                    settings.blockedDisplayMode === 'placeholder' ? 'is-selected' : ''
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                      显示为已屏蔽状态
                    </span>
                    <span className="tpr-radio-dot" aria-hidden="true" />
                  </div>
                  <span className="text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                    在列表中折叠为实色素笺屏蔽卡片，明确标出是否涉及 R18
                    或命中屏蔽标签，支持单条临时展开。
                  </span>
                </button>

                <button
                  type="button"
                  aria-pressed={settings.blockedDisplayMode === 'hide'}
                  disabled={!ready}
                  onClick={() => void persist({ blockedDisplayMode: 'hide' })}
                  className={`tpr-mode-choice-card ${
                    settings.blockedDisplayMode === 'hide' ? 'is-selected' : ''
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                      彻底隐藏
                    </span>
                    <span className="tpr-radio-dot" aria-hidden="true" />
                  </div>
                  <span className="text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                    从文章库、搜索结果、抽卡池与精选列表中完全移除；当结果全被隐藏时在空态提供弱提示与一键临时查看。
                  </span>
                </button>
              </fieldset>
            </div>

            {/* 全局 R18 显示开关 */}
            <div className="flex items-start justify-between gap-4 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-4 py-3.5">
              <label className="flex flex-1 cursor-pointer select-none items-start gap-3">
                <input
                  type="checkbox"
                  className="tpr-checkbox mt-0.5"
                  checked={settings.showR18}
                  disabled={!ready}
                  onChange={(event) => void persist({ showR18: event.target.checked })}
                />
                <span className="grid gap-0.5">
                  <span className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                    全局显示 R18 分级作品
                  </span>
                  <span className="text-[12.5px] text-[var(--tpr-muted)]">
                    默认开启。关闭后，文章库、首页抽卡、精选推荐、收藏夹与顶栏搜索默认隐藏含 R18
                    情节标签的作品；页面内仍可临时覆盖本次显示。
                  </span>
                </span>
              </label>
              <span
                className={`tpr-font-mono-num shrink-0 rounded px-2 py-0.5 text-[12px] ${
                  settings.showR18
                    ? 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                    : 'bg-[var(--tpr-surface)] text-[var(--tpr-muted)] border border-[var(--tpr-border-soft)]'
                }`}
              >
                {settings.showR18 ? '默认显示' : '默认隐藏'}
              </span>
            </div>

            {/* 已屏蔽列表 */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                  已屏蔽标签{' '}
                  <span className="tpr-font-mono-num font-normal text-[var(--tpr-muted)]">
                    ({blocklist.tags.length})
                  </span>
                </span>
              </div>
              {blocklist.tags.length === 0 ? (
                <div className="tpr-paper-well px-4 py-3 text-[13px] text-[var(--tpr-muted)]">
                  当前没有屏蔽任何标签。在下方搜索或点击候选标签即可添加屏蔽。
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {blocklist.tags.map((tag) => (
                    <span key={tag.id} className={`tpr-block-pill${tag.stale ? ' is-stale' : ''}`}>
                      <span className={tag.stale ? 'line-through' : ''}>#{tag.name}</span>
                      {tag.stale ? (
                        <span className="rounded border border-[var(--tpr-stale-border)] bg-[var(--tpr-surface)] px-1.5 text-[10.5px] text-[var(--tpr-stale-fg)]">
                          已失效
                        </span>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`取消屏蔽 ${tag.name}`}
                        className="tpr-block-pill-remove"
                        onClick={() => void blocklist.remove(tag.id)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* 添加屏蔽标签 */}
            <div className="border-t border-[var(--tpr-border-soft)] pt-3">
              <label
                htmlFor="blockTagSearchInput"
                className="mb-2 block text-[13px] font-semibold text-[var(--tpr-fg)]"
              >
                添加屏蔽标签
              </label>
              <div className="relative max-w-[420px]">
                <svg
                  className="pointer-events-none absolute top-1/2 left-3 h-[15px] w-[15px] -translate-y-1/2 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7.5" />
                  <path d="M20 20l-3.8-3.8" />
                </svg>
                <input
                  id="blockTagSearchInput"
                  aria-label="搜索要屏蔽的标签"
                  type="text"
                  className="tpr-paper-input pl-9"
                  value={tagQuery}
                  onChange={(event) => setTagQuery(event.target.value)}
                  placeholder="输入标签名称或别名…"
                  disabled={!snapshot}
                  autoComplete="off"
                />
              </div>
              <div className="mt-3">
                {snapshot ? (
                  <>
                    <div className="mb-2 text-[12px] text-[var(--tpr-muted)]">
                      点击候选标签直接加入屏蔽列表：
                    </div>
                    {availableTags.length === 0 ? (
                      <div className="py-1 text-[12.5px] text-[var(--tpr-muted)]">
                        没有匹配的未屏蔽候选标签。
                      </div>
                    ) : (
                      <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
                        {availableTags.map((tag) => (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => void blocklist.toggle({ id: tag.id, name: tag.name })}
                            className="tpr-candidate-pill"
                          >
                            <span className="text-[var(--tpr-muted)]">+</span>
                            <span>#{tag.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="py-1 text-[12.5px] text-[var(--tpr-muted)]">
                    先导入数据库，才能选择标签。
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 4. 个人数据备份与恢复 (#settings-personal-backup) ==================== */}
        <section
          id="settings-personal-backup"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-personal-backup"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-personal-backup"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                个人数据备份与恢复
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                导出或迁移本机的收藏夹与自定义分组、阅读历史与进度、书签/笔记、屏蔽标签及外观排版偏好（不含书库正文）。
              </p>
            </div>
            <span className="tpr-font-mono-num rounded bg-[var(--tpr-surface-warm)] px-2.5 py-1 text-[12px] text-[var(--tpr-fg-2)]">
              JSON Schema v{PERSONAL_BACKUP_SCHEMA_VERSION}
            </span>
          </div>

          <div className="flex flex-col gap-4 pt-5">
            <div className="tpr-paper-well grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
              <div>
                <div className="text-[12px] text-[var(--tpr-muted)]">已收藏作品</div>
                <div className="tpr-font-mono-num mt-0.5 text-[16px] font-semibold text-[var(--tpr-fg)]">
                  {favorites.entries.articles.length + favorites.entries.series.length}
                </div>
              </div>
              <div>
                <div className="text-[12px] text-[var(--tpr-muted)]">自定义分组</div>
                <div className="tpr-font-mono-num mt-0.5 text-[16px] font-semibold text-[var(--tpr-fg)]">
                  {favorites.groups.length}
                </div>
              </div>
              <div>
                <div className="text-[12px] text-[var(--tpr-muted)]">阅读足迹</div>
                <div className="tpr-font-mono-num mt-0.5 text-[16px] font-semibold text-[var(--tpr-fg)]">
                  {reading.history.length}
                </div>
              </div>
              <div>
                <div className="text-[12px] text-[var(--tpr-muted)]">屏蔽标签</div>
                <div className="tpr-font-mono-num mt-0.5 text-[16px] font-semibold text-[var(--tpr-fg)]">
                  {blocklist.tags.length}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={backupBusy || !ready}
                onClick={() => void exportPersonalBackup()}
                className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]"
              >
                <svg
                  className="h-[15px] w-[15px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>{backupBusy ? '处理中…' : '导出个人数据备份 (.json)'}</span>
              </button>

              <button
                type="button"
                disabled={backupBusy || !ready}
                onClick={() => backupInputRef.current?.click()}
                className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13.5px]"
              >
                <svg
                  className="h-[15px] w-[15px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                <span>选择备份文件导入 (.json)</span>
              </button>

              <input
                ref={backupInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void selectPersonalBackupFile(file);
                }}
              />
            </div>

            {backupError !== null ? (
              <div className="tpr-status-banner tpr-status-banner--danger text-[13px]" role="alert">
                <span className="break-all">{backupError}</span>
                <button
                  type="button"
                  className="tpr-btn-icon-only h-7 w-7 shrink-0"
                  aria-label="关闭备份错误提示"
                  onClick={() => setBackupError(null)}
                >
                  ×
                </button>
              </div>
            ) : null}

            {backupNotice !== null ? (
              <div
                className="tpr-status-banner tpr-status-banner--success text-[13px]"
                role="status"
              >
                <span className="break-all">{backupNotice}</span>
                <button
                  type="button"
                  className="tpr-btn-icon-only h-7 w-7 shrink-0"
                  aria-label="关闭备份提示"
                  onClick={() => setBackupNotice(null)}
                >
                  ×
                </button>
              </div>
            ) : null}

            {pendingBackup ? (
              <div className="tpr-paper-well flex flex-col gap-4 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-3">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                      已校验备份文件：{pendingBackup.fileName}
                    </div>
                    <div className="tpr-font-mono-num mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                      Schema v{pendingBackup.summary.schemaVersion} · 导出时间{' '}
                      {pendingBackup.summary.exportedAt.slice(0, 19).replace('T', ' ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[28px] px-2.5 text-[12px]"
                    onClick={() => setPendingBackup(null)}
                  >
                    取消导入
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-[12.5px] text-[var(--tpr-fg-2)] sm:grid-cols-3">
                  <div>
                    收藏文章/系列：
                    <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                      {pendingBackup.summary.favoriteArticles} /{' '}
                      {pendingBackup.summary.favoriteSeries}
                    </span>
                  </div>
                  <div>
                    自定义分组：
                    <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                      {pendingBackup.summary.favoriteGroups} 个
                    </span>
                  </div>
                  <div>
                    阅读进度/历史：
                    <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                      {pendingBackup.summary.readingArticles} 篇 /{' '}
                      {pendingBackup.summary.readingHistory} 条
                    </span>
                  </div>
                  <div>
                    书签与笔记：
                    <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                      {pendingBackup.summary.bookmarks} 条
                    </span>
                  </div>
                  <div>
                    屏蔽标签：
                    <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                      {pendingBackup.summary.blockedTags} 个
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">选择恢复策略</div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                        backupImportMode === 'merge'
                          ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)]'
                          : 'border-[var(--tpr-border)] bg-[var(--tpr-surface)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="backupImportMode"
                        value="merge"
                        checked={backupImportMode === 'merge'}
                        onChange={() => setBackupImportMode('merge')}
                        className="mt-0.5"
                      />
                      <span className="grid gap-0.5">
                        <span className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                          合并导入（推荐）
                        </span>
                        <span className="text-[12px] text-[var(--tpr-muted)]">
                          保留本机现有收藏、分组与屏蔽列表，与备份取并集；同篇阅读进度保留较新记录。
                        </span>
                      </span>
                    </label>

                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                        backupImportMode === 'overwrite'
                          ? 'border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)]'
                          : 'border-[var(--tpr-border)] bg-[var(--tpr-surface)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="backupImportMode"
                        value="overwrite"
                        checked={backupImportMode === 'overwrite'}
                        onChange={() => setBackupImportMode('overwrite')}
                        className="mt-0.5"
                      />
                      <span className="grid gap-0.5">
                        <span className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                          覆盖恢复
                        </span>
                        <span className="text-[12px] text-[var(--tpr-muted)]">
                          以备份文件整体替换当前数据库的收藏、分组、阅读足迹、书签与屏蔽标签。
                        </span>
                      </span>
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => setPendingBackup(null)}
                    className="tpr-btn-ghost min-h-[34px] px-3.5 text-[13px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={requestImportPersonalBackup}
                    className={
                      backupImportMode === 'overwrite'
                        ? 'tpr-btn-danger min-h-[34px] px-4 text-[13px]'
                        : 'tpr-btn-primary min-h-[34px] px-4 text-[13px]'
                    }
                  >
                    {backupBusy
                      ? '恢复中…'
                      : backupImportMode === 'overwrite'
                        ? '执行覆盖恢复'
                        : '执行合并导入'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {/* ==================== 5. 数据库源 (#settings-source) ==================== */}
        <section
          id="settings-source"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-source"
        >
          <div className="border-b border-[var(--tpr-border-soft)] pb-4">
            <h2
              id="heading-source"
              className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
            >
              数据库源
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
              配置默认同步仓库或发布资产地址，支持{' '}
              <span className="tpr-font-mono-num">owner/repo</span>、GitHub 仓库地址、Release
              页面地址与资产直链。
            </p>
          </div>

          <div className="flex flex-col gap-5 pt-5">
            <div>
              <label
                htmlFor="dbSourceInput"
                className="mb-2 block text-[13.5px] font-semibold text-[var(--tpr-fg)]"
              >
                默认数据库源
              </label>
              <input
                id="dbSourceInput"
                aria-label="默认数据库源"
                type="text"
                className="tpr-paper-input tpr-font-mono-num text-[13px]"
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder={DEFAULT_DATABASE_SOURCE}
                disabled={!ready}
              />
              <div className="mt-1.5 text-[12.5px] text-[var(--tpr-muted)]">
                内置默认源：
                <span className="tpr-font-mono-num break-all">{DEFAULT_DATABASE_SOURCE}</span>
              </div>
            </div>

            <div>
              <label
                htmlFor="dbMirrorInput"
                className="mb-2 block text-[13.5px] font-semibold text-[var(--tpr-fg)]"
              >
                GitHub 镜像加速前缀（可选）
              </label>
              <input
                id="dbMirrorInput"
                aria-label="GitHub 镜像加速前缀"
                type="text"
                className="tpr-paper-input tpr-font-mono-num text-[13px]"
                value={mirrorUrl}
                onChange={(event) => setMirrorUrl(event.target.value)}
                placeholder="留空直连 GitHub；或填 https://镜像域名（失败时自动回退直连）"
                disabled={!ready}
              />
              <div className="mt-1.5 text-[12px] text-[var(--tpr-muted)]">
                同时作用于程序更新与数据库更新；仅接受 HTTPS 地址，镜像不可达时自动回退直连。
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!ready}
                onClick={() => {
                  setSource(DEFAULT_DATABASE_SOURCE);
                  setMirrorUrl('');
                }}
                className="tpr-btn-ghost min-h-[36px]"
              >
                恢复内置默认
              </button>
              <button
                type="button"
                disabled={!ready}
                onClick={() => void persist({ defaultSource: source, mirrorUrl })}
                className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]"
              >
                保存
              </button>
              <button
                type="button"
                disabled={checking}
                onClick={() => void checkUpdate()}
                className="tpr-btn-secondary-accent min-h-[36px] px-3.5 text-[13.5px]"
              >
                {checking ? '检查中…' : '检查更新'}
              </button>
              <button
                type="button"
                disabled={library.busy}
                onClick={() => void redownload()}
                className="tpr-btn-ghost min-h-[36px]"
              >
                {library.busy ? '导入中…' : '重新下载并导入'}
              </button>
            </div>

            {update !== null ? (
              <div
                className={`rounded-lg border px-4 py-3 text-[13.5px] ${
                  update.upToDate
                    ? 'border-[var(--tpr-success-border)] bg-[var(--tpr-success-soft)] text-[var(--tpr-fg)]'
                    : 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-fg)]'
                }`}
              >
                <p className="m-0">
                  源：
                  <span className="tpr-font-mono-num">
                    {update.owner}/{update.repo}
                  </span>
                  {update.assetName ? `（${update.assetName}）` : '（没有 .tpr 资产）'}
                </p>
                <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-fg-2)]">
                  当前版本：
                  <span className="tpr-font-mono-num">{update.current ?? '未导入数据库'}</span> ·
                  最新版本：<span className="tpr-font-mono-num">{update.latest}</span>
                </p>
                <p className="mt-1.5 mb-0 font-semibold">
                  {update.upToDate ? '已是最新版本。' : '有新版本可用，可点「重新下载并导入」。'}
                </p>
              </div>
            ) : null}

            {/* 自动更新子区 */}
            <div className="tpr-paper-well flex flex-col gap-3 p-4">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">自动更新</div>
              <label className="flex cursor-pointer select-none items-start gap-2.5">
                <input
                  type="checkbox"
                  className="tpr-checkbox mt-0.5"
                  checked={settings.autoCheckDatabaseUpdate}
                  disabled={!ready}
                  onChange={(event) =>
                    void persist({ autoCheckDatabaseUpdate: event.target.checked })
                  }
                />
                <span className="grid gap-0.5">
                  <span className="text-[13.5px] font-medium text-[var(--tpr-fg)]">
                    启动时自动检查数据库更新
                  </span>
                  <span className="text-[12.5px] text-[var(--tpr-muted)]">
                    只检查远端版本并在界面提示，不会静默覆盖当前本地库；检查失败会静默忽略。
                  </span>
                </span>
              </label>

              <label
                className={`flex select-none items-start gap-2.5 pl-6 ${
                  !ready || !settings.autoCheckDatabaseUpdate
                    ? 'cursor-not-allowed opacity-55'
                    : 'cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  className="tpr-checkbox mt-0.5"
                  checked={settings.autoImportDatabaseUpdate}
                  disabled={!ready || !settings.autoCheckDatabaseUpdate}
                  onChange={(event) =>
                    void persist({ autoImportDatabaseUpdate: event.target.checked })
                  }
                />
                <span className="grid gap-0.5">
                  <span className="text-[13.5px] font-medium text-[var(--tpr-fg)]">
                    发现更新后自动下载并导入
                  </span>
                  <span className="text-[12.5px] text-[var(--tpr-muted)]">
                    需先勾选「启动时自动检查数据库更新」方可启用；会用新数据库覆盖当前库内容，建议先备份。
                  </span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* ==================== 6. 项目仓库（独立轻量面板） ==================== */}
        <section className="tpr-paper-card px-6 py-5" aria-labelledby="heading-repo">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2
                id="heading-repo"
                className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
              >
                项目仓库
              </h2>
              <div className="tpr-font-mono-num tpr-truncate mt-1 text-[13px] text-[var(--tpr-muted)]">
                {REPOSITORY_URL}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void openRepository()}
              className="tpr-btn-secondary-accent min-h-[36px] px-3.5 text-[13.5px]"
            >
              <span>喜欢就给个star⭐吧</span>
              <svg
                className="h-3.5 w-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </button>
          </div>
          {repoError !== null ? (
            <p className="mt-2 mb-0 text-[12.5px] text-[var(--tpr-danger)]">{repoError}</p>
          ) : null}
        </section>

        {/* ==================== 7. 程序更新 (#settings-app-update) ==================== */}
        <section
          id="settings-app-update"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-app-update"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-app-update"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                程序更新
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                当前版本：
                <span className="tpr-font-mono-num font-semibold text-[var(--tpr-fg)]">
                  v{appVersion}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={appChecking}
              onClick={() => void checkAppUpdate()}
              className="tpr-btn-ghost"
            >
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
              <span>{appChecking ? '检查中…' : '检查程序更新'}</span>
            </button>
          </div>

          <div className="mt-4">
            <label className="flex cursor-pointer select-none items-start gap-2.5">
              <input
                type="checkbox"
                className="tpr-checkbox mt-0.5"
                checked={settings.autoCheckAppUpdate}
                disabled={!ready}
                onChange={(event) => void persist({ autoCheckAppUpdate: event.target.checked })}
              />
              <span className="grid gap-0.5">
                <span className="text-[13.5px] font-medium text-[var(--tpr-fg)]">
                  启动时自动检查程序更新
                </span>
                <span className="text-[12.5px] text-[var(--tpr-muted)]">
                  静默读取静态清单，发现新版本后弹窗提示并支持应用内一键下载校验更新。
                </span>
              </span>
            </label>
          </div>

          {appError !== null ? (
            <div className="tpr-status-banner tpr-status-banner--danger mt-4">{appError}</div>
          ) : null}

          {appUpdate !== null ? (
            appUpdate.upToDate ? (
              <div className="mt-4 rounded-lg border border-[var(--tpr-success-border)] bg-[var(--tpr-success-soft)] p-4 text-[13.5px] text-[var(--tpr-fg)]">
                <div className="font-semibold">已是最新版本（{appUpdate.latest}）</div>
                <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-fg-2)]">
                  当前版本 {appUpdate.current ?? '未知'}
                  {appUpdate.publishedAt ? ` · 发布于 ${appUpdate.publishedAt.slice(0, 10)}` : ''}
                </p>
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-block h-2 w-2 rounded-full bg-[var(--tpr-accent)]"
                      aria-hidden="true"
                    />
                    <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                      检测到新版本{' '}
                      <span className="tpr-font-mono-num text-[var(--tpr-accent-text)]">
                        {appUpdate.latest}
                      </span>
                    </span>
                  </div>
                  {appUpdate.publishedAt ? (
                    <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                      发布于 {appUpdate.publishedAt.slice(0, 10)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0 mb-3.5 text-[13px] text-[var(--tpr-fg-2)]">
                  当前版本 {appUpdate.current ?? '未知'}，可前往发布页或直接下载新版安装包。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {services.platform.updater ? (
                    <button
                      type="button"
                      onClick={() => appUpdateController?.openAppUpdate(appUpdate)}
                      className="tpr-btn-primary min-h-[34px] px-3.5 text-[13px]"
                    >
                      应用内一键更新
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void openAppLink(appUpdate.releaseUrl)}
                    className="tpr-btn-ghost min-h-[34px]"
                  >
                    打开发布页
                  </button>
                  {appUpdate.setup ? (
                    <button
                      type="button"
                      onClick={() => void openAppLink(appUpdate.setup?.url ?? appUpdate.releaseUrl)}
                      className="tpr-btn-primary min-h-[34px] px-3.5 text-[13px]"
                    >
                      下载安装版
                    </button>
                  ) : null}
                  {appUpdate.portable ? (
                    <button
                      type="button"
                      onClick={() =>
                        void openAppLink(appUpdate.portable?.url ?? appUpdate.releaseUrl)
                      }
                      className="tpr-btn-secondary-accent min-h-[34px] px-3.5 text-[13px]"
                    >
                      下载免安装版
                    </button>
                  ) : null}
                </div>
              </div>
            )
          ) : null}
        </section>

        {/* ==================== 7. 诊断与日志 (#settings-logs) ==================== */}
        <section
          id="settings-logs"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-logs"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="heading-logs"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                诊断与日志
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                程序会自动记录运行日志与错误堆栈（仅保存在本机，不包含文章正文）。遇到 bug
                时可导出日志文件发给开发者排查。
              </p>
            </div>
            <span className="tpr-font-mono-num rounded bg-[var(--tpr-surface-warm)] px-2.5 py-1 text-[12px] text-[var(--tpr-fg-2)]">
              本会话 {logStats.sessionCount} 条 · 错误 {logStats.errorCount} · 警告{' '}
              {logStats.warnCount}
            </span>
          </div>

          <dl className="tpr-info-dl mt-4">
            <dt>日志目录</dt>
            <dd className="tpr-font-mono-num text-[12.5px]">{logStats.logDir}</dd>

            <dt>当前体积</dt>
            <dd className="tpr-font-mono-num text-[12.5px]">
              {(logStats.currentFileBytes / 1024).toFixed(1)} KB
              {logStats.hasPreviousFile ? '（含历史轮转日志）' : ''}
            </dd>
          </dl>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={logExporting || logClearing}
              onClick={() => void exportLogs()}
              className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]"
            >
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>{logExporting ? '导出中…' : '导出诊断日志'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowLogPreview((prev) => !prev)}
              aria-expanded={showLogPreview}
              className="tpr-btn-ghost min-h-[36px] px-3.5 text-[13px]"
            >
              {showLogPreview ? '收起最近日志' : '查看最近日志'}
            </button>

            <button
              type="button"
              disabled={logClearing || logExporting}
              onClick={requestClearLogs}
              className="tpr-btn-danger-ghost min-h-[36px] px-3 text-[13px]"
            >
              {logClearing ? '清空中…' : '清空日志'}
            </button>
          </div>

          {logError !== null ? (
            <div
              className="tpr-status-banner tpr-status-banner--danger mt-4 text-[13px]"
              role="alert"
            >
              <span>{logError}</span>
              <button
                type="button"
                className="tpr-btn-icon-only h-7 w-7 shrink-0"
                aria-label="关闭日志错误提示"
                onClick={() => setLogError(null)}
              >
                ×
              </button>
            </div>
          ) : null}

          {logNotice !== null ? (
            <div
              className="tpr-status-banner tpr-status-banner--success mt-4 text-[13px]"
              role="status"
            >
              <span className="break-all">{logNotice}</span>
              <button
                type="button"
                className="tpr-btn-icon-only h-7 w-7 shrink-0"
                aria-label="关闭日志提示"
                onClick={() => setLogNotice(null)}
              >
                ×
              </button>
            </div>
          ) : null}

          {showLogPreview ? (
            <div className="tpr-paper-well mt-4 p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg)]">
                  最近日志预览（最多 50 条）
                </span>
                <button
                  type="button"
                  onClick={() => void copyRecentLogs()}
                  className="tpr-btn-ghost min-h-[28px] px-2.5 text-[12px]"
                >
                  复制预览内容
                </button>
              </div>
              <pre className="tpr-font-mono-num m-0 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] p-3 text-[11.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                {recentLogText}
              </pre>
            </div>
          ) : null}
        </section>

        {/* ==================== 8. 关于 (#settings-about) ==================== */}
        <section
          id="settings-about"
          className="tpr-paper-card scroll-mt-16 p-6"
          aria-labelledby="heading-about"
        >
          <div className="pb-4">
            <h2
              id="heading-about"
              className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
            >
              关于
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
              当前桌面客户端的运行环境与本地目录信息；版本号来自程序自身。
            </p>
          </div>

          <dl className="tpr-info-dl">
            <dt>版本</dt>
            <dd className="tpr-font-mono-num">{runtime?.version ?? appVersion ?? '—'}</dd>

            <dt>运行方式</dt>
            <dd>
              {runtime
                ? runtime.mode === 'installed'
                  ? '安装版'
                  : '免安装版'
                : runtimeLoading
                  ? '读取中…'
                  : hasTauriInvoke()
                    ? '读取失败（详情见控制台）'
                    : '浏览器预览（无 Tauri）'}
            </dd>

            <dt>平台类型</dt>
            <dd>{hasTauriInvoke() ? '桌面端 Tauri' : '浏览器预览'}</dd>

            <dt>程序路径</dt>
            <dd className="tpr-font-mono-num text-[12.5px]">{runtime?.exePath ?? '—'}</dd>

            <dt>数据目录</dt>
            <dd className="tpr-font-mono-num text-[12.5px]">
              {runtime?.dataDir ?? services.platform.paths.dataDir}
            </dd>

            <dt>安装版状态</dt>
            <dd className="text-[13px]">
              {runtime?.install
                ? `${runtime.install.version || '未知版本'} · ${runtime.install.location}`
                : '未安装（当前为免安装版，或本机没有注册表记录）'}
            </dd>
          </dl>

          {runtime?.install?.version && runtime.install.version !== runtime.version ? (
            <div className="tpr-status-banner tpr-status-banner--warn mt-4 text-[12.5px]">
              安装版仍是 {runtime.install.version}，与当前 {runtime.version}{' '}
              不一致。双击仓库根目录的 「发布更新.cmd」可一次性重建并覆盖两版。
            </div>
          ) : null}

          <p className="mt-3 mb-0 text-[12px] text-[var(--tpr-muted)]">
            升级：双击仓库根目录「发布更新.cmd」，或执行{' '}
            <span className="tpr-font-mono-num">corepack pnpm release</span> ——
            会重建、覆盖安装版、刷新 <span className="tpr-font-mono-num">dist/portable/</span>{' '}
            免安装目录，并核对两版版本号。
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-4">
            <div>
              <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">新手教程与引导</div>
              <p className="mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                两章九步，随时可以重看。
              </p>
            </div>
            <button
              type="button"
              onClick={() => startTour('basic')}
              className="tpr-btn-secondary-accent min-h-[36px] px-3.5 text-[13.5px]"
            >
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
              </svg>
              <span>重新查看新手教程</span>
            </button>
          </div>
        </section>

        {/* ==================== 9. 当前数据库（独立面板） ==================== */}
        <section
          id="settings-current-db"
          className="tpr-paper-card p-6"
          aria-labelledby="heading-current-db"
        >
          <div className="border-b border-[var(--tpr-border-soft)] pb-4">
            <h2
              id="heading-current-db"
              className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
            >
              当前数据库
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
              查看当前已加载书库的标识信息并自定义显示名称；databaseId 与文章数据不变。
            </p>
          </div>

          {snapshot ? (
            <form
              className="flex flex-col gap-5 pt-5"
              onSubmit={(event) => {
                event.preventDefault();
                void renameDatabase();
              }}
            >
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="dbNameInput"
                    className="text-[13.5px] font-semibold text-[var(--tpr-fg)]"
                  >
                    数据库名称
                  </label>
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    {databaseName.length} / 200
                  </span>
                </div>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <input
                    id="dbNameInput"
                    aria-label="数据库名称"
                    type="text"
                    maxLength={200}
                    className="tpr-paper-input flex-1"
                    value={databaseName}
                    placeholder="给这个库起个名字"
                    disabled={renaming}
                    onChange={(event) => {
                      setDatabaseName(event.target.value);
                      setNameError(null);
                      setNameNotice(null);
                    }}
                  />
                  <button
                    type="submit"
                    disabled={
                      renaming ||
                      databaseName.trim() === '' ||
                      databaseName.trim() === snapshot.manifest.name
                    }
                    className="tpr-btn-primary min-h-[38px] shrink-0 px-4 text-[13.5px]"
                  >
                    {renaming ? '保存中…' : '保存名称'}
                  </button>
                </div>
                <p className="mt-1.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                  1–200 个字符；保存后首页「当前数据库」、设置页与导出文件名立即更新。
                </p>
                {nameError !== null ? (
                  <p className="mt-2 mb-0 text-[12.5px] text-[var(--tpr-danger)]">{nameError}</p>
                ) : null}
                {nameNotice !== null ? (
                  <p className="mt-2 mb-0 text-[12.5px] text-[var(--tpr-success)]">{nameNotice}</p>
                ) : null}
              </div>

              <dl className="tpr-info-dl">
                <dt>databaseId</dt>
                <dd className="tpr-font-mono-num text-[13px]">{snapshot.manifest.databaseId}</dd>

                <dt>schema 版本</dt>
                <dd className="tpr-font-mono-num text-[13px]">{snapshot.manifest.schemaVersion}</dd>

                <dt>包版本</dt>
                <dd className="tpr-font-mono-num text-[13px]">{currentVersion ?? '—'}</dd>
              </dl>
            </form>
          ) : (
            <div className="pt-5">
              <div className="tpr-paper-well flex flex-wrap items-center justify-between gap-4 p-5">
                <div>
                  <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                    当前尚未打开任何本地数据库
                  </div>
                  <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                    请先前往「导入数据库」导入 .tpr 书库包，或从配置的数据库源下载默认书库。
                  </p>
                </div>
                <Link to="/import" className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]">
                  前往导入数据库
                </Link>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Solid Paper Confirmation Dialog (NO glassmorphism) */}
      {confirmState ? (
        <div className="tpr-dialog-backdrop" role="presentation">
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭确认弹窗"
            className="fixed inset-0 cursor-default border-0 bg-transparent p-0"
            onClick={() => setConfirmState(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="settingsConfirmTitle"
            className="tpr-paper-dialog relative z-10 max-w-[440px]"
          >
            <div className="flex items-center justify-between border-b border-[var(--tpr-border-soft)] px-5 py-4">
              <h2
                id="settingsConfirmTitle"
                className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
              >
                {confirmState.title}
              </h2>
              <button
                type="button"
                aria-label="关闭确认弹窗"
                onClick={() => setConfirmState(null)}
                className="tpr-btn-icon-only h-8 w-8"
              >
                ×
              </button>
            </div>
            <div className="px-5 py-4 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
              <p className="m-0">{confirmState.body}</p>
              {confirmState.note ? (
                <div className="tpr-paper-well mt-3 px-3 py-2 text-[12.5px] text-[var(--tpr-muted)]">
                  {confirmState.note}
                </div>
              ) : null}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--tpr-border-soft)] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="tpr-btn-ghost min-h-[34px]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = confirmState.onConfirm;
                  setConfirmState(null);
                  void action();
                }}
                className={
                  confirmState.danger
                    ? 'tpr-btn-danger min-h-[34px]'
                    : 'tpr-btn-primary min-h-[34px] px-4 text-[13px]'
                }
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Undoable Paper Toast */}
      {undoToast ? (
        <div className="tpr-undo-toast" role="status" aria-live="polite">
          <span>{undoToast.message}</span>
          {undoToast.onUndo ? (
            <button
              type="button"
              className="tpr-undo-toast-btn"
              onClick={() => {
                const fn = undoToast.onUndo;
                setUndoToast(null);
                if (undoTimerRef.current !== null) {
                  window.clearTimeout(undoTimerRef.current);
                  undoTimerRef.current = null;
                }
                fn?.();
              }}
            >
              撤销
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
