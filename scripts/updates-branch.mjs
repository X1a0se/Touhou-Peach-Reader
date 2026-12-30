#!/usr/bin/env node
/**
 * 双轨静态清单分支（`updates`）的远程原子读写工具。
 *
 * 设计目的：
 * - `publish-release.mjs` 只读写 `updates/app.json`；
 * - `publish-db.mjs` 只读写 `updates/db.json`；
 * - 全程走 GitHub Contents / Git Data API，绝不切换本地 Git 分支，
 *   不污染任何本地工作区或并行 worktree，并利用文件 `sha` 乐观锁防止并发覆盖。
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export const UPDATES_BRANCH = 'updates';

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 没有 GH_TOKEN 时，借 git 自己的凭据（GCM / manager / store 都行）。 */
export function storedCredential() {
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 8000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
    });
    const fields = Object.fromEntries(
      out
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const i = line.indexOf('=');
          return [line.slice(0, i), line.slice(i + 1)];
        }),
    );
    if (!fields.password) return null;
    return {
      username: fields.username || 'x-access-token',
      password: fields.password,
      source: 'git credential',
    };
  } catch {
    return null;
  }
}

/** 读取 `updates` 分支里的某个 JSON 文件及其 `sha`；不存在返回 `{ json: null, sha: null }`。 */
export async function readUpdatesJson(api, repo, filePath, branch = UPDATES_BRANCH) {
  const res = await api(
    'GET',
    `/repos/${repo}/contents/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(branch)}`,
  );
  if (res.status === 404) return { json: null, sha: null };
  if (!res.ok || !res.json || typeof res.json.content !== 'string') {
    throw new Error(`读取 ${branch}/${filePath} 失败：HTTP ${res.status} ${res.json?.message ?? ''}`);
  }
  const decoded = Buffer.from(res.json.content.replace(/\s+/g, ''), 'base64').toString('utf8');
  return {
    json: JSON.parse(decoded),
    sha: typeof res.json.sha === 'string' ? res.json.sha : null,
  };
}

/** 确保远程存在 `updates` 孤立分支（不存在时通过 Git Data API 远程初始化，不碰本地仓库）。 */
export async function ensureUpdatesBranch(api, repo, branch = UPDATES_BRANCH) {
  const ref = await api('GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (ref.ok) return;
  if (ref.status !== 404) {
    throw new Error(`检查分支 ${branch} 失败：HTTP ${ref.status} ${ref.json?.message ?? ''}`);
  }

  const blob = await api('POST', `/repos/${repo}/git/blobs`, {
    content: '# Touhou Peach Reader Updates Channel\n\nAuto-managed by publish-release.mjs (app.json) and publish-db.mjs (db.json).\n',
    encoding: 'utf-8',
  });
  if (!blob.ok || !blob.json?.sha) {
    throw new Error(`初始化 ${branch} 分支 blob 失败：HTTP ${blob.status}`);
  }
  const tree = await api('POST', `/repos/${repo}/git/trees`, {
    tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: blob.json.sha }],
  });
  if (!tree.ok || !tree.json?.sha) {
    throw new Error(`初始化 ${branch} 分支 tree 失败：HTTP ${tree.status}`);
  }
  const commit = await api('POST', `/repos/${repo}/git/commits`, {
    message: 'chore(updates): initialize orphan updates manifest branch',
    tree: tree.json.sha,
    parents: [],
  });
  if (!commit.ok || !commit.json?.sha) {
    throw new Error(`初始化 ${branch} 分支 commit 失败：HTTP ${commit.status}`);
  }
  const created = await api('POST', `/repos/${repo}/git/refs`, {
    ref: `refs/heads/${branch}`,
    sha: commit.json.sha,
  });
  if (!created.ok) {
    throw new Error(`创建 ${branch} 分支失败：HTTP ${created.status} ${created.json?.message ?? ''}`);
  }
}

/**
 * 通过 GitHub Contents API 乐观锁写入 `updates/<filePath>`。
 * 若远程 `sha` 在写入前被其他并发任务修改，GitHub 返回 409 Conflict 并中止，绝不静默覆盖。
 */
export async function writeUpdatesJson(
  api,
  repo,
  filePath,
  payload,
  commitMessage,
  prevSha,
  branch = UPDATES_BRANCH,
) {
  await ensureUpdatesBranch(api, repo, branch);
  const content = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8').toString('base64');
  const body = {
    message: commitMessage,
    content,
    branch,
    ...(prevSha ? { sha: prevSha } : {}),
  };
  const res = await api(
    'PUT',
    `/repos/${repo}/contents/${encodeURIComponent(filePath)}`,
    body,
  );
  if (res.status === 409) {
    throw new Error(
      `并发冲突（HTTP 409）：${branch}/${filePath} 已被其他发布任务更新，请重新核对后再发布。`,
    );
  }
  if (!res.ok) {
    throw new Error(`更新 ${branch}/${filePath} 失败：HTTP ${res.status} ${res.json?.message ?? ''}`);
  }
  return res.json;
}
