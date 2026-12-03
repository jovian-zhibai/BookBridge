import gistApi from './gist.js';
import { syncOnce, mergeCloudIntoLocal, dedupeLocal } from './sync.js';

// 在文件顶部添加 showToast 函数，使其为全局可用
// HTML 转义：书签标题/URL 是外部数据，任何进 innerHTML 的地方都必须先过这里
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(type, message) {
  const el = document.getElementById(type === 'success' ? 'SuccessBox' : 'ErrorBox');
  const msgSpan = el.querySelector('.alert-message');
  if (msgSpan) {
    msgSpan.textContent = message;
  }
  el.classList.add('show');

  // 先移除之前的事件和定时器
  if (el._toastTimer) {
    clearTimeout(el._toastTimer);
    el._toastTimer = null;
  }
  if (el._toastMouseHandler) {
    el.removeEventListener('mouseenter', el._toastMouseHandler.enter);
    el.removeEventListener('mouseleave', el._toastMouseHandler.leave);
  }

  // 只有鼠标未移入时才自动关闭
  let shouldAutoClose = true;
  el._toastMouseHandler = {
    enter: () => { shouldAutoClose = false; if (el._toastTimer) { clearTimeout(el._toastTimer); el._toastTimer = null; } },
    leave: () => { shouldAutoClose = true; el._toastTimer = setTimeout(() => { el.classList.remove('show'); }, 3000); }
  };
  el.addEventListener('mouseenter', el._toastMouseHandler.enter);
  el.addEventListener('mouseleave', el._toastMouseHandler.leave);

  // 初始3秒后自动关闭（如果鼠标没移入）
  el._toastTimer = setTimeout(() => {
    if (shouldAutoClose) el.classList.remove('show');
  }, 3000);
}

// 加载中动画 SVG
const loadingSvg = `
  <span class="icon loading-spinner" style="display:inline-block;vertical-align:middle;">
    <svg width="18" height="18" viewBox="0 0 50 50">
      <circle cx="25" cy="25" r="20" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-dasharray="31.4 31.4" transform="rotate(-90 25 25)">
        <animateTransform attributeName="transform" type="rotate" from="0 25 25" to="360 25 25" dur="1s" repeatCount="indefinite"/>
      </circle>
    </svg>
  </span>
`;

document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.alert-close').forEach(btn => {
    btn.addEventListener('click', function() {
      const target = btn.getAttribute('data-target');
      if (target) {
        const el = document.getElementById(target);
        if (el) el.classList.remove('show');
      }
    });
  });
  // 获取 DOM 元素
  const uploadBtn = document.getElementById('uploadBookmarks');
  const downloadBtn = document.getElementById('downloadBookmarks');
  const saveSettingsBtn = document.getElementById('saveSettings');
  const tokenInput = document.getElementById('tokenInput');
  const clearLogsBtn = document.getElementById('clearLogs');
  const logContainer = document.getElementById('logContainer');
  const syncStatus = document.getElementById('syncStatus');
  const diffContent = document.getElementById('diffContent');
  const diffError = document.getElementById('diffError');

  // 初始化设置
  let settings = await chrome.storage.local.get(['githubToken', 'gistId', 'lastSyncTime']);
  if (settings.githubToken) {
    tokenInput.value = settings.githubToken;
  }
  updateSyncStatus(!!settings.githubToken);

  // 更新统计信息
  async function updateStats() {
    try {
      // 获取本地书签数量
      const localBookmarks = await chrome.bookmarks.getTree();
      const localCount = countBookmarks(localBookmarks[0]);
      document.getElementById('localBookmarkCount').textContent = localCount;

      // 获取云端书签数量
      document.getElementById('cloudBookmarkCount').textContent = '-';
      if (settings.githubToken && settings.gistId) {
        try {
          const cloudBookmarks = await gistApi.downloadBookmarks(settings.githubToken, settings.gistId);
          if (cloudBookmarks && cloudBookmarks[0]) {
            const cloudCount = countBookmarks(cloudBookmarks[0]);
            document.getElementById('cloudBookmarkCount').textContent = cloudCount;
          }
        } catch (error) {
          console.error('获取云端书签失败:', error);
        }
      }

      // 更新上次同步时间
      const lastSync = settings.lastSyncTime ? new Date(settings.lastSyncTime) : null;
      document.getElementById('lastSyncTime').textContent = lastSync ? 
        formatLastSyncTime(lastSync) : 
        '从未同步';
    } catch (error) {
      console.error('更新统计信息失败:', error);
      // 设置默认值
      document.getElementById('localBookmarkCount').textContent = '-';
      document.getElementById('cloudBookmarkCount').textContent = '-';
      document.getElementById('lastSyncTime').textContent = '从未同步';
    }
  }

  // 计算书签数量
  function countBookmarks(node) {
    let count = 0;
    if (node.children) {
      for (const child of node.children) {
        count += countBookmarks(child);
      }
    } else if (node.url) {
      count++;
    }
    return count;
  }

  // 格式化上次同步时间
  function formatLastSyncTime(date) {
    const now = new Date();
    const diff = now - date;
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return `${days} 天前`;
    } else if (hours > 0) {
      return `${hours} 小时前`;
    } else if (minutes > 0) {
      return `${minutes} 分钟前`;
    } else {
      return '刚刚';
    }
  }

  // 标签页切换
  const navItems = document.querySelectorAll('.nav-item');
  const panels = document.querySelectorAll('.panel');

  navItems.forEach(navItem => {
    navItem.addEventListener('click', () => {
      const targetPanel = navItem.getAttribute('data-panel');
      
      // 更新标签页状态
      navItems.forEach(t => t.classList.remove('active'));
      navItem.classList.add('active');
      
      // 更新面板显示
      panels.forEach(panel => {
        if (panel.id === `${targetPanel}Panel`) {
          panel.classList.add('active');
        } else {
          panel.classList.remove('active');
        }
      });
    });
  });

  // 如果未配置，自动切换到设置标签页
  if (!settings.githubToken) {
    const settingsNavItem = document.querySelector('.nav-item[data-panel="settings"]');
    if (settingsNavItem) {
      settingsNavItem.click();
    }
  }

  // 保存设置
  saveSettingsBtn.addEventListener('click', async () => {
    const token = tokenInput.value.trim();

    if (!token) {
      showToast('error', '请输入 GitHub Token');
      return;
    }

    // 禁用按钮并提示保存中
    saveSettingsBtn.disabled = true;
    const originalText = saveSettingsBtn.innerHTML;
    saveSettingsBtn.innerHTML = `${loadingSvg} 保存中...`;

    try {
      // 验证 token
      const isValid = await gistApi.validateToken(token);
      if (!isValid) {
        throw new Error('无效的 GitHub Token');
      }
      // 自动发现已有 Gist
      let gistId = await gistApi.findGistByFilename(token, 'easyb.json');
      // 保存设置（gistId 可能为 null，首次上传时会自动创建）
      await chrome.storage.local.set({ githubToken: token, gistId });
      settings = { ...settings, githubToken: token, gistId };
      showToast('success', gistId ? '设置已保存，已关联已有 Gist' : '设置已保存');
      updateSyncStatus(true);
      setTimeout(() => {
        // 保存成功后切换回首页
        const homeNavItem = document.querySelector('.nav-item[data-panel="sync"]');
        if (homeNavItem) {
          homeNavItem.click();
        }
      }, 2000);
      // 更新统计信息
      await updateStats();
    } catch (error) {
      let msg = error.message ? error.message : error.toString();
      showToast('error', msg);
      updateSyncStatus(false);

    } finally {
      // 恢复按钮状态
      saveSettingsBtn.disabled = false;
      saveSettingsBtn.innerHTML = originalText;
    }
  });

  // 确保 gistId 已就绪（自动发现）
  async function ensureGistId() {
    if (!settings.gistId) {
      const found = await gistApi.findGistByFilename(settings.githubToken, 'easyb.json');
      if (found) {
        settings.gistId = found;
        await chrome.storage.local.set({ gistId: found });
      }
    }
    return settings.gistId;
  }

  // 上传书签
  uploadBtn.addEventListener('click', async () => {
    if (!settings.githubToken) {
      showToast('error', '请先配置 GitHub Token');
      return;
    }

    try {
      uploadBtn.disabled = true;
      
      const bookmarks = await chrome.bookmarks.getTree();
      await gistApi.uploadBookmarks(bookmarks, settings.githubToken, settings.gistId);
      
      // 更新上次同步时间
      const now = new Date().getTime();
      await chrome.storage.local.set({ lastSyncTime: now });
      settings.lastSyncTime = now;
      await chrome.storage.local.remove('notifiedStale');
      // uploadBookmarks 可能创建了新的 Gist，刷新 settings
      const { gistId: newGistId } = await chrome.storage.local.get('gistId');
      if (newGistId) settings.gistId = newGistId;
      
      showToast('success', '书签上传成功');

      // 更新统计信息
      await updateStats();
    } catch (error) {
      let msg = '上传失败: ' + (error && error.message ? error.message : error);
      showToast('error', msg);
    } finally {
      uploadBtn.disabled = false;
    }
  });

  // 下载书签
  downloadBtn.addEventListener('click', async () => {
    if (!settings.githubToken) {
      showToast('error', '请先配置 GitHub Token');
      return;
    }

    try {
      downloadBtn.disabled = true;

      if (!(await ensureGistId())) {
        throw new Error('未找到云端书签，请先上传');
      }

      const bookmarks = await gistApi.downloadBookmarks(settings.githubToken, settings.gistId);
      if (!bookmarks) {
        throw new Error('未找到云端书签数据');
      }

      // 合并而不是覆盖：先清本地重复，再把云端缺的补进来（按 URL 判定，绝不因标题相同就当同一本）
      const removedDupes = await dedupeLocal(await chrome.bookmarks.getTree());
      const added = await mergeCloudIntoLocal(bookmarks);
      
      // 更新上次同步时间
      const now = new Date().getTime();
      await chrome.storage.local.set({ lastSyncTime: now });
      settings.lastSyncTime = now;
      await chrome.storage.local.remove('notifiedStale');
      
      showToast('success', `已合并：新增 ${added} 条，清理重复 ${removedDupes} 条`);

      // 更新统计信息
      await updateStats();
    } catch (error) {
      showToast('error', '下载失败: ' + error.message);
    } finally {
      downloadBtn.disabled = false;
    }
  });

  // 对比书签（自动触发，无需按钮）
  async function autoCompareBookmarks() {
    if (!settings.githubToken) {
      diffError.textContent = '请先配置 GitHub Token';
      diffError.style.display = 'block';
      return;
    }

    if (!(await ensureGistId())) {
      diffError.textContent = '未找到云端书签，请先上传';
      diffError.style.display = 'block';
      return;
    }
    try {
      diffError.style.display = 'none';
      diffContent.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
            </svg>
          </div>
          <p class="empty-text">正在对比书签...</p>
        </div>
      `;
      // 获取本地和云端书签
      const [localBookmarks, cloudBookmarks] = await Promise.all([
        chrome.bookmarks.getTree(),
        gistApi.downloadBookmarks(settings.githubToken, settings.gistId)
      ]);
      // 比较书签
      const diff = gistApi.compareBookmarks(localBookmarks, cloudBookmarks);
      // 更新差异计数
      document.getElementById('addedCount').textContent = `新增: ${diff.added.length}`;
      document.getElementById('deletedCount').textContent = `删除: ${diff.deleted.length}`;
      document.getElementById('movedCount').textContent = `移动: ${diff.moved ? diff.moved.length : 0}`;
      // 显示差异
      if (diff.added.length === 0 && diff.deleted.length === 0 && (!diff.moved || diff.moved.length === 0)) {
        diffContent.innerHTML = `
          <div class="empty-state">
            <div class="empty-icon">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <p class="empty-text">本地书签与云端完全一致</p>
          </div>
        `;
        return;
      }
      let html = '';
      // 添加的书签
      diff.added.forEach(bookmark => {
        html += createDiffItem('added', '+', bookmark.title, bookmark.path, {
          local: bookmark.url
        });
      });
      // 删除的书签
      diff.deleted.forEach(bookmark => {
        html += createDiffItem('deleted', '-', bookmark.title, bookmark.path, {
          cloud: bookmark.url
        });
      });
      // 移动的书签
      if (diff.moved && diff.moved.length > 0) {
        diff.moved.forEach(({ bookmark, oldPath, newPath }) => {
          html += createDiffItem('moved', '↔', bookmark.title, newPath, {
            bookmark: bookmark.url
          }, { oldPath, newPath });
        });
      }
      diffContent.innerHTML = html;
    } catch (error) {
      diffError.textContent = `对比失败: ${error.message}`;
      diffError.style.display = 'block';
      diffContent.innerHTML = '';
      console.error('对比失败:', error);
    }
  }

  // 页面加载时自动对比
  if (document.querySelector('.nav-item[data-panel="diff"]')) {
    document.querySelector('.nav-item[data-panel="diff"]').addEventListener('click', autoCompareBookmarks);
  }
  // 如果初始就是对比面板，也自动对比
  if (document.querySelector('.nav-item.active[data-panel="diff"]')) {
    autoCompareBookmarks();
  }

  // 创建差异项目的 HTML
  function createDiffItem(type, badge, title, path, urls, details = {}) {
    // 书签标题/URL 来自任意网页，进 DOM 前一律转义（曾经直接拼 innerHTML，等于把 XSS 面开在扩展里）
    title = esc(title);
    path = esc(path);
    const eUrl = esc(urls && (urls.local || urls.cloud || urls.bookmark) || "");
    const typeText = {
      'added': '新增',
      'deleted': '删除',
      'modified': '修改',
      'moved': '移动'
    }[type];

    // 构建变更内容
    let changesHtml = '';
    if (type === 'modified' && details.local && details.cloud && details.changes) {
      const changes = [];
      if (details.changes.title) {
        changes.push(`
          <div class="diff-change-row">
            <div class="diff-change-label">标题</div>
            <div class="diff-change-content">
              <span class="diff-old">${details.cloud.title}</span>
              <span class="diff-arrow">→</span>
              <span class="diff-new">${details.local.title}</span>
            </div>
          </div>`);
      }
      if (details.changes.url) {
        changes.push(`
          <div class="diff-change-row">
            <div class="diff-change-label">URL</div>
            <div class="diff-change-content">
              <span class="diff-old">${details.cloud.url}</span>
              <span class="diff-arrow">→</span>
              <span class="diff-new">${details.local.url}</span>
            </div>
          </div>`);
      }
      if (details.changes.moved) {
        details.changes.oldPath = esc(details.changes.oldPath || '根目录');
        details.changes.newPath = esc(details.changes.newPath || '根目录');
        changes.push(`
          <div class="diff-change-row">
            <div class="diff-change-label">位置</div>
            <div class="diff-change-content">
              <span class="diff-old">${details.changes.oldPath || '根目录'}</span>
              <span class="diff-arrow">→</span>
              <span class="diff-new">${details.changes.newPath || '根目录'}</span>
            </div>
          </div>`);
      }
      if (changes.length > 0) {
        changesHtml = `<div class="diff-changes">${changes.join('')}</div>`;
      }
    } else if (type === 'moved' && details.oldPath && details.newPath) {
      details.oldPath = esc(details.oldPath);
      details.newPath = esc(details.newPath);
      changesHtml = `
        <div class="diff-changes">
          <div class="diff-change-row">
            <div class="diff-change-label">位置</div>
            <div class="diff-change-content">
              <span class="diff-old">${details.oldPath || '根目录'}</span>
              <span class="diff-arrow">→</span>
              <span class="diff-new">${details.newPath || '根目录'}</span>
            </div>
          </div>
        </div>`;
    }

    // 构建 URL 显示
    const url = urls.local || urls.cloud || urls.bookmark;
    const urlHtml = `<!--div class="diff-url">${url}</div-->`;

    return `
      <div class="diff-item">
        <div class="diff-header">
          <div class="diff-badge ${type}">${badge}</div>
          <div class="diff-main">
            <div class="diff-title">${title}</div>
            <div class="diff-path">${path || '根目录'}</div>
            ${changesHtml}
            ${urlHtml}
          </div>
        </div>
      </div>
    `;
  }

  // 清除日志
  clearLogsBtn.addEventListener('click', async () => {
    await chrome.storage.local.remove('logs');
    updateLogs([]);
  });

  // 更新日志显示
  function updateLogs(logs) {
    if (logs.length === 0) {
      logContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
            </svg>
          </div>
          <p class="empty-text">暂无操作日志</p>
        </div>
      `;
      return;
    }

    logContainer.innerHTML = '';
    logs.forEach(log => {
      const logItem = document.createElement('div');
      logItem.className = 'log-item';
      
      const time = new Date(log.time).toLocaleString();
      const typeText = {
        'add': '添加',
        'delete': '删除',
        'change': '修改'
      }[log.type];
      
      // 标题往往是网页标题（可能很长，甚至是一整句话），截断并优先显示域名，一眼能看出是哪个站
      let host = '';
      try { host = new URL(log.url).hostname.replace(/^www\./, ''); } catch {}
      const rawTitle = (log.title || '').trim();
      const short = rawTitle.length > 40 ? rawTitle.slice(0, 40) + '…' : rawTitle;
      const label = host ? `${host} · ${short || '（无标题）'}` : (short || log.url || '');

      logItem.innerHTML = `
        <div class="log-time">${time}</div>
        <span class="log-badge ${log.type}">${typeText}</span>
        <a href="${esc(log.url)}" target="_blank" rel="noopener" class="log-link log-title" title="${esc(rawTitle)}">${esc(label)}</a>
      `;
      
      logContainer.appendChild(logItem);
    });
  }

  // 更新同步状态显示
  function updateSyncStatus(isActive) {
    const statusDot = syncStatus.querySelector('.status-dot') || document.createElement('span');
    
    statusDot.className = `status-dot ${isActive ? 'active' : 'inactive'}`;
    syncStatus.className = `app-status ${isActive ? 'active' : 'inactive'}`;
    
    syncStatus.textContent = '';
    syncStatus.appendChild(statusDot);
    syncStatus.appendChild(document.createTextNode(isActive ? '已配置' : '未配置'));
  }

  // 旧的 importBookmarks（清空后重建，会导致 200+200=400 的重复）已删除，改用 sync.js 的按 URL 合并

  // 初始化时加载日志和统计信息
  const logs = (await chrome.storage.local.get('logs')).logs || [];
  updateLogs(logs);
  await updateStats();

  // 云端书签数量点击刷新
  const cloudCountEl = document.getElementById('cloudBookmarkCount');
  if (cloudCountEl) {
    cloudCountEl.addEventListener('click', async () => {
      const old = cloudCountEl.textContent;
      cloudCountEl.innerHTML = loadingSvg;
      await updateStats();
      // 若刷新失败，updateStats 已处理显示
    });
  }

  // ---------- 自动同步开关 ----------
  const autoSyncToggle = document.getElementById('autoSyncToggle');
  const syncNowBtn = document.getElementById('syncNowBtn');
  const syncHint = document.getElementById('syncHint');

  async function renderSyncState() {
    const st = await chrome.storage.local.get(['autoSync', 'lastSyncResult']);
    if (autoSyncToggle) autoSyncToggle.checked = st.autoSync !== false;
    if (!syncHint) return;
    const r = st.lastSyncResult;
    if (!r) { syncHint.textContent = '还没有自动同步过。'; return; }
    if (r.error) { syncHint.textContent = '上次同步失败：' + r.error; return; }
    const when = new Date(r.at).toLocaleString();
    if (r.skipped) {
      const why = { 'locked': '上一轮同步还在进行', 'not-configured': '未配置 Token / Gist' }[r.reason] || '跳过';
      syncHint.textContent = `${when}：${why}`;
      return;
    }
    let note = '';
    if (r.pullOnly) note = `　｜　已离线 ${r.offlineDays} 天，本轮只拉不推，改写请在下一轮进行`;
    else if (r.skippedUpload === 'shrink') note = `　｜　本机书签从 ${r.previousLocalCount} 条掉到 ${r.localCount} 条，为防覆盖云端已暂停上传`;
    else if (r.skippedUpload === 'conflict') note = '　｜　云端刚被别的设备改过，本轮不推，下一轮重新合并';
    syncHint.textContent = `${when}：新增 ${r.added || 0} 条，清理重复 ${r.removedDupes || 0} 条（本地 ${r.localCount ?? '?'} / 云端 ${r.cloudCount ?? '?'}）${note}`;
  }

  if (autoSyncToggle) {
    autoSyncToggle.addEventListener('change', async () => {
      await chrome.storage.local.set({ autoSync: autoSyncToggle.checked });
      showToast('success', autoSyncToggle.checked ? '已开启自动同步' : '已关闭自动同步');
    });
  }
  if (syncNowBtn) {
    syncNowBtn.addEventListener('click', async () => {
      syncNowBtn.disabled = true;
      try {
        const r = await chrome.runtime.sendMessage({ type: 'bookbridge:sync-now' });
        if (r && r.error) showToast('error', '同步失败: ' + r.error);
        else showToast('success', `同步完成：新增 ${r.added || 0} 条，清理重复 ${r.removedDupes || 0} 条`);
      } catch (e) {
        showToast('error', '同步失败: ' + e.message);
      } finally {
        syncNowBtn.disabled = false;
        await renderSyncState();
        await updateStats();
      }
    });
  }
  renderSyncState();

});
