// EasyB 同步核心：去重合并 + 自动同步（background 与 popup 共用同一套判定）
// 设计原则：
//   1) 合并按 URL 归一化后判定，绝不凭标题或 ID 判断"是不是同一本"；
//   2) 只增不删（云端多出来的补到本地），删除不在自动同步里传播；
//   3) 同一 URL 在本地出现多次时，只保留最先遇到的那一个（书签栏优先）。

// 文件名保持 easyb.json：改名会让已同步到云端的旧数据对不上，属于数据兼容红线
export const GIST_FILE = "easyb.json";
const API = "https://api.github.com";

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
  return chrome.storage.local.get(["githubToken", "gistId", "autoSync", "lastSyncTime"]);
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
  return Array.isArray(parsed) ? parsed : parsed.bookmarks || [];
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
export async function syncOnce() {
  const s = await getSettings();
  if (!s.githubToken || !s.gistId) return { skipped: true };

  const cloud = await downloadCloud(s.githubToken, s.gistId);
  const removedDupes = await dedupeLocal(await chrome.bookmarks.getTree());
  const added = await mergeCloudIntoLocal(cloud);
  const localTree = await chrome.bookmarks.getTree();
  const localCount = countUrls(localTree);
  const cloudCount = countUrls(cloud);

  let uploaded = false;
  if (localCount !== cloudCount) {
    await uploadCloud(s.githubToken, s.gistId, localTree);
    uploaded = true;
  }
  await chrome.storage.local.set({ lastSyncTime: Date.now(), notifiedStale: false });
  return { added, removedDupes, localCount, cloudCount, uploaded };
}
