import { syncOnce } from "./sync.js";

const STALE_DAYS = 7;
const AUTO_SYNC_MINUTES = 5;
const DEBOUNCE_MINUTES = 2;

async function addLog(type, data) {
  const log = {
    type,
    title: (data && data.title) || "",
    url: (data && data.url) || "",
    time: Date.now(),
  };

  const { logs = [] } = await chrome.storage.local.get("logs");
  const newLogs = [log, ...logs].slice(0, 100);
  await chrome.storage.local.set({ logs: newLogs });
}

// 书签一变就排一次 2 分钟后的同步；连续操作只会留一个待办
async function scheduleSync() {
  const { autoSync } = await chrome.storage.local.get("autoSync");
  if (autoSync === false) return;
  await chrome.alarms.create("syncDebounce", { delayInMinutes: DEBOUNCE_MINUTES });
}

chrome.bookmarks.onCreated.addListener(async (id, bookmark) => {
  await addLog("add", bookmark);
  scheduleSync();
});

chrome.bookmarks.onRemoved.addListener(async (id, removeInfo) => {
  await addLog("delete", (removeInfo && removeInfo.node) || {});
  scheduleSync();
});

chrome.bookmarks.onChanged.addListener(async (id, changeInfo) => {
  await addLog("change", changeInfo);
  scheduleSync();
});

async function checkSyncStale() {
  const { githubToken, gistId, lastSyncTime, notifiedStale } =
    await chrome.storage.local.get([
      "githubToken",
      "gistId",
      "lastSyncTime",
      "notifiedStale",
    ]);
  if (!githubToken || !gistId || !lastSyncTime) return;
  if (notifiedStale) return;

  const days = (Date.now() - lastSyncTime) / 86400000;
  if (days >= STALE_DAYS) {
    await chrome.storage.local.set({ notifiedStale: true });
    chrome.notifications.create({
      type: "basic",
      iconUrl: "images/icon128.png",
      title: "BookBridge",
      message: `已经 ${Math.floor(days)} 天没有同步书签了，是否去同步？`,
      buttons: [{ title: "去同步" }],
      requireInteraction: true,
    });
  }
}

chrome.notifications.onButtonClicked.addListener(
  (notificationId, buttonIndex) => {
    if (buttonIndex === 0) {
      chrome.action.openPopup();
    }
  },
);

async function runSync(reason) {
  try {
    const r = await syncOnce();
    await chrome.storage.local.set({
      lastSyncResult: { ...r, reason, at: Date.now() },
    });
    return r;
  } catch (e) {
    const msg = String((e && e.message) || e);
    await chrome.storage.local.set({
      lastSyncResult: { error: msg, reason, at: Date.now() },
    });
    return { error: msg };
  }
}

// Chrome 的 Service Worker 不允许顶层 await，否则 SW 注册失败：
// "Service worker registration failed. Status code: 3"
// 因此把异步初始化包进 async 函数；事件监听器仍在顶层同步注册。
async function initAlarms() {
  if (!(await chrome.alarms.get("autoSync"))) {
    chrome.alarms.create("autoSync", { periodInMinutes: AUTO_SYNC_MINUTES });
  }
  if (!(await chrome.alarms.get("checkSyncStale"))) {
    chrome.alarms.create("checkSyncStale", { periodInMinutes: 360 });
  }
  // 首次安装：先跑一次，把历史遗留的重复书签清掉
  const { bootstrapped } = await chrome.storage.local.get("bootstrapped");
  if (!bootstrapped) {
    await chrome.storage.local.set({ bootstrapped: true });
    runSync("bootstrap");
  }
}
initAlarms();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "checkSyncStale") checkSyncStale();
  if (alarm.name === "autoSync") runSync("interval");
  if (alarm.name === "syncDebounce") runSync("bookmark-change");
});

// 弹窗里的「立即同步」
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "bookbridge:sync-now") {
    runSync("manual").then(sendResponse);
    return true;
  }
});
