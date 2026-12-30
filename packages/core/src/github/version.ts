/**
 * 数据库与程序版本比较（UTC 时间戳 / 本机时间戳 / 旧数字版本 / SHA-256 指纹）。
 *
 * 支持以下数据库版本格式（按新旧排序）：
 * 1. 新双轨 UTC 格式：`YYYY-MM-DDTHHmmssZ`（或 `db-YYYYMMDD-HHmmss` / 标准 ISO-8601 UTC）
 * 2. 旧时间戳格式：`<数据库名>-YYYY-MM-DD-HHmmss`（无时区）
 * 3. 旧数字格式：`1.0.0` / `v1.0.0`
 */

export interface TimestampedVersion {
  /** 时间戳前的数据库名（已清洗，非空） */
  readonly prefix: string;
  /** YYYYMMDDHHmmss 拼成的 14 位数字，可直接比较大小 */
  readonly stamp: number;
  /** YYYY-MM-DD-HHmmss */
  readonly timestamp: string;
}

export interface DatabaseVersionCandidate {
  readonly version: string;
  readonly publishedAt?: string | null;
  readonly localUpdatedAt?: string | null;
  readonly remoteSha256?: string | null;
  readonly localSha256?: string | null;
}

const TIMESTAMP_RE = /^(.*)-(\d{4})-(\d{2})-(\d{2})-(\d{6})$/;
const UTC_COMPACT_RE = /^(?:db-)?(\d{4})-?(\d{2})-?(\d{2})[T-](\d{2}):?(\d{2}):?(\d{2})Z?$/i;
const NUMERIC_RE = /^[vV]?(\d+(?:\.\d+)*)$/;

/** 解析旧本机时间戳格式；不是时间戳版本时返回 null。 */
export function parseTimestampedVersion(version: string): TimestampedVersion | null {
  const match = TIMESTAMP_RE.exec(version.trim());
  if (match === null) return null;
  const prefix = match[1] ?? '';
  const year = match[2] ?? '';
  const month = match[3] ?? '';
  const day = match[4] ?? '';
  const hms = match[5] ?? '';
  if (prefix.trim().length === 0) return null;
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  const hour = Number(hms.slice(0, 2));
  const minute = Number(hms.slice(2, 4));
  const second = Number(hms.slice(4, 6));
  if (
    monthNumber < 1 ||
    monthNumber > 12 ||
    dayNumber < 1 ||
    dayNumber > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  return {
    prefix,
    stamp: Number(year + month + day + hms),
    timestamp: `${year}-${month}-${day}-${hms}`,
  };
}

/** 解析新双轨 UTC 版本号（如 `2026-12-30T123600Z` 或 `db-20261230-123600`），返回 UTC 毫秒数。 */
export function parseUtcDatabaseVersion(version: string): number | null {
  const trimmed = version.trim();
  const match = UTC_COMPACT_RE.exec(trimmed);
  if (match === null) return null;
  const [, year, month, day, hour, minute, second] = match;
  if (!year || !month || !day || !hour || !minute || !second) return null;
  const ms = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function parseNumericVersion(version: string): readonly number[] | null {
  const match = NUMERIC_RE.exec(version.trim());
  if (match === null) return null;
  const body = match[1];
  if (body === undefined) return null;
  const parts = body.split('.').map((part) => Number(part));
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

function compareNumeric(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function compareTimestamped(a: TimestampedVersion, b: TimestampedVersion): number {
  if (a.stamp !== b.stamp) return a.stamp < b.stamp ? -1 : 1;
  if (a.prefix === b.prefix) return 0;
  return a.prefix < b.prefix ? -1 : 1;
}

/** 返回负数表示 current 更旧，正数表示 current 更新，null 表示无法判断。 */
function compareVersions(current: string, latest: string): number | null {
  const currentUtc = parseUtcDatabaseVersion(current);
  const latestUtc = parseUtcDatabaseVersion(latest);
  if (currentUtc !== null && latestUtc !== null) {
    if (currentUtc === latestUtc) return 0;
    return currentUtc < latestUtc ? -1 : 1;
  }
  const currentTimestamp = parseTimestampedVersion(current);
  const latestTimestamp = parseTimestampedVersion(latest);
  if (currentTimestamp !== null && latestTimestamp !== null) {
    return compareTimestamped(currentTimestamp, latestTimestamp);
  }
  const currentNumeric = parseNumericVersion(current);
  const latestNumeric = parseNumericVersion(latest);
  if (currentNumeric !== null && latestNumeric !== null) {
    return compareNumeric(currentNumeric, latestNumeric);
  }
  // 新 UTC 格式 > 旧本机时间戳格式 > 纯数字版本
  if (currentUtc !== null && (latestTimestamp !== null || latestNumeric !== null)) return 1;
  if ((currentTimestamp !== null || currentNumeric !== null) && latestUtc !== null) return -1;
  if (currentTimestamp !== null && latestNumeric !== null) return 1;
  if (currentNumeric !== null && latestTimestamp !== null) return -1;
  return null;
}

function dateValue(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function normalizeSha(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

/**
 * 应用版本是否为纯语义化数字（如 0.1.10）且 latest 比 current 新。
 *
 * 只用于「程序本体更新」；数据库版本仍走 `isNewerDatabaseVersion`，
 * 后者还兼容时间戳版本、SHA-256 指纹与发布时间兜底。
 */
export function isNewerAppVersion(current: string | null, latest: string): boolean {
  if (current === null) return latest.trim().length > 0;
  const currentText = current.trim();
  const latestText = latest.trim();
  if (latestText.length === 0) return false;
  if (currentText === latestText) return false;
  const currentNumeric = parseNumericVersion(currentText);
  const latestNumeric = parseNumericVersion(latestText);
  if (currentNumeric === null || latestNumeric === null) return false;
  return compareNumeric(currentNumeric, latestNumeric) < 0;
}

/** 当前程序版本是否低于数据库要求的最低程序版本 `minAppVersion`。 */
export function isAppVersionBelow(
  currentAppVersion: string | null | undefined,
  minAppVersion: string | null | undefined,
): boolean {
  if (!currentAppVersion || !minAppVersion) return false;
  return isNewerAppVersion(currentAppVersion, minAppVersion);
}

/**
 * latest 是否比 current 新。
 *
 * current 为 null（还没导入库）时视为需要更新；
 * 若双方都有 SHA-256 且一致，直接视为已是最新；
 * 版本相同但 SHA-256 不同（如原地替换同 tag 资产）也视为有更新；
 * 其余按 UTC/时间戳/数字版本与发布时间顺序比较。
 */
export function isNewerDatabaseVersion(
  current: string | null,
  candidate: string | DatabaseVersionCandidate,
): boolean {
  if (current === null) return true;
  const value = typeof candidate === 'string' ? { version: candidate } : candidate;
  const localSha = normalizeSha(value.localSha256);
  const remoteSha = normalizeSha(value.remoteSha256);
  if (localSha !== null && remoteSha !== null) {
    if (localSha === remoteSha) return false;
  }

  const currentText = current.trim();
  const latestText = value.version.trim();
  if (currentText === latestText) {
    return localSha !== null && remoteSha !== null && localSha !== remoteSha;
  }
  if (currentText.length === 0 || latestText.length === 0) return latestText.length > 0;
  const order = compareVersions(currentText, latestText);
  if (order !== null) return order < 0;
  const localUpdatedAt = dateValue(value.localUpdatedAt);
  const publishedAt = dateValue(value.publishedAt);
  if (localUpdatedAt !== null && publishedAt !== null) return publishedAt > localUpdatedAt;
  return true;
}
