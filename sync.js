// EasyB 同步核心：去重合并 + 自动同步（background 与 popup 共用同一套判定）
// 设计原则：
//   1) 合并按 URL 归一化后判定，绝不凭标题或 ID 判断"是不是同一本"；
//   2) 只增不删（云端多出来的补到本地），删除不在自动同步里传播；
//   3) 同一 URL 在本地出现多次时，只保留最先遇到的那一个（书签栏优先）。

// 文件名保持 easyb.json：改名会让已同步到云端的旧数据对不上，属于数据兼容红线
export const GIST_FILE = "easyb.json";
const API = "https://api.github.com";

// 离线保护：距上次成功同步超过这么多天，就只拉不推
export const OFFLINE_GUARD_DAYS = 3;
// 本地书签数掉成这样（相对上次）就认为本地出了事，别把云端覆盖掉
const SHRINK_RATIO = 0.6;
// 同一次同步的互斥锁，防止定时器与手动触发撞车
const LOCK_MS = 2 * 60 * 1000;

export function normUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    // 去掉 hash、末尾斜杠、utm_* 之类跟踪参数，避免同一页面被当成两本
    const drop = [];
    u.searchParams.forEach((_, k) => {
      if (/^(utm_|ref$|spm$|from$|share_)/i.test(k)) drop.push(k);
    });
    drop.forEach((k) => u.searchParams.delete(k));
    const path = u.pathname.replace(/\/+$/, "");
    const q = u.searchParams.toString();
    return `${u.protocol}//${u.host.toLowerCase()}${path}${q ? "?" + q : ""}`;
  } catch {
    return String(url).trim();
  }
}

export async function getSettings() {
  return chrome.storage.local.get([
    "githubToken",
    "gistId",
    "autoSync",
    "lastSyncTime",
    "lastLocalCount",
  ]);
}

async function gh(path, token, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const d = await res.json();
      if (d && d.message) msg = d.message;
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export async function downloadCloud(token, gistId) {
  const g = await gh(`/gists/${gistId}`, token);
  const f = g.files && g.files[GIST_FILE];
  if (!f) throw new Error("云端没有 " + GIST_FILE);
  let text = f.content;
  if (f.truncated) {
    const raw = await fetch(f.raw_url);
    text = await raw.text();
  }
  const parsed = JSON.parse(text);
  const tree = Array.isArray(parsed) ? parsed : parsed.bookmarks || [];
  // updated_at 用来判断"我下载之后有没有别的设备又写过"
  return { tree, updatedAt: g.updated_at || null };
}

export async function uploadCloud(token, gistId, tree) {
  const body = {
    description: "EasyB 书签同步数据",
    files: { [GIST_FILE]: { content: JSON.stringify(tree, null, 2) } },
  };
  if (gistId) return gh(`/gists/${gistId}`, token, { method: "PATCH", body: JSON.stringify(body) });
  const created = await gh("/gists", token, {
    method: "POST",
    body: JSON.stringify({ ...body, public: false }),
  });
  await chrome.storage.local.set({ gistId: created.id });
  return created;
}

// 遍历树：返回 { node, path:[标题...] }
export function walk(nodes, path = [], out = []) {
  for (const n of nodes || []) {
    const here = n.title ? [...path, n.title] : path;
    if (n.url) out.push({ node: n, path });
    if (n.children) walk(n.children, here, out);
  }
  return out;
}

export function countUrls(nodes) {
  return walk(nodes).length;
}

// 本地去重：同一归一化 URL 只留第一个；返回删掉的个数
export async function dedupeLocal(tree) {
  const seen = new Set();
  const doomed = [];
  for (const { node } of walk(tree)) {
    const k = normUrl(node.url);
    if (seen.has(k)) doomed.push(node.id);
    else seen.add(k);
  }
  for (const id of doomed) {
    try {
      await chrome.bookmarks.remove(id);
    } catch {}
  }
  return doomed.length;
}

// 按路径找文件夹，找不到就建
async function ensureFolder(path, cache) {
  let parentId = null; // null = 默认父级（书签栏/其他）
  let key = "";
  for (const title of path) {
    key += "/" + title;
    if (cache.has(key)) {
      parentId = cache.get(key);
      continue;
    }
    // 在 parentId 下找同名文件夹
    const siblings = parentId
      ? await chrome.bookmarks.getChildren(parentId)
      : (await chrome.bookmarks.getTree())[0].children;
    let hit = siblings.find((s) => !s.url && s.title === title);
    if (!hit) hit = await chrome.bookmarks.create({ title, parentId: parentId || undefined });
    cache.set(key, hit.id);
    parentId = hit.id;
  }
  return parentId;
}

// 把云端比本地多出来的书签补进本地；返回新增条数
export async function mergeCloudIntoLocal(cloudTree) {
  const localTree = await chrome.bookmarks.getTree();
  const seen = new Set(walk(localTree).map(({ node }) => normUrl(node.url)));
  // 根层级按标题对齐（书签栏 / 其他书签 / 移动设备书签）
  const localRoots = localTree[0].children || [];
  const cache = new Map();
  for (const r of localRoots) if (!r.url) cache.set("/" + r.title, r.id);

  let added = 0;
  for (const { node, path } of walk(cloudTree)) {
    const k = normUrl(node.url);
    if (seen.has(k)) continue;
    const parentId = await ensureFolder(path, cache);
    await chrome.bookmarks.create({
      parentId: parentId || undefined,
      title: node.title || k,
      url: node.url,
    });
    seen.add(k);
    added += 1;
  }
  return added;
}

// 一次完整同步：下载 → 去重 → 补缺 → 有变化才回传
//
// 三层保护，都只在异常时踩刹车，正常路径行为不变：
//   1) 互斥锁：2 分钟内已有同步在跑就跳过，避免并发合出重复书签
//   2) 离线保护：距上次成功同步超过 OFFLINE_GUARD_DAYS 天，本轮只拉不推
//      —— 否则离线期间别的设备删掉的书签，会被这台机器原样补回云端（幽灵书签）
//   3) 缩水保护：本地条数掉到上次的 60% 以下，判定本地出事，不覆盖云端
// 上传前还会复核云端 updated_at：期间被别的设备写过就放弃本次上传
export async function syncOnce() {
  const s = await getSettings();
  if (!s.githubToken || !s.gistId) return { skipped: true, reason: "not-configured" };

  const { syncLock } = await chrome.storage.local.get("syncLock");
  if (syncLock && Date.now() - syncLock < LOCK_MS) {
    return { skipped: true, reason: "locked" };
  }
  await chrome.storage.local.set({ syncLock: Date.now() });

  try {
    const { tree: cloud, updatedAt } = await downloadCloud(s.githubToken, s.gistId);

    const offlineDays = s.lastSyncTime ? (Date.now() - s.lastSyncTime) / 86400000 : 0;
    const pullOnly = offlineDays >= OFFLINE_GUARD_DAYS;

    const removedDupes = await dedupeLocal(await chrome.bookmarks.getTree());
    const added = await mergeCloudIntoLocal(cloud);
    const localTree = await chrome.bookmarks.getTree();
    const localCount = countUrls(localTree);
    const cloudCount = countUrls(cloud);

    if (pullOnly) {
      // 只拉不推：本地补上云端的，但不动云端
      await chrome.storage.local.set({
        lastLocalCount: localCount,
        offlineGuard: { at: Date.now(), offlineDays: Math.round(offlineDays) },
      });
      return {
        added,
        removedDupes,
        localCount,
        cloudCount,
        uploaded: false,
        pullOnly: true,
        offlineDays: Math.round(offlineDays),
      };
    }

    if (s.lastLocalCount && localCount < s.lastLocalCount * SHRINK_RATIO) {
      // 本地像被清空了，不覆盖云端
      await chrome.storage.local.set({ lastLocalCount: localCount });
      return {
        added,
        removedDupes,
        localCount,
        cloudCount,
        uploaded: false,
        skippedUpload: "shrink",
        previousLocalCount: s.lastLocalCount,
      };
    }

    let uploaded = false;
    if (localCount !== cloudCount) {
      let nowUpdatedAt = null;
      try {
        const g = await gh(`/gists/${s.gistId}`, s.githubToken);
        nowUpdatedAt = g.updated_at || null;
      } catch {}
      if (updatedAt && nowUpdatedAt && updatedAt !== nowUpdatedAt) {
        // 下载之后别的设备写过：这轮不推，避免用旧合并结果覆盖对方
        await chrome.storage.local.set({ lastLocalCount: localCount });
        return {
          added,
          removedDupes,
          localCount,
          cloudCount,
          uploaded: false,
          skippedUpload: "conflict",
        };
      }
      await uploadCloud(s.githubToken, s.gistId, localTree);
      uploaded = true;
    }

    await chrome.storage.local.set({
      lastSyncTime: Date.now(),
      lastLocalCount: localCount,
      notifiedStale: false,
    });
    return { added, removedDupes, localCount, cloudCount, uploaded };
  } finally {
    await chrome.storage.local.remove("syncLock");
  }
}
