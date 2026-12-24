/**
 * 个人数据备份与恢复（纯业务逻辑，无 DOM / Tauri 依赖）：
 *
 * 覆盖：
 * - 收藏夹与自定义书单/分组（favorites + favoriteGroups）
 * - 阅读历史与进度（reading）
 * - 书签/笔记（bookmarks，按库独立存 `user/{databaseId}.bookmarks.json`）
 * - 屏蔽标签 ID 列表（blocklist）
 * - 阅读排版与外观偏好（preferences，显式不导出/不写入壁纸配置）
 *
 * 导入前严格校验 Schema，任何校验错误都会阻断导入，绝不破坏现有本机数据。
 */

import type { Platform } from '@tpr/platform';
import { BLOCKLIST_LIMIT, type BlockedTag, type BlocklistService } from './blocklist.js';
import type { DBSnapshot } from './db/snapshot.js';
import { userPath } from './db/workspace.js';
import {
  FAVORITE_GROUP_NAME_MAX,
  FAVORITE_GROUPS_MAX,
  type FavoriteGroup,
  type Favorites,
  type FavoritesBackupData,
} from './favorites.js';
import {
  type ArticleReading,
  HISTORY_LIMIT,
  normalizeReadingState,
  type ReadingHistoryEntry,
  type ReadingService,
  type ReadingState,
  type SeriesReading,
} from './reading.js';
import {
  PALETTE_IDS,
  type PaletteId,
  type SettingsService,
  type ThemeMode,
  UI_STYLES,
  type UiStyleId,
} from './settings/index.js';
import {
  normalizeReadingTypography,
  READING_FONT_FAMILIES,
  type ReadingFontFamily,
  type ReadingTypographySettings,
} from './typography.js';
import { getVersion } from './version.js';

export const PERSONAL_BACKUP_KIND = 'tpr-personal-backup' as const;
export const PERSONAL_BACKUP_SCHEMA_VERSION = 1 as const;
export const PERSONAL_BOOKMARKS_LIMIT = 2000;

export type PersonalBackupImportMode = 'merge' | 'overwrite';

export interface PersonalBookmark {
  id: string;
  articleId: string;
  /** 可选阅读进度（0..1） */
  progress?: number;
  /** 可选摘录文本 */
  excerpt?: string;
  /** 书签标题或读者笔记 */
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalBackupBlocklist {
  /** 屏蔽标签 ID 列表 */
  tagIds: string[];
  /** 可选标签名称快照，用于目标标签从书库删除后仍可读展示 */
  tags?: BlockedTag[];
}

export interface PersonalBackupAppearance {
  theme: ThemeMode;
  palette?: PaletteId;
  uiStyle?: UiStyleId;
  reduceMotion: boolean;
}

export type BackupColumnWidth = '34em' | '40em' | '46em';

export interface PersonalBackupReaderLayout {
  columnWidth: BackupColumnWidth;
  textIndent: boolean;
}

export interface PersonalBackupPreferences {
  appearance: PersonalBackupAppearance;
  reading: ReadingTypographySettings;
  readerLayout?: PersonalBackupReaderLayout;
}

export interface PersonalBackupPayload {
  favorites: FavoritesBackupData;
  reading: ReadingState;
  bookmarks: PersonalBookmark[];
  blocklist: PersonalBackupBlocklist;
  preferences: PersonalBackupPreferences;
}

export interface PersonalBackupData extends PersonalBackupPayload {
  kind: typeof PERSONAL_BACKUP_KIND;
  schemaVersion: typeof PERSONAL_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  appVersion?: string;
  databaseId?: string | null;
}

export interface PersonalBackupSummary {
  schemaVersion: number;
  exportedAt: string;
  databaseId: string | null;
  favoriteArticles: number;
  favoriteSeries: number;
  favoriteGroups: number;
  readingArticles: number;
  readingSeries: number;
  readingHistory: number;
  bookmarks: number;
  blockedTags: number;
}

export interface PersonalBackupValidationIssue {
  path: string;
  message: string;
}

export type PersonalBackupValidationResult =
  | { ok: true; data: PersonalBackupData; summary: PersonalBackupSummary }
  | { ok: false; errors: PersonalBackupValidationIssue[] };

export interface PersonalBackupExportResult {
  data: PersonalBackupData;
  json: string;
  summary: PersonalBackupSummary;
  suggestedFileName: string;
}

export type PersonalBackupImportResult =
  | {
      ok: true;
      mode: PersonalBackupImportMode;
      summary: PersonalBackupSummary;
      applied: PersonalBackupPayload;
      readerLayout?: PersonalBackupReaderLayout;
    }
  | {
      ok: false;
      errors: PersonalBackupValidationIssue[];
    };

export interface PersonalBackupService {
  /** 导出当前本机个人阅读资产为结构化数据与格式化 JSON。 */
  exportBackup(opts?: {
    readerLayout?: PersonalBackupReaderLayout;
    databaseName?: string;
    now?: Date;
  }): Promise<PersonalBackupExportResult>;
  /** 仅校验与预览备份文件，不修改任何本机状态。 */
  previewImport(jsonText: string): PersonalBackupValidationResult;
  /** 校验并按指定策略（合并 / 覆盖）恢复备份；校验失败时不破坏任何现有本机数据。 */
  importBackup(
    jsonText: string,
    mode: PersonalBackupImportMode,
    opts?: {
      currentReaderLayout?: PersonalBackupReaderLayout;
      snapshot?: DBSnapshot | null;
    },
  ): Promise<PersonalBackupImportResult>;
  /** 读取当前库的书签/笔记快照（供扩展或测试使用）。 */
  loadBookmarks(): Promise<PersonalBookmark[]>;
  /** 替换当前库的书签/笔记快照并持久化。 */
  saveBookmarks(bookmarks: readonly PersonalBookmark[]): Promise<PersonalBookmark[]>;
}

const VALID_THEMES = new Set<string>(['light', 'dark', 'system']);
const VALID_PALETTES = new Set<string>(PALETTE_IDS);
const VALID_UI_STYLES = new Set<string>(UI_STYLES);
const VALID_FONT_FAMILIES = new Set<string>(READING_FONT_FAMILIES.map((item) => item.value));
const VALID_COLUMN_WIDTHS = new Set<string>(['34em', '40em', '46em']);
const GROUP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
}

function dedupeStrings(items: readonly string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter((item) => item.length > 0))];
}

function parseTimestamp(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function bookmarksFilePath(platform: Platform, databaseId: string): string {
  const file = userPath(platform, databaseId);
  return platform.paths.join(platform.paths.dirname(file), `${databaseId}.bookmarks.json`);
}

/** 根据备份数据生成摘要统计，便于设置页导入前展示预览。 */
export function summarizePersonalBackup(data: PersonalBackupData): PersonalBackupSummary {
  return {
    schemaVersion: data.schemaVersion,
    exportedAt: data.exportedAt,
    databaseId: data.databaseId ?? null,
    favoriteArticles: data.favorites.articles.length,
    favoriteSeries: data.favorites.series.length,
    favoriteGroups: data.favorites.groups.length,
    readingArticles: Object.keys(data.reading.articles).length,
    readingSeries: Object.keys(data.reading.series).length,
    readingHistory: data.reading.history.length,
    bookmarks: data.bookmarks.length,
    blockedTags: data.blocklist.tagIds.length,
  };
}

/** 建议导出文件名：`tpr-personal-backup-YYYYMMDD-HHmmss.json`。 */
export function suggestPersonalBackupFileName(databaseName?: string, now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const cleanDb = (databaseName ?? '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return cleanDb
    ? `tpr-personal-backup-${cleanDb}-${stamp}.json`
    : `tpr-personal-backup-${stamp}.json`;
}

/** 序列化备份对象为带缩进的 UTF-8 JSON 字符串。 */
export function serializePersonalBackup(data: PersonalBackupData): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

function validateStringArray(
  value: unknown,
  path: string,
  errors: PersonalBackupValidationIssue[],
): string[] {
  if (!Array.isArray(value)) {
    errors.push({ path, message: '必须为字符串数组' });
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== 'string' || item.trim().length === 0) {
      errors.push({ path: `${path}[${i}]`, message: '必须为非空字符串' });
    } else {
      out.push(item.trim());
    }
  }
  return dedupeStrings(out);
}

/** 严格校验个人数据备份对象；任何结构或类型错误都会返回结构化错误清单。 */
export function validatePersonalBackup(input: unknown): PersonalBackupValidationResult {
  const errors: PersonalBackupValidationIssue[] = [];
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [{ path: '$', message: '备份内容必须是 JSON 对象' }],
    };
  }

  if (input.kind !== PERSONAL_BACKUP_KIND) {
    errors.push({
      path: 'kind',
      message: `文件标识不匹配，期望 "${PERSONAL_BACKUP_KIND}"`,
    });
  }

  if (typeof input.schemaVersion !== 'number' || !Number.isInteger(input.schemaVersion)) {
    errors.push({ path: 'schemaVersion', message: '缺少合法的整数版本号 schemaVersion' });
  } else if (input.schemaVersion < 1) {
    errors.push({ path: 'schemaVersion', message: `不支持的备份版本号：${input.schemaVersion}` });
  } else if (input.schemaVersion > PERSONAL_BACKUP_SCHEMA_VERSION) {
    errors.push({
      path: 'schemaVersion',
      message: `备份版本（v${input.schemaVersion}）高于当前客户端支持的版本（v${PERSONAL_BACKUP_SCHEMA_VERSION}），请先升级客户端`,
    });
  }

  if (!isIsoDate(input.exportedAt)) {
    errors.push({ path: 'exportedAt', message: '缺少合法的导出时间 exportedAt（ISO 日期格式）' });
  }

  if (
    input.databaseId !== undefined &&
    input.databaseId !== null &&
    typeof input.databaseId !== 'string'
  ) {
    errors.push({ path: 'databaseId', message: 'databaseId 必须为字符串或 null' });
  }

  if (input.appVersion !== undefined && typeof input.appVersion !== 'string') {
    errors.push({ path: 'appVersion', message: 'appVersion 必须为字符串' });
  }

  // 1. favorites
  let favArticles: string[] = [];
  let favSeries: string[] = [];
  const favGroups: FavoriteGroup[] = [];
  if (!isRecord(input.favorites)) {
    errors.push({ path: 'favorites', message: '缺少收藏夹数据对象 favorites' });
  } else {
    favArticles = validateStringArray(input.favorites.articles, 'favorites.articles', errors);
    favSeries = validateStringArray(input.favorites.series, 'favorites.series', errors);
    if (!Array.isArray(input.favorites.groups)) {
      errors.push({ path: 'favorites.groups', message: 'favorites.groups 必须为数组' });
    } else {
      const seenGroupIds = new Set<string>();
      const validArticles = new Set(favArticles);
      const validSeries = new Set(favSeries);
      for (let i = 0; i < input.favorites.groups.length; i += 1) {
        const rawGroup = input.favorites.groups[i];
        const gPath = `favorites.groups[${i}]`;
        if (!isRecord(rawGroup)) {
          errors.push({ path: gPath, message: '分组条目必须为对象' });
          continue;
        }
        const id = typeof rawGroup.id === 'string' ? rawGroup.id.trim() : '';
        const name =
          typeof rawGroup.name === 'string' ? rawGroup.name.replace(/\s+/g, ' ').trim() : '';
        if (!GROUP_ID_RE.test(id)) {
          errors.push({ path: `${gPath}.id`, message: '分组 id 格式不合法' });
        } else if (seenGroupIds.has(id)) {
          errors.push({ path: `${gPath}.id`, message: `分组 id 重复：${id}` });
        }
        if (name.length === 0 || name.length > FAVORITE_GROUP_NAME_MAX) {
          errors.push({
            path: `${gPath}.name`,
            message: `分组名称需为 1–${FAVORITE_GROUP_NAME_MAX} 个字符`,
          });
        }
        const createdAt = isIsoDate(rawGroup.createdAt)
          ? rawGroup.createdAt
          : isIsoDate(input.exportedAt)
            ? input.exportedAt
            : new Date().toISOString();
        const updatedAt = isIsoDate(rawGroup.updatedAt) ? rawGroup.updatedAt : createdAt;
        const gArticles = validateStringArray(
          rawGroup.articles,
          `${gPath}.articles`,
          errors,
        ).filter((item) => validArticles.has(item));
        const gSeries = validateStringArray(rawGroup.series, `${gPath}.series`, errors).filter(
          (item) => validSeries.has(item),
        );
        if (GROUP_ID_RE.test(id) && !seenGroupIds.has(id) && name.length > 0) {
          seenGroupIds.add(id);
          favGroups.push({
            id,
            name: name.slice(0, FAVORITE_GROUP_NAME_MAX),
            createdAt,
            updatedAt,
            articles: gArticles,
            series: gSeries,
          });
        }
      }
    }
  }

  // 2. reading
  const readingArticles: Record<string, ArticleReading> = {};
  const readingSeries: Record<string, SeriesReading> = {};
  const readingHistory: ReadingHistoryEntry[] = [];
  if (!isRecord(input.reading)) {
    errors.push({ path: 'reading', message: '缺少阅读进度与历史对象 reading' });
  } else {
    if (!isRecord(input.reading.articles)) {
      errors.push({ path: 'reading.articles', message: 'reading.articles 必须为对象映射' });
    } else {
      for (const [articleId, raw] of Object.entries(input.reading.articles)) {
        const itemPath = `reading.articles.${articleId}`;
        if (!isRecord(raw)) {
          errors.push({ path: itemPath, message: '文章阅读记录必须为对象' });
          continue;
        }
        if (
          typeof raw.progress !== 'number' ||
          !Number.isFinite(raw.progress) ||
          raw.progress < 0 ||
          raw.progress > 1
        ) {
          errors.push({ path: `${itemPath}.progress`, message: 'progress 必须为 0–1 的数字' });
        }
        if (typeof raw.scrollY !== 'number' || !Number.isFinite(raw.scrollY) || raw.scrollY < 0) {
          errors.push({ path: `${itemPath}.scrollY`, message: 'scrollY 必须为非负数字' });
        }
        if (typeof raw.lastReadAt !== 'string') {
          errors.push({ path: `${itemPath}.lastReadAt`, message: 'lastReadAt 必须为字符串' });
        }
        readingArticles[articleId] = {
          articleId,
          seriesId: typeof raw.seriesId === 'string' && raw.seriesId !== '' ? raw.seriesId : null,
          progress: typeof raw.progress === 'number' ? Math.min(1, Math.max(0, raw.progress)) : 0,
          scrollY: typeof raw.scrollY === 'number' ? Math.max(0, raw.scrollY) : 0,
          lastReadAt: typeof raw.lastReadAt === 'string' ? raw.lastReadAt : '',
        };
      }
    }

    if (!isRecord(input.reading.series)) {
      errors.push({ path: 'reading.series', message: 'reading.series 必须为对象映射' });
    } else {
      for (const [seriesId, raw] of Object.entries(input.reading.series)) {
        const itemPath = `reading.series.${seriesId}`;
        if (!isRecord(raw)) {
          errors.push({ path: itemPath, message: '系列阅读记录必须为对象' });
          continue;
        }
        if (typeof raw.articleId !== 'string' || raw.articleId.trim() === '') {
          errors.push({ path: `${itemPath}.articleId`, message: 'articleId 必须为非空字符串' });
          continue;
        }
        if (typeof raw.lastReadAt !== 'string') {
          errors.push({ path: `${itemPath}.lastReadAt`, message: 'lastReadAt 必须为字符串' });
        }
        readingSeries[seriesId] = {
          seriesId,
          articleId: raw.articleId.trim(),
          index:
            typeof raw.index === 'number' && Number.isFinite(raw.index) && raw.index >= 1
              ? Math.floor(raw.index)
              : null,
          lastReadAt: typeof raw.lastReadAt === 'string' ? raw.lastReadAt : '',
        };
      }
    }

    if (!Array.isArray(input.reading.history)) {
      errors.push({ path: 'reading.history', message: 'reading.history 必须为数组' });
    } else {
      const seenHistory = new Set<string>();
      for (let i = 0; i < input.reading.history.length; i += 1) {
        const raw = input.reading.history[i];
        const hPath = `reading.history[${i}]`;
        if (!isRecord(raw)) {
          errors.push({ path: hPath, message: '阅读历史条目必须为对象' });
          continue;
        }
        if (typeof raw.articleId !== 'string' || raw.articleId.trim() === '') {
          errors.push({ path: `${hPath}.articleId`, message: 'articleId 必须为非空字符串' });
          continue;
        }
        if (
          typeof raw.progress !== 'number' ||
          !Number.isFinite(raw.progress) ||
          raw.progress < 0 ||
          raw.progress > 1
        ) {
          errors.push({ path: `${hPath}.progress`, message: 'progress 必须为 0–1 的数字' });
        }
        if (typeof raw.scrollY !== 'number' || !Number.isFinite(raw.scrollY) || raw.scrollY < 0) {
          errors.push({ path: `${hPath}.scrollY`, message: 'scrollY 必须为非负数字' });
        }
        if (typeof raw.lastReadAt !== 'string') {
          errors.push({ path: `${hPath}.lastReadAt`, message: 'lastReadAt 必须为字符串' });
        }
        const aid = raw.articleId.trim();
        if (!seenHistory.has(aid) && readingHistory.length < HISTORY_LIMIT) {
          seenHistory.add(aid);
          readingHistory.push({
            articleId: aid,
            seriesId: typeof raw.seriesId === 'string' && raw.seriesId !== '' ? raw.seriesId : null,
            progress: typeof raw.progress === 'number' ? Math.min(1, Math.max(0, raw.progress)) : 0,
            scrollY: typeof raw.scrollY === 'number' ? Math.max(0, raw.scrollY) : 0,
            lastReadAt: typeof raw.lastReadAt === 'string' ? raw.lastReadAt : '',
          });
        }
      }
    }
  }

  // 3. bookmarks
  const bookmarks: PersonalBookmark[] = [];
  if (!Array.isArray(input.bookmarks)) {
    errors.push({ path: 'bookmarks', message: 'bookmarks 必须为数组' });
  } else {
    const seenBookmarkIds = new Set<string>();
    for (let i = 0; i < input.bookmarks.length; i += 1) {
      const raw = input.bookmarks[i];
      const bPath = `bookmarks[${i}]`;
      if (!isRecord(raw)) {
        errors.push({ path: bPath, message: '书签/笔记条目必须为对象' });
        continue;
      }
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const articleId = typeof raw.articleId === 'string' ? raw.articleId.trim() : '';
      if (id === '') {
        errors.push({ path: `${bPath}.id`, message: 'id 必须为非空字符串' });
      } else if (seenBookmarkIds.has(id)) {
        errors.push({ path: `${bPath}.id`, message: `书签 id 重复：${id}` });
      }
      if (articleId === '') {
        errors.push({ path: `${bPath}.articleId`, message: 'articleId 必须为非空字符串' });
      }
      if (typeof raw.note !== 'string') {
        errors.push({ path: `${bPath}.note`, message: 'note 必须为字符串' });
      }
      if (
        raw.progress !== undefined &&
        (typeof raw.progress !== 'number' ||
          !Number.isFinite(raw.progress) ||
          raw.progress < 0 ||
          raw.progress > 1)
      ) {
        errors.push({ path: `${bPath}.progress`, message: 'progress 必须为 0–1 的数字' });
      }
      if (raw.excerpt !== undefined && typeof raw.excerpt !== 'string') {
        errors.push({ path: `${bPath}.excerpt`, message: 'excerpt 必须为字符串' });
      }
      if (typeof raw.createdAt !== 'string' || raw.createdAt.trim() === '') {
        errors.push({ path: `${bPath}.createdAt`, message: 'createdAt 必须为非空字符串' });
      }
      if (typeof raw.updatedAt !== 'string' || raw.updatedAt.trim() === '') {
        errors.push({ path: `${bPath}.updatedAt`, message: 'updatedAt 必须为非空字符串' });
      }
      if (
        id !== '' &&
        !seenBookmarkIds.has(id) &&
        articleId !== '' &&
        typeof raw.note === 'string'
      ) {
        seenBookmarkIds.add(id);
        bookmarks.push({
          id,
          articleId,
          ...(typeof raw.progress === 'number' ? { progress: raw.progress } : {}),
          ...(typeof raw.excerpt === 'string' ? { excerpt: raw.excerpt } : {}),
          note: raw.note,
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
          updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        });
      }
    }
  }

  // 4. blocklist
  let blockedTagIds: string[] = [];
  let blockedTags: BlockedTag[] | undefined;
  if (!isRecord(input.blocklist)) {
    errors.push({ path: 'blocklist', message: '缺少屏蔽标签对象 blocklist' });
  } else {
    blockedTagIds = validateStringArray(input.blocklist.tagIds, 'blocklist.tagIds', errors).slice(
      0,
      BLOCKLIST_LIMIT,
    );
    if (input.blocklist.tags !== undefined) {
      if (!Array.isArray(input.blocklist.tags)) {
        errors.push({ path: 'blocklist.tags', message: 'blocklist.tags 必须为数组' });
      } else {
        const parsedTags: BlockedTag[] = [];
        const seenTagIds = new Set<string>();
        for (let i = 0; i < input.blocklist.tags.length; i += 1) {
          const raw = input.blocklist.tags[i];
          const tPath = `blocklist.tags[${i}]`;
          if (!isRecord(raw)) {
            errors.push({ path: tPath, message: '屏蔽标签条目必须为对象' });
            continue;
          }
          const id = typeof raw.id === 'string' ? raw.id.trim() : '';
          const name = typeof raw.name === 'string' ? raw.name.trim() : '';
          if (id === '' || name === '') {
            errors.push({ path: tPath, message: '屏蔽标签必须包含非空 id 与 name' });
            continue;
          }
          if (!seenTagIds.has(id)) {
            seenTagIds.add(id);
            parsedTags.push({ id, name });
          }
        }
        blockedTags = parsedTags.slice(0, BLOCKLIST_LIMIT);
      }
    }
  }

  // 5. preferences
  let appearance: PersonalBackupAppearance = { theme: 'system', reduceMotion: false };
  let readingTypography: ReadingTypographySettings = normalizeReadingTypography({});
  let readerLayout: PersonalBackupReaderLayout | undefined;

  if (!isRecord(input.preferences)) {
    errors.push({ path: 'preferences', message: '缺少阅读排版与外观偏好对象 preferences' });
  } else {
    if (!isRecord(input.preferences.appearance)) {
      errors.push({
        path: 'preferences.appearance',
        message: '缺少外观偏好对象 preferences.appearance',
      });
    } else {
      const app = input.preferences.appearance;
      if (typeof app.theme !== 'string' || !VALID_THEMES.has(app.theme)) {
        errors.push({
          path: 'preferences.appearance.theme',
          message: 'theme 必须为 light / dark / system 之一',
        });
      }
      if (typeof app.reduceMotion !== 'boolean') {
        errors.push({
          path: 'preferences.appearance.reduceMotion',
          message: 'reduceMotion 必须为布尔值',
        });
      }
      if (
        app.palette !== undefined &&
        (typeof app.palette !== 'string' || !VALID_PALETTES.has(app.palette))
      ) {
        errors.push({ path: 'preferences.appearance.palette', message: 'palette 取值不合法' });
      }
      if (
        app.uiStyle !== undefined &&
        (typeof app.uiStyle !== 'string' || !VALID_UI_STYLES.has(app.uiStyle))
      ) {
        errors.push({ path: 'preferences.appearance.uiStyle', message: 'uiStyle 取值不合法' });
      }
      appearance = {
        theme:
          typeof app.theme === 'string' && VALID_THEMES.has(app.theme)
            ? (app.theme as ThemeMode)
            : 'system',
        ...(typeof app.palette === 'string' && VALID_PALETTES.has(app.palette)
          ? { palette: app.palette as PaletteId }
          : {}),
        ...(typeof app.uiStyle === 'string' && VALID_UI_STYLES.has(app.uiStyle)
          ? { uiStyle: app.uiStyle as UiStyleId }
          : {}),
        reduceMotion: app.reduceMotion === true,
      };
    }

    if (!isRecord(input.preferences.reading)) {
      errors.push({
        path: 'preferences.reading',
        message: '缺少阅读排版对象 preferences.reading',
      });
    } else {
      const read = input.preferences.reading;
      if (typeof read.fontFamily !== 'string' || !VALID_FONT_FAMILIES.has(read.fontFamily)) {
        errors.push({
          path: 'preferences.reading.fontFamily',
          message: 'fontFamily 必须为 system / serif / sans / kai 之一',
        });
      }
      if (
        read.customFontId !== null &&
        read.customFontId !== undefined &&
        typeof read.customFontId !== 'string'
      ) {
        errors.push({
          path: 'preferences.reading.customFontId',
          message: 'customFontId 必须为字符串或 null',
        });
      }
      if (
        typeof read.fontSize !== 'number' ||
        !Number.isFinite(read.fontSize) ||
        read.fontSize < 14 ||
        read.fontSize > 24
      ) {
        errors.push({
          path: 'preferences.reading.fontSize',
          message: 'fontSize 必须为 14–24 之间的数字',
        });
      }
      if (
        typeof read.lineHeight !== 'number' ||
        !Number.isFinite(read.lineHeight) ||
        read.lineHeight < 1.4 ||
        read.lineHeight > 2.2
      ) {
        errors.push({
          path: 'preferences.reading.lineHeight',
          message: 'lineHeight 必须为 1.4–2.2 之间的数字',
        });
      }
      if (
        typeof read.paragraphSpacing !== 'number' ||
        !Number.isFinite(read.paragraphSpacing) ||
        read.paragraphSpacing < 0 ||
        read.paragraphSpacing > 2
      ) {
        errors.push({
          path: 'preferences.reading.paragraphSpacing',
          message: 'paragraphSpacing 必须为 0–2 之间的数字',
        });
      }
      readingTypography = normalizeReadingTypography({
        fontFamily: read.fontFamily as ReadingFontFamily,
        customFontId: read.customFontId ?? null,
        fontSize: read.fontSize,
        lineHeight: read.lineHeight,
        paragraphSpacing: read.paragraphSpacing,
      });
    }

    if (input.preferences.readerLayout !== undefined) {
      if (!isRecord(input.preferences.readerLayout)) {
        errors.push({
          path: 'preferences.readerLayout',
          message: 'readerLayout 必须为对象',
        });
      } else {
        const layout = input.preferences.readerLayout;
        if (
          typeof layout.columnWidth !== 'string' ||
          !VALID_COLUMN_WIDTHS.has(layout.columnWidth)
        ) {
          errors.push({
            path: 'preferences.readerLayout.columnWidth',
            message: 'columnWidth 必须为 34em / 40em / 46em 之一',
          });
        }
        if (typeof layout.textIndent !== 'boolean') {
          errors.push({
            path: 'preferences.readerLayout.textIndent',
            message: 'textIndent 必须为布尔值',
          });
        }
        if (
          typeof layout.columnWidth === 'string' &&
          VALID_COLUMN_WIDTHS.has(layout.columnWidth) &&
          typeof layout.textIndent === 'boolean'
        ) {
          readerLayout = {
            columnWidth: layout.columnWidth as BackupColumnWidth,
            textIndent: layout.textIndent,
          };
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const data: PersonalBackupData = {
    kind: PERSONAL_BACKUP_KIND,
    schemaVersion: PERSONAL_BACKUP_SCHEMA_VERSION,
    exportedAt: input.exportedAt as string,
    ...(typeof input.appVersion === 'string' ? { appVersion: input.appVersion } : {}),
    ...(input.databaseId !== undefined ? { databaseId: input.databaseId as string | null } : {}),
    favorites: {
      articles: favArticles,
      series: favSeries,
      groups: favGroups.slice(0, FAVORITE_GROUPS_MAX),
    },
    reading: normalizeReadingState({
      version: 2,
      articles: readingArticles,
      series: readingSeries,
      history: readingHistory,
    }),
    bookmarks: bookmarks.slice(0, PERSONAL_BOOKMARKS_LIMIT),
    blocklist: {
      tagIds: blockedTagIds,
      ...(blockedTags !== undefined ? { tags: blockedTags } : {}),
    },
    preferences: {
      appearance,
      reading: readingTypography,
      ...(readerLayout !== undefined ? { readerLayout } : {}),
    },
  };

  return {
    ok: true,
    data,
    summary: summarizePersonalBackup(data),
  };
}

/** 解析 JSON 文本并执行严格 Schema 校验。 */
export function parsePersonalBackupJson(jsonText: string): PersonalBackupValidationResult {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    return {
      ok: false,
      errors: [{ path: '$', message: '备份文件内容为空' }],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (cause) {
    return {
      ok: false,
      errors: [
        {
          path: '$',
          message: `备份文件不是合法的 JSON 格式：${cause instanceof Error ? cause.message : String(cause)}`,
        },
      ],
    };
  }
  return validatePersonalBackup(parsed);
}

/**
 * 合并导入策略（纯函数）：
 * - 收藏夹：文章/系列取并集；自定义分组按 id 或同名（忽略大小写）归并并取条目并集
 * - 阅读进度：同篇取较新 `lastReadAt`（时间戳相同时保留更高进度）；历史按时间倒序去重并截断
 * - 书签/笔记：按 id 归并，较新 `updatedAt` 胜出
 * - 屏蔽标签：按 id 取并集（保留名称快照）
 * - 外观与排版偏好：采用备份中的显式偏好（忽略旧版壁纸字段）
 */
export function mergePersonalBackup(
  current: PersonalBackupPayload,
  incoming: PersonalBackupPayload,
): PersonalBackupPayload {
  // 1. Favorites + Groups
  const mergedFavArticles = dedupeStrings([
    ...current.favorites.articles,
    ...incoming.favorites.articles,
  ]);
  const mergedFavSeries = dedupeStrings([
    ...current.favorites.series,
    ...incoming.favorites.series,
  ]);
  const validFavArticles = new Set(mergedFavArticles);
  const validFavSeries = new Set(mergedFavSeries);

  const mergedGroups: FavoriteGroup[] = current.favorites.groups.map((group) => ({
    ...group,
    articles: [...group.articles],
    series: [...group.series],
  }));

  for (const incGroup of incoming.favorites.groups) {
    const byId = mergedGroups.find((g) => g.id === incGroup.id);
    const byName =
      byId ?? mergedGroups.find((g) => g.name.toLowerCase() === incGroup.name.toLowerCase());
    if (byName) {
      const incNewer = parseTimestamp(incGroup.updatedAt) > parseTimestamp(byName.updatedAt);
      byName.articles = dedupeStrings([...byName.articles, ...incGroup.articles]).filter((id) =>
        validFavArticles.has(id),
      );
      byName.series = dedupeStrings([...byName.series, ...incGroup.series]).filter((id) =>
        validFavSeries.has(id),
      );
      if (incNewer) {
        byName.updatedAt = incGroup.updatedAt;
      }
    } else if (mergedGroups.length < FAVORITE_GROUPS_MAX) {
      mergedGroups.push({
        ...incGroup,
        articles: incGroup.articles.filter((id) => validFavArticles.has(id)),
        series: incGroup.series.filter((id) => validFavSeries.has(id)),
      });
    }
  }

  // 2. Reading
  const mergedReadingArticles: Record<string, ArticleReading> = { ...current.reading.articles };
  for (const [id, incRec] of Object.entries(incoming.reading.articles)) {
    const curRec = mergedReadingArticles[id];
    if (!curRec) {
      mergedReadingArticles[id] = { ...incRec };
      continue;
    }
    const curTs = parseTimestamp(curRec.lastReadAt);
    const incTs = parseTimestamp(incRec.lastReadAt);
    if (incTs > curTs || (incTs === curTs && incRec.progress > curRec.progress)) {
      mergedReadingArticles[id] = { ...incRec };
    }
  }

  const mergedReadingSeries: Record<string, SeriesReading> = { ...current.reading.series };
  for (const [id, incRec] of Object.entries(incoming.reading.series)) {
    const curRec = mergedReadingSeries[id];
    if (!curRec || parseTimestamp(incRec.lastReadAt) > parseTimestamp(curRec.lastReadAt)) {
      mergedReadingSeries[id] = { ...incRec };
    }
  }

  const historyMap = new Map<string, ReadingHistoryEntry>();
  for (const entry of [...current.reading.history, ...incoming.reading.history]) {
    const existing = historyMap.get(entry.articleId);
    if (!existing) {
      historyMap.set(entry.articleId, { ...entry });
      continue;
    }
    const exTs = parseTimestamp(existing.lastReadAt);
    const inTs = parseTimestamp(entry.lastReadAt);
    if (inTs > exTs || (inTs === exTs && entry.progress > existing.progress)) {
      historyMap.set(entry.articleId, { ...entry });
    }
  }
  const mergedHistory = [...historyMap.values()]
    .sort((a, b) => parseTimestamp(b.lastReadAt) - parseTimestamp(a.lastReadAt))
    .slice(0, HISTORY_LIMIT);

  // 3. Bookmarks
  const bookmarkMap = new Map<string, PersonalBookmark>();
  for (const bm of [...current.bookmarks, ...incoming.bookmarks]) {
    const existing = bookmarkMap.get(bm.id);
    if (!existing || parseTimestamp(bm.updatedAt) >= parseTimestamp(existing.updatedAt)) {
      bookmarkMap.set(bm.id, { ...bm });
    }
  }
  const mergedBookmarks = [...bookmarkMap.values()]
    .sort((a, b) => parseTimestamp(b.updatedAt) - parseTimestamp(a.updatedAt))
    .slice(0, PERSONAL_BOOKMARKS_LIMIT);

  // 4. Blocklist
  const mergedTagIds = dedupeStrings([
    ...current.blocklist.tagIds,
    ...incoming.blocklist.tagIds,
  ]).slice(0, BLOCKLIST_LIMIT);
  const tagNameMap = new Map<string, string>();
  for (const tag of current.blocklist.tags ?? []) {
    tagNameMap.set(tag.id, tag.name);
  }
  for (const tag of incoming.blocklist.tags ?? []) {
    if (!tagNameMap.has(tag.id) || tag.name.trim().length > 0) {
      tagNameMap.set(tag.id, tag.name);
    }
  }
  const mergedBlockTags: BlockedTag[] = mergedTagIds.map((id) => ({
    id,
    name: tagNameMap.get(id) ?? id,
  }));

  // 5. Preferences
  const mergedPreferences: PersonalBackupPreferences = {
    appearance: {
      ...current.preferences.appearance,
      ...incoming.preferences.appearance,
    },
    reading: normalizeReadingTypography({
      ...current.preferences.reading,
      ...incoming.preferences.reading,
    }),
    ...((incoming.preferences.readerLayout ?? current.preferences.readerLayout)
      ? {
          readerLayout: (incoming.preferences.readerLayout ??
            current.preferences.readerLayout) as PersonalBackupReaderLayout,
        }
      : {}),
  };

  return {
    favorites: {
      articles: mergedFavArticles,
      series: mergedFavSeries,
      groups: mergedGroups,
    },
    reading: {
      version: 2,
      articles: mergedReadingArticles,
      series: mergedReadingSeries,
      history: mergedHistory,
    },
    bookmarks: mergedBookmarks,
    blocklist: {
      tagIds: mergedTagIds,
      tags: mergedBlockTags,
    },
    preferences: mergedPreferences,
  };
}

function resolveBlocklistTags(
  blocklist: PersonalBackupBlocklist,
  snapshot: DBSnapshot | null | undefined,
): BlockedTag[] {
  const byId = new Map<string, string>();
  for (const tag of blocklist.tags ?? []) {
    byId.set(tag.id, tag.name);
  }
  return blocklist.tagIds.slice(0, BLOCKLIST_LIMIT).map((id) => ({
    id,
    name: snapshot?.maps.tags.get(id)?.name ?? byId.get(id) ?? id,
  }));
}

export function createPersonalBackupService(deps: {
  platform: Platform;
  databaseId: () => string | null;
  favorites: Favorites;
  reading: ReadingService;
  blocklist: BlocklistService;
  settings: SettingsService;
}): PersonalBackupService {
  const { platform, databaseId, favorites, reading, blocklist, settings } = deps;

  async function loadBookmarks(): Promise<PersonalBookmark[]> {
    const id = databaseId();
    if (!id) return [];
    const file = bookmarksFilePath(platform, id);
    if (!(await platform.fs.exists(file))) return [];
    try {
      const parsed = JSON.parse(await platform.fs.readText(file)) as unknown;
      const rawList = isRecord(parsed) && Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [];
      const out: PersonalBookmark[] = [];
      const seen = new Set<string>();
      for (const item of rawList) {
        if (!isRecord(item)) continue;
        const bmId = typeof item.id === 'string' ? item.id.trim() : '';
        const articleId = typeof item.articleId === 'string' ? item.articleId.trim() : '';
        if (bmId === '' || articleId === '' || seen.has(bmId) || typeof item.note !== 'string') {
          continue;
        }
        seen.add(bmId);
        out.push({
          id: bmId,
          articleId,
          ...(typeof item.progress === 'number' &&
          Number.isFinite(item.progress) &&
          item.progress >= 0 &&
          item.progress <= 1
            ? { progress: item.progress }
            : {}),
          ...(typeof item.excerpt === 'string' ? { excerpt: item.excerpt } : {}),
          note: item.note,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
        });
        if (out.length >= PERSONAL_BOOKMARKS_LIMIT) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  async function saveBookmarks(
    bookmarks: readonly PersonalBookmark[],
  ): Promise<PersonalBookmark[]> {
    const id = databaseId();
    const list = bookmarks.slice(0, PERSONAL_BOOKMARKS_LIMIT).map((item) => ({ ...item }));
    if (!id) return list;
    const file = bookmarksFilePath(platform, id);
    await platform.fs.mkdir(platform.paths.dirname(file));
    const tmp = `${file}.tmp`;
    await platform.fs.writeText(
      tmp,
      `${JSON.stringify({ version: 1, bookmarks: list }, null, 2)}\n`,
    );
    await platform.fs.rename(tmp, file);
    return list;
  }

  async function collectCurrentPayload(
    readerLayout?: PersonalBackupReaderLayout,
  ): Promise<PersonalBackupPayload> {
    await Promise.all([favorites.load(), reading.load(), blocklist.load(), settings.load()]);
    await reading.flush();

    const currentSettings = settings.get();
    const currentBlocked = blocklist.tags();
    const currentBookmarks = await loadBookmarks();

    return {
      favorites: favorites.exportData(),
      reading: normalizeReadingState(reading.state()),
      bookmarks: currentBookmarks,
      blocklist: {
        tagIds: currentBlocked.map((tag) => tag.id),
        tags: currentBlocked.map((tag) => ({ ...tag })),
      },
      preferences: {
        appearance: {
          theme: currentSettings.theme,
          palette: currentSettings.palette,
          uiStyle: currentSettings.uiStyle,
          reduceMotion: currentSettings.reduceMotion,
        },
        reading: { ...currentSettings.reading },
        ...(readerLayout !== undefined ? { readerLayout: { ...readerLayout } } : {}),
      },
    };
  }

  return {
    loadBookmarks,
    saveBookmarks,

    async exportBackup(opts) {
      const now = opts?.now ?? new Date();
      const payload = await collectCurrentPayload(opts?.readerLayout);
      const data: PersonalBackupData = {
        kind: PERSONAL_BACKUP_KIND,
        schemaVersion: PERSONAL_BACKUP_SCHEMA_VERSION,
        exportedAt: now.toISOString(),
        appVersion: getVersion(),
        databaseId: databaseId(),
        ...payload,
      };
      const summary = summarizePersonalBackup(data);
      return {
        data,
        json: serializePersonalBackup(data),
        summary,
        suggestedFileName: suggestPersonalBackupFileName(opts?.databaseName, now),
      };
    },

    previewImport(jsonText) {
      return parsePersonalBackupJson(jsonText);
    },

    async importBackup(jsonText, mode, opts) {
      const validated = parsePersonalBackupJson(jsonText);
      if (!validated.ok) {
        return { ok: false, errors: validated.errors };
      }

      const incoming = validated.data;
      const current = await collectCurrentPayload(opts?.currentReaderLayout);
      const nextPayload: PersonalBackupPayload =
        mode === 'merge'
          ? mergePersonalBackup(current, incoming)
          : {
              favorites: incoming.favorites,
              reading: incoming.reading,
              bookmarks: incoming.bookmarks,
              blocklist: incoming.blocklist,
              preferences: incoming.preferences,
            };

      // 依次落盘各模块用户态数据（favorites / reading / bookmarks / blocklist / settings）
      await favorites.replaceAll(nextPayload.favorites);
      await reading.replaceAll(nextPayload.reading);
      await saveBookmarks(nextPayload.bookmarks);
      await blocklist.replaceAll(resolveBlocklistTags(nextPayload.blocklist, opts?.snapshot));

      const localFonts = settings.get().fonts;
      const nextReading = normalizeReadingTypography(nextPayload.preferences.reading);
      if (
        nextReading.customFontId !== null &&
        !localFonts.some((font) => font.id === nextReading.customFontId)
      ) {
        nextReading.customFontId = null;
      }

      await settings.save({
        theme: nextPayload.preferences.appearance.theme,
        ...(nextPayload.preferences.appearance.palette !== undefined
          ? { palette: nextPayload.preferences.appearance.palette }
          : {}),
        ...(nextPayload.preferences.appearance.uiStyle !== undefined
          ? { uiStyle: nextPayload.preferences.appearance.uiStyle }
          : {}),
        reduceMotion: nextPayload.preferences.appearance.reduceMotion,
        reading: nextReading,
      });

      const appliedSummary = summarizePersonalBackup({
        kind: PERSONAL_BACKUP_KIND,
        schemaVersion: PERSONAL_BACKUP_SCHEMA_VERSION,
        exportedAt: incoming.exportedAt,
        databaseId: databaseId(),
        ...nextPayload,
      });

      return {
        ok: true,
        mode,
        summary: appliedSummary,
        applied: nextPayload,
        ...(nextPayload.preferences.readerLayout !== undefined
          ? { readerLayout: nextPayload.preferences.readerLayout }
          : {}),
      };
    },
  };
}
