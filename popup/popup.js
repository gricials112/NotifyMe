// ===== NotifyMe - 弹出窗口逻辑 =====

// ---- 编辑状态 ----
let editingId = null;

// ---- DOM 引用 ----
const $ = (sel) => document.querySelector(sel);
const urlList = $('#urlList');
const statusText = $('#statusText');
const statusDot = $('#statusDot');
const intervalSelect = $('#intervalSelect');
const addUrlBtn = $('#addUrlBtn');
const forceCheckBtn = $('#forceCheckBtn');

// 弹窗相关
const modalOverlay = $('#modalOverlay');
const modalTitle = $('#modalTitle');
const urlInput = $('#urlInput');
const urlNameInput = $('#urlNameInput');
const modalConfirmBtn = $('#modalConfirmBtn');
const modalCancelBtn = $('#modalCancelBtn');

// ---- 初始化 ----
document.addEventListener('DOMContentLoaded', () => {
  loadAndRender();
  setupEventListeners();
});

// ---- 数据加载 ----
async function loadAndRender() {
  try {
    const config = await getConfig();
    intervalSelect.value = String(config.intervalMinutes || 10);
    renderUrlList(config.urls || []);
    updateStatus(config.urls || []);
  } catch (e) {
    console.error('加载配置失败:', e);
    statusText.textContent = '⚠️ 加载失败';
  }
}

function getConfig() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'WATCH_GET_STATUS' }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ urls: [], intervalMinutes: 10 });
      } else {
        resolve(resp);
      }
    });
  });
}

// ---- 渲染列表 ----
function renderUrlList(urls) {
  if (!urls || urls.length === 0) {
    urlList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🔍</div>
        <div class="empty-state-text">还没有监测网页<br/>点击下方按钮添加</div>
      </div>
    `;
    return;
  }

  urlList.innerHTML = urls
    .map((item, idx) => {
      const name = item.name || extractHostname(item.url) || '未命名';
      const shortUrl = item.url ? truncateUrl(item.url, 45) : '';
      const statusClass = getStatusClass(item);
      const statusLabel = getStatusLabel(item);
      const lastChecked = item.lastChecked
        ? formatTime(item.lastChecked)
        : '尚未检查';
      const changeCount = item.changeCount || 0;

      return `
        <div class="url-item" data-id="${item.id}">
          <div class="url-item-header">
            <label class="toggle">
              <input type="checkbox" class="toggle-input" ${item.enabled ? 'checked' : ''} />
              <span class="toggle-slider"></span>
            </label>
            <span class="url-item-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
            <button class="btn-icon edit-btn" title="编辑">✏️</button>
          </div>
          ${item.url ? `<div class="url-item-url" title="${escapeHtml(item.url)}">${escapeHtml(shortUrl)}</div>` : ''}
          <div class="url-item-meta">
            <span class="url-item-status">
              <span class="status-badge ${statusClass}">${statusLabel}</span>
            </span>
            <span>⏱ ${lastChecked}</span>
            ${changeCount > 0 ? `<span>🔄 变化 ${changeCount} 次</span>` : ''}
          </div>
          ${item.error ? `<div class="url-item-meta" style="color:var(--danger);margin-top:4px;">⚠️ ${escapeHtml(item.error)}</div>` : ''}
          <div class="url-item-actions">
            <button class="btn btn-sm btn-outline check-now-btn">🔍 立即检查</button>
            <button class="btn btn-sm btn-danger delete-btn">删除</button>
          </div>
        </div>
      `;
    })
    .join('');

  // 绑定列表内的事件
  bindListEvents(urls);
}

function bindListEvents(urls) {
  document.querySelectorAll('.url-item').forEach((el) => {
    const id = el.dataset.id;
    const item = urls.find((u) => u.id === id);

    // 切换开关
    el.querySelector('.toggle-input')?.addEventListener('change', async (e) => {
      await updateUrl(id, { enabled: e.target.checked });
    });

    // 编辑
    el.querySelector('.edit-btn')?.addEventListener('click', () => {
      openEditModal(item);
    });

    // 立即检查
    el.querySelector('.check-now-btn')?.addEventListener('click', () => {
      el.querySelector('.check-now-btn').textContent = '⏳ 检查中...';
      chrome.runtime.sendMessage(
        { type: 'WATCH_FORCE_CHECK', urlId: id },
        (resp) => {
          loadAndRender();
        }
      );
    });

    // 删除
    el.querySelector('.delete-btn')?.addEventListener('click', () => {
      if (confirm(`确定删除"${item.name || item.url}"的监测吗？`)) {
        deleteUrl(id);
      }
    });
  });
}

// ---- 状态辅助 ----
function getStatusClass(item) {
  if (item.error) return 'error';
  if (!item.lastChecked) return 'pending';
  if (item.lastChanged && item.lastChanged === item.lastChecked) return 'changed';
  return 'checked';
}

function getStatusLabel(item) {
  if (item.error) return '❌ 出错';
  if (!item.lastChecked) return '⏳ 待检查';
  if (item.lastChanged && item.lastChanged === item.lastChecked) return '🟡 刚变化';
  return '✅ 正常';
}

function updateStatus(urls) {
  const activeCount = urls.filter((u) => u.enabled).length;
  const totalCount = urls.length;
  statusText.textContent = `共 ${totalCount} 个监测 · ${activeCount} 个活跃`;
  statusDot.className = 'status-dot' + (activeCount > 0 ? ' active' : '');
}

// ---- 操作函数 ----
async function addUrl(url, name) {
  const config = await getConfig();
  config.urls.push({
    id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    url: url,
    name: name || '',
    enabled: true,
    lastHash: null,
    lastChecked: null,
    lastChanged: null,
    changeCount: 0,
    error: null,
  });
  await saveAndNotify(config);
  loadAndRender();
}

async function updateUrl(id, updates) {
  const config = await getConfig();
  const idx = config.urls.findIndex((u) => u.id === id);
  if (idx !== -1) {
    Object.assign(config.urls[idx], updates);
    await saveAndNotify(config);
    loadAndRender();
  }
}

async function deleteUrl(id) {
  const config = await getConfig();
  config.urls = config.urls.filter((u) => u.id !== id);
  await saveAndNotify(config);
  loadAndRender();
}

function saveAndNotify(config) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ NotifyMeConfig: config }, () => {
      chrome.runtime.sendMessage({ type: 'WATCH_CONFIG_UPDATE' }, () => {
        resolve();
      });
    });
  });
}

// ---- 弹窗操作 ----
function openAddModal() {
  editingId = null;
  modalTitle.textContent = '➕ 添加监测网页';
  urlNameInput.value = '';
  urlInput.value = '';
  modalConfirmBtn.textContent = '添加';
  modalOverlay.style.display = 'flex';
  setTimeout(() => urlInput.focus(), 100);
}

function openEditModal(item) {
  editingId = item.id;
  modalTitle.textContent = '✏️ 编辑监测网页';
  urlNameInput.value = item.name || '';
  urlInput.value = item.url || '';
  modalConfirmBtn.textContent = '保存';
  modalOverlay.style.display = 'flex';
  setTimeout(() => urlInput.focus(), 100);
}

function closeModal() {
  modalOverlay.style.display = 'none';
  editingId = null;
}

// ---- 事件绑定 ----
function setupEventListeners() {
  // 添加按钮
  addUrlBtn.addEventListener('click', openAddModal);

  // 弹窗确认
  modalConfirmBtn.addEventListener('click', async () => {
    const url = urlInput.value.trim();
    const name = urlNameInput.value.trim();

    if (!url) {
      urlInput.style.borderColor = 'var(--danger)';
      return;
    }

    // 自动补全 https://
    let fullUrl = url;
    if (!/^https?:\/\//i.test(fullUrl)) {
      fullUrl = 'https://' + fullUrl;
    }

    if (editingId) {
      await updateUrl(editingId, { url: fullUrl, name });
    } else {
      await addUrl(fullUrl, name);
    }
    closeModal();
  });

  // 弹窗取消
  modalCancelBtn.addEventListener('click', closeModal);
  modalOverlay.addEventListener('click', (e) => {
    if (e.target === modalOverlay) closeModal();
  });

  // 回车确认
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') modalConfirmBtn.click();
  });
  urlNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') urlInput.focus();
  });

  // 输入框恢复样式
  urlInput.addEventListener('input', () => {
    urlInput.style.borderColor = '';
  });

  // 间隔变更
  intervalSelect.addEventListener('change', async (e) => {
    const config = await getConfig();
    config.intervalMinutes = Number(e.target.value);
    await saveAndNotify(config);
    statusText.textContent = `已更新为每 ${e.target.value} 分钟检查一次`;
    setTimeout(() => loadAndRender(), 1200);
  });

  // 强制检查所有
  forceCheckBtn.addEventListener('click', () => {
    statusText.textContent = '🔄 正在检查所有页面...';
    chrome.runtime.sendMessage({ type: 'WATCH_FORCE_CHECK' }, () => {
      setTimeout(loadAndRender, 500);
    });
  });

  // 监听来自 background 的配置同步
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'WATCH_CONFIG_SYNC') {
      renderUrlList(message.config.urls || []);
      updateStatus(message.config.urls || []);
    }
  });
}

// ---- 工具函数 ----
function extractHostname(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function truncateUrl(url, maxLen) {
  if (url.length <= maxLen) return url;
  return url.slice(0, maxLen - 3) + '...';
}

function formatTime(isoStr) {
  try {
    const d = new Date(isoStr);
    const now = new Date();
    const diffMs = now - d;
    const diffMin = Math.floor(diffMs / 60000);

    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return isoStr;
  }
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
