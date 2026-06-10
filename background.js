// ===== NotifyMe - 后台 Service Worker =====

// 默认配置
const DEFAULT_CONFIG = {
  intervalMinutes: 10,
  urls: [],
};

// 存储键名
const STORAGE_KEY = 'NotifyMeConfig';

// ===== 初始化 =====
chrome.runtime.onInstalled.addListener(async () => {
  const config = await loadConfig();
  if (config.urls.length === 0) {
    // 首次安装，添加一个演示 URL
    config.urls.push({
      id: generateId(),
      url: '',
      name: '在此输入要监测的网址',
      enabled: true,
      lastHash: null,
      lastChecked: null,
      lastChanged: null,
    });
    await saveConfig(config);
  }
  setupAlarm(config.intervalMinutes);
  console.log('[NotifyMe] 扩展已安装');
});

// 监听来自 popup 的消息
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case 'WATCH_CONFIG_UPDATE':
      // 配置已更新，重新加载
      loadConfig().then((config) => {
        setupAlarm(config.intervalMinutes);
      });
      sendResponse({ success: true });
      break;

    case 'WATCH_FORCE_CHECK':
      // 强制立即检查某个 URL
      if (message.urlId) {
        checkSingleUrl(message.urlId).then(sendResponse);
      } else {
        checkAllUrls().then(sendResponse);
      }
      return true; // 异步响应

    case 'WATCH_GET_STATUS':
      loadConfig().then((config) => sendResponse(config));
      return true;

    default:
      sendResponse({ success: false, error: '未知消息类型' });
  }
});

// ===== 定时检查 =====
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'pageWatcherCheck') {
    checkAllUrls();
  }
});

function setupAlarm(intervalMinutes) {
  chrome.alarms.clear('pageWatcherCheck', () => {
    if (intervalMinutes > 0) {
      chrome.alarms.create('pageWatcherCheck', {
        periodInMinutes: intervalMinutes,
        delayInMinutes: 0.1, // 首次检查延迟 6 秒
      });
      console.log(`[NotifyMe] 定时检查已设置: 每 ${intervalMinutes} 分钟`);
    }
  });
}

// ===== 核心检测逻辑 =====
async function checkAllUrls() {
  const config = await loadConfig();
  const activeUrls = config.urls.filter((u) => u.enabled && u.url.trim());

  for (const item of activeUrls) {
    try {
      await checkSingleUrl(item.id);
    } catch (e) {
      console.error(`[NotifyMe] 检查失败: ${item.url}`, e);
    }
  }
}

async function checkSingleUrl(urlId) {
  const config = await loadConfig();
  const idx = config.urls.findIndex((u) => u.id === urlId);
  if (idx === -1) return { success: false, error: '未找到该监测项' };

  const item = config.urls[idx];
  const now = new Date().toISOString();

  try {
    const result = await fetchWithTimeout(item.url);
    const contentHash = await computeHash(result.text);

    const hasChanged = item.lastHash !== null && contentHash !== item.lastHash;

    config.urls[idx].lastChecked = now;

    if (item.lastHash === null) {
      // 首次检查，记录哈希但不触发通知
      config.urls[idx].lastHash = contentHash;
      config.urls[idx].lastChanged = null;
      config.urls[idx].error = null;
      await saveConfig(config);
      return {
        success: true,
        status: '首次记录',
        title: item.name || item.url,
      };
    }

    config.urls[idx].lastHash = contentHash;

    if (hasChanged) {
      config.urls[idx].lastChanged = now;
      config.urls[idx].error = null;
      config.urls[idx].changeCount = (config.urls[idx].changeCount || 0) + 1;
      await saveConfig(config);

      // 发送通知
      const title = item.name || item.url;
      const changeDate = new Date(now).toLocaleString('zh-CN');
      notifyChange(title, item.url, changeDate);

      return {
        success: true,
        status: '已变化',
        title: item.name || item.url,
      };
    } else {
      config.urls[idx].error = null;
      await saveConfig(config);
      return {
        success: true,
        status: '无变化',
        title: item.name || item.url,
      };
    }
  } catch (e) {
    config.urls[idx].error = e.message;
    config.urls[idx].lastChecked = now;
    await saveConfig(config);
    return { success: false, error: e.message };
  }
}

// ===== 网络请求 =====
async function fetchWithTimeout(url, timeoutMs = 20000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const text = await response.text();
    return { text };
  } finally {
    clearTimeout(timeout);
  }
}

// ===== 内容提取与哈希 =====
function extractTextContent(html) {
  // 简单提取纯文本内容（去除 HTML 标签、脚本、样式）
  const cleaned = html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
    .toLowerCase();

  return cleaned;
}

async function computeHash(text) {
  const content = extractTextContent(text);
  const data = new TextEncoder().encode(content);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ===== 通知 =====
async function notifyChange(title, url, changeDate) {
  const notifId = `page-changed-${Date.now()}`;

  chrome.notifications.create(notifId, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: '🔔 网页已更新',
    message: `"${title}" 内容发生变化！\n检测时间: ${changeDate}`,
    contextMessage: url,
    priority: 2,
    buttons: [
      { title: '📂 打开页面' },
    ],
    requireInteraction: true,
  });

  // 通知按钮点击打开页面
  // 注意：service worker 不能直接监听按钮点击，
  // 我们通过 onNotificationClicked + onButtonClicked 处理
}

// 通知点击事件
chrome.notifications.onClicked.addListener((notifId) => {
  if (notifId.startsWith('page-changed-')) {
    // 获取通知的 contextMessage（URL）
    chrome.notifications.getAll((notifications) => {
      const notif = notifications[notifId];
      if (notif && notif.contextMessage) {
        chrome.tabs.create({ url: notif.contextMessage });
      }
    });
  }
});

chrome.notifications.onButtonClicked.addListener((notifId, buttonIndex) => {
  if (notifId.startsWith('page-changed-') && buttonIndex === 0) {
    chrome.notifications.getAll((notifications) => {
      const notif = notifications[notifId];
      if (notif && notif.contextMessage) {
        chrome.tabs.create({ url: notif.contextMessage });
      }
    });
  }
});

// ===== 持久化存储 =====
async function loadConfig() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

async function saveConfig(config) {
  await chrome.storage.local.set({ [STORAGE_KEY]: config });
  // 通知 popup（如果打开的话）配置已更新
  try {
    chrome.runtime.sendMessage({ type: 'WATCH_CONFIG_SYNC', config });
  } catch (e) {
    // popup 可能未打开，忽略
  }
}

// ===== 工具函数 =====
function generateId() {
  return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
