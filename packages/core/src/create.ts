import type { Platform } from '@tpr/platform';
import { type AnnotationsService, createAnnotations } from './annotations.js';
import { createPersonalBackupService, type PersonalBackupService } from './backup.js';
import { type BlocklistService, createBlocklist } from './blocklist.js';
import { createLibrary, type Library } from './db/library.js';
import { createEditor, type Editor } from './editor/index.js';
import { createFavorites, type Favorites } from './favorites.js';
import { createGitHubService, type GitHubService } from './github/client.js';
import { createLogger, type Logger } from './logger.js';
import { createMergeService, type MergeService } from './merge/service.js';
import { createReading, type ReadingService } from './reading.js';
import { createSearchService, type SearchService } from './search/service.js';
import { createSettings, type SettingsService } from './settings/index.js';
import { getName, getVersion } from './version.js';

/**
 * core 的唯一入口（design §5.1 D8）：所有服务都由 `createServices(platform)` 产出，
 * 不导出全局单例，测试里可以同时造多套。
 */
export interface AppService {
  getName(): string;
  getVersion(): string;
}

export interface Services {
  readonly platform: Platform;
  readonly app: AppService;
  readonly library: Library;
  readonly favorites: Favorites;
  readonly reading: ReadingService;
  readonly annotations: AnnotationsService;
  readonly blocklist: BlocklistService;
  readonly backup: PersonalBackupService;
  readonly search: SearchService;
  readonly editor: Editor;
  readonly merge: MergeService;
  readonly settings: SettingsService;
  readonly github: GitHubService;
  readonly logger: Logger;
}

export function createServices(platform: Platform): Services {
  const library = createLibrary(platform);
  const settings = createSettings(platform);
  const logger = createLogger(platform);
  const databaseId = (): string | null => library.current()?.databaseId ?? null;
  const favorites = createFavorites(platform, databaseId);
  const reading = createReading(platform, databaseId);
  const blocklist = createBlocklist(platform, databaseId);
  const backup = createPersonalBackupService({
    platform,
    databaseId,
    favorites,
    reading,
    blocklist,
    settings,
  });
  return {
    platform,
    app: { getName, getVersion },
    library,
    favorites,
    reading,
    annotations: createAnnotations(platform, databaseId),
    blocklist,
    backup,
    search: createSearchService(library),
    editor: createEditor(platform, library),
    merge: createMergeService(platform, library),
    settings,
    github: createGitHubService(platform),
    logger,
  };
}
