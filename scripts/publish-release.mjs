#!/usr/bin/env node
/**
 * 程序轨道发布脚本（双轨解耦：vX.Y.Z Release + updates/app.json）。
 *
 * 规则：
 * - 程序 Release 严格使用 `v<version>` 标签，仅上传当前版本的 `portable.exe` 与 `x64-setup.exe`。
 * - 通过 GitHub Contents API 原子更新 `updates` 孤立分支的 `app.json`（不触碰本地 Git 分支，不改 `db.json`）。
 * - 首版过渡桥梁可传 `--bridge-db <path.tpr>` 顺带附带一份当前数据库供老客户端升级过渡；之后彻底双轨解耦。
 *
 * 用法：
 *   node scripts/publish-release.mjs                          # 发布当前版本 vX.Y.Z 并更新 updates/app.json
 *   node scripts/publish-release.mjs --notes 发布说明.md       # 指定更新说明（Markdown）
 *   node scripts/publish-release.mjs --bridge-db db.tpr       # 首版过渡桥梁：附带一份 .tpr
 *   node scripts/publish-release.mjs --force                  # 允许覆写已存在的同版本 Release
 *   node scripts/publish-release.mjs --dry-run                # 只打印计划，不发写请求
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readUpdatesJson,
  sha256Hex,
  storedCredential,
  UPDATES_BRANCH,
  writeUpdatesJson,
} from './updates-branch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const RELEASE_DIR = join(DIST, 'release');
const PORTABLE_DIR = join(DIST, 'portable');
const TAURI_CONF = join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json');
const CARGO_TOML = join(ROOT, 'apps/desktop/src-tauri/Cargo.toml');
const API = 'https://api.github.com';
const REPO = process.env.TPR_REPO ?? 'X1a0se/Touhou-Peach-Reader';
const APP = 'TouhouPeachReader';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes('--' + name);
const value = (name) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const envToken = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
const dryRun = flag('dry-run');
const force = flag('force');
const customTag = value('tag');
const notesPath = value('notes');
const bridgeDbPath = value('bridge-db');

const fail = (message) => {
  console.error('\n✖ ' + message);
  process.exit(1);
};

function assertAllVersionsMatch() {
  const readJson = (p) => JSON.parse(readFileSync(p, 'utf8')).version;
  const cargo = /^\s*version\s*=\s*"([^"]+)"/m.exec(readFileSync(CARGO_TOML, 'utf8'))?.[1] ?? '?';
  const versions = {
    root: readJson(join(ROOT, 'package.json')),
    core: readJson(join(ROOT, 'packages/core/package.json')),
    desktop: readJson(join(ROOT, 'apps/desktop/package.json')),
    tauri: readJson(TAURI_CONF),
    cargo,
  };
  const mismatched = Object.entries(versions).filter(([, v]) => v !== versions.root);
  if (mismatched.length > 0) {
    const detail = Object.entries(versions)
      .map(([k, v]) => `${k}=${v}`)
      .join('、');
    fail(`版本号不一致（${detail}），请先运行 node scripts/release.mjs --set <x.y.z> 统一后再发布。`);
  }
  return versions.root;
}

const version = assertAllVersionsMatch();
const tag = customTag ?? `v${version}`;
if (/^db-/i.test(tag)) {
  fail(`程序发布禁止使用 db- 前缀标签（收到 ${tag}）；数据库请使用 node scripts/publish-db.mjs。`);
}
if (!/^v\d+\.\d+\.\d+/.test(tag)) {
  fail(`程序发布标签必须为语义化版本 vX.Y.Z（收到 ${tag}）。`);
}

const credential = envToken
  ? { username: 'x-access-token', password: envToken, source: 'GH_TOKEN' }
  : storedCredential();
const auth = credential
  ? 'Basic ' + Buffer.from(credential.username + ':' + credential.password).toString('base64')
  : null;

const HEADERS = {
  ...(auth ? { authorization: auth } : {}),
  accept: 'application/vnd.github+json',
  'user-agent': 'touhou-peach-reader',
};

async function api(method, path, body) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(API + path, {
        method,
        headers: body ? { ...HEADERS, 'content-type': 'application/json' } : HEADERS,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, json: text ? JSON.parse(text) : null };
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3000));
    }
  }
  fail(method + ' ' + path + ' 失败：' + lastError.message);
}

async function upload(releaseId, file) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(
        `https://uploads.github.com/repos/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          headers: {
            ...HEADERS,
            'content-type': 'application/octet-stream',
            'content-length': String(file.data.byteLength),
          },
          body: file.data,
          signal: AbortSignal.timeout(300000),
        },
      );
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
      const json = JSON.parse(text);
      console.log(`  ↑ ${file.name}  ${json.size} 字节  sha256:${file.sha256.slice(0, 12)}`);
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 4000));
    }
  }
  fail('上传 ' + file.name + ' 失败：' + lastError.message);
}

function collectAppAssets() {
  mkdirSync(RELEASE_DIR, { recursive: true });
  const installer = existsSync(PORTABLE_DIR)
    ? readdirSync(PORTABLE_DIR).find((name) => name.endsWith('_x64-setup.exe'))
    : undefined;
  const wanted = [
    {
      kind: 'portable',
      name: `${APP}-${version}-portable.exe`,
      from: join(PORTABLE_DIR, '东方桃图吧大书库.exe'),
    },
  ];
  if (installer) {
    wanted.push({
      kind: 'setup',
      name: `${APP}-${version}-x64-setup.exe`,
      from: join(PORTABLE_DIR, installer),
    });
  } else {
    const existingSetup = join(RELEASE_DIR, `${APP}-${version}-x64-setup.exe`);
    if (existsSync(existingSetup)) {
      wanted.push({
        kind: 'setup',
        name: `${APP}-${version}-x64-setup.exe`,
        from: existingSetup,
      });
    }
  }

  const out = [];
  for (const item of wanted) {
    const target = join(RELEASE_DIR, item.name);
    if (!existsSync(target)) {
      if (!existsSync(item.from)) {
        fail(`找不到构建产物：${item.from}（先运行 corepack pnpm release）`);
      }
      copyFileSync(item.from, target);
      console.log(`  + ${item.name}（复制自 dist/portable）`);
    }
    const data = readFileSync(target);
    out.push({
      kind: item.kind,
      name: item.name,
      path: target,
      data,
      size: statSync(target).size,
      sha256: sha256Hex(data),
    });
  }
  return out;
}

const main = async () => {
  if (!auth && !dryRun) {
    fail('缺少凭据：设置 GH_TOKEN，或先让 git 能访问 GitHub（凭据管理器里有账号即可）');
  }
  console.log(
    `[程序轨道] 仓库 ${REPO} · 版本 ${version} · 标签 ${tag} · 凭据 ${credential?.source ?? '无（只读 dry-run）'}`,
  );

  const appAssets = collectAppAssets();
  if (appAssets.length === 0) fail('没有找到可发布的程序安装包或免安装 exe');

  let bridgeDb = null;
  if (bridgeDbPath) {
    const abs = resolve(process.cwd(), bridgeDbPath);
    if (!existsSync(abs) || !abs.toLowerCase().endsWith('.tpr')) {
      fail(`--bridge-db 必须指向存在的 .tpr 文件：${abs}`);
    }
    const data = readFileSync(abs);
    bridgeDb = { name: basename(abs), data, size: data.byteLength, sha256: sha256Hex(data) };
  }

  const title = `东方桃图吧大书库 v${version}`;
  const notes = notesPath ? readFileSync(resolve(process.cwd(), notesPath), 'utf8').trim() : '';
  const body =
    notes ||
    `## 东方桃图吧大书库 v${version}\n\n- 安装版：\`${APP}-${version}-x64-setup.exe\`\n- 免安装版：\`${APP}-${version}-portable.exe\``;

  const existingRes = await api('GET', `/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  const existing = existingRes.ok ? existingRes.json : null;
  if (existing && !existing.draft && !force && !dryRun) {
    fail(`Release ${tag} 已正式发布，禁止静默覆写（确需覆盖请显式加 --force）。`);
  }

  const prevManifest = await readUpdatesJson(api, REPO, 'app.json', UPDATES_BRANCH).catch(() => ({
    json: null,
    sha: null,
  }));

  const plannedAssets = {};
  for (const file of appAssets) {
    plannedAssets[file.kind] = {
      name: file.name,
      url: `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file.name)}`,
      size: file.size,
      sha256: file.sha256,
    };
  }
  const manifestPayload = {
    schemaVersion: 1,
    version,
    tag,
    publishedAt: new Date().toISOString(),
    releaseUrl: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
    notes: notes || null,
    assets: plannedAssets,
  };

  console.log('\n发布计划');
  console.log(`  目标 Release：${tag}（${existing ? '更新已有' : '新建'}）`);
  console.log(`  标题：${title}`);
  for (const file of appAssets) {
    console.log(`  · ${file.name}  ${file.size} 字节  sha256:${file.sha256.slice(0, 12)}`);
  }
  if (bridgeDb) {
    console.log(`  · [过渡桥梁] ${bridgeDb.name}  ${bridgeDb.size} 字节`);
  }
  console.log(`  远程清单：${UPDATES_BRANCH}/app.json（不触碰本地分支，不修改 db.json）`);

  if (dryRun) {
    console.log('\n（dry-run）未发送任何写请求。');
    return;
  }

  let release;
  if (existing) {
    const patched = await api('PATCH', `/repos/${REPO}/releases/${existing.id}`, {
      name: title,
      body,
      draft: false,
      prerelease: false,
    });
    if (!patched.ok) fail(`更新 Release 失败：HTTP ${patched.status} ${patched.json?.message ?? ''}`);
    release = patched.json;
  } else {
    const created = await api('POST', `/repos/${REPO}/releases`, {
      tag_name: tag,
      name: title,
      body,
      draft: false,
      prerelease: false,
      make_latest: bridgeDb ? 'true' : 'false',
    });
    if (!created.ok) fail(`创建 Release 失败：HTTP ${created.status} ${created.json?.message ?? ''}`);
    release = created.json;
  }

  const allUploads = bridgeDb ? [...appAssets, bridgeDb] : appAssets;
  const currentAssets = Array.isArray(release.assets) ? release.assets : [];
  for (const file of allUploads) {
    const dup = currentAssets.find((a) => a.name === file.name);
    if (dup) {
      const del = await api('DELETE', `/repos/${REPO}/releases/assets/${dup.id}`);
      if (!del.ok) fail(`删除旧资产 ${file.name} 失败：HTTP ${del.status}`);
    }
    const uploaded = await upload(release.id, file);
    if (file.kind && plannedAssets[file.kind]) {
      plannedAssets[file.kind].url = uploaded.browser_download_url;
    }
  }

  manifestPayload.publishedAt = release.published_at ?? manifestPayload.publishedAt;
  manifestPayload.releaseUrl = release.html_url ?? manifestPayload.releaseUrl;

  await writeUpdatesJson(
    api,
    REPO,
    'app.json',
    manifestPayload,
    `chore(updates): publish app v${version}`,
    prevManifest.sha,
    UPDATES_BRANCH,
  );
  console.log(`  ✓ 已原子更新 ${UPDATES_BRANCH}/app.json`);
  console.log(`\n✓ 程序轨道发布完成：${manifestPayload.releaseUrl}`);
};

main().catch((error) => fail(error.message));
