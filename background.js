const STORE_KEY = 'wbswitcher';
const DEFAULT_DOMAINS = ['workbuddy.cn', 'cloud.tencent.com', 'tencent.com'];
const PERSIST_SECONDS = 365 * 24 * 60 * 60;
const AUTO_REFRESH_ALARM = 'wbswitcher-auto-refresh';
const DEFAULT_AUTO_REFRESH = {
  enabled: true,
  intervalMinutes: 360,
  lastRunAt: null,
  running: false
};

async function getState() {
  const data = await chrome.storage.local.get(STORE_KEY);
  const stored = data[STORE_KEY] || {};
  return {
    accounts: stored.accounts || [],
    domains: stored.domains || DEFAULT_DOMAINS.slice(),
    activeId: stored.activeId || null,
    autoRefresh: { ...DEFAULT_AUTO_REFRESH, ...(stored.autoRefresh || {}) }
  };
}

async function setState(state) {
  await chrome.storage.local.set({ [STORE_KEY]: state });
}

function normalizeDomain(domain) {
  return (domain || '').replace(/^\./, '').toLowerCase().trim();
}

function matchesDomain(cookieDomain, domains) {
  const d = normalizeDomain(cookieDomain);
  if (!d) return false;
  return domains.some((base) => {
    const b = normalizeDomain(base);
    return b && (d === b || d.endsWith('.' + b));
  });
}

function cookieUrl(cookie) {
  const host = normalizeDomain(cookie.domain);
  return `https://${host}${cookie.path || '/'}`;
}

async function setCookie(cookie) {
  const detail = {
    url: cookieUrl(cookie),
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly)
  };

  if (!cookie.hostOnly && cookie.domain) detail.domain = cookie.domain;
  if (cookie.expirationDate && cookie.expirationDate > Date.now() / 1000) {
    detail.expirationDate = cookie.expirationDate;
  } else {
    // 会话型 Cookie 还原后也给它一个长期有效期，避免重启 Chrome 后丢失
    detail.expirationDate = Math.floor(Date.now() / 1000) + PERSIST_SECONDS;
  }
  if (cookie.sameSite && cookie.sameSite !== 'unspecified') {
    detail.sameSite = cookie.sameSite;
  }
  if (cookie.partitionKey) detail.partitionKey = cookie.partitionKey;
  if (cookie.storeId) detail.storeId = cookie.storeId;

  try {
    await chrome.cookies.set(detail);
  } catch (err) {
    // 某些 cookie 的 sameSite / partitionKey 组合不被接受，去掉后重试
    delete detail.sameSite;
    delete detail.partitionKey;
    await chrome.cookies.set(detail);
  }
}

async function removeCookie(cookie) {
  const detail = {
    url: cookieUrl(cookie),
    name: cookie.name
  };
  if (cookie.partitionKey) detail.partitionKey = cookie.partitionKey;
  if (cookie.storeId) detail.storeId = cookie.storeId;
  try {
    await chrome.cookies.remove(detail);
  } catch (err) {
    // 分区 cookie 可能需要 URL 带分区信息，忽略无法删除的项
  }
}

async function findDomainTabs(domains) {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => {
    try {
      const host = new URL(tab.url).hostname.toLowerCase();
      return domains.some((base) => {
        const b = normalizeDomain(base);
        return b && (host === b || host.endsWith('.' + b));
      });
    } catch (err) {
      return false;
    }
  });
}

async function captureStorages(tabs) {
  const result = [];
  for (const tab of tabs) {
    try {
      const injected = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const dump = (storage) => {
            const out = {};
            for (let i = 0; i < storage.length; i++) {
              const key = storage.key(i);
              out[key] = storage.getItem(key);
            }
            return out;
          };
          return {
            origin: location.origin,
            localStorage: dump(localStorage),
            sessionStorage: dump(sessionStorage)
          };
        }
      });
      const value = injected && injected[0] && injected[0].result;
      if (value) result.push(value);
    } catch (err) {
      // 某些页面（如扩展页）不允许注入，跳过
    }
  }
  return result;
}

async function clearStorages(tabs) {
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          try {
            localStorage.clear();
            sessionStorage.clear();
          } catch (err) {}
        }
      });
    } catch (err) {}
  }
}

async function applyStorages(storages, tabs) {
  for (const entry of storages || []) {
    const tab = tabs.find((item) => {
      try {
        return new URL(item.url).origin === entry.origin;
      } catch (err) {
        return false;
      }
    });
    if (!tab) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (data) => {
          try {
            localStorage.clear();
            sessionStorage.clear();
          } catch (err) {}
          for (const [key, value] of Object.entries(data.localStorage || {})) {
            try { localStorage.setItem(key, value); } catch (err) {}
          }
          for (const [key, value] of Object.entries(data.sessionStorage || {})) {
            try { sessionStorage.setItem(key, value); } catch (err) {}
          }
        },
        args: [entry]
      });
    } catch (err) {}
  }
}

async function captureAccount(name, state) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('请填写账号名称');

  const allCookies = await chrome.cookies.getAll({});
  const cookies = allCookies.filter((cookie) =>
    matchesDomain(cookie.domain, state.domains)
  );
  const tabs = await findDomainTabs(state.domains);
  const storages = await captureStorages(tabs);

  const now = Date.now();
  const existing = state.accounts.find((account) => account.name === trimmed);
  const account = {
    id: existing ? existing.id : `acc_${now}_${Math.random().toString(36).slice(2, 8)}`,
    name: trimmed,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
    cookies,
    storages
  };

  if (existing) {
    state.accounts = state.accounts.map((item) => (item.id === existing.id ? account : item));
  } else {
    state.accounts.push(account);
  }
  state.activeId = account.id;
  await setState(state);

  return {
    name: account.name,
    cookieCount: cookies.length,
    storageCount: storages.length,
    overwritten: Boolean(existing)
  };
}

async function switchAccount(id, state) {
  const account = state.accounts.find((item) => item.id === id);
  if (!account) throw new Error('账号不存在');

  const tabs = await findDomainTabs(state.domains);

  // 1. 清掉当前会话
  const allCookies = await chrome.cookies.getAll({});
  for (const cookie of allCookies) {
    if (matchesDomain(cookie.domain, state.domains)) await removeCookie(cookie);
  }
  await clearStorages(tabs);

  // 2. 写入目标账号会话
  for (const cookie of account.cookies || []) await setCookie(cookie);
  await applyStorages(account.storages || [], tabs);

  // 3. 刷新页面让新会话生效
  for (const tab of tabs) {
    try { await chrome.tabs.reload(tab.id); } catch (err) {}
  }

  state.activeId = account.id;
  await setState(state);
  return { name: account.name, reloaded: tabs.length };
}

async function captureLiveSession(state) {
  const allCookies = await chrome.cookies.getAll({});
  const cookies = allCookies.filter((cookie) =>
    matchesDomain(cookie.domain, state.domains)
  );
  const tabs = await findDomainTabs(state.domains);
  const storages = await captureStorages(tabs);
  return { cookies, storages, tabs };
}

async function refreshAccount(id, state) {
  const account = state.accounts.find((item) => item.id === id);
  if (!account) throw new Error('账号不存在');

  const result = await switchAccount(id, state);
  const tabs = await findDomainTabs(state.domains);

  // 没有打开的页面时新开一个；有页面时等它把令牌刷新完
  if (!tabs.length) {
    await chrome.tabs.create({ url: 'https://www.workbuddy.cn/app' });
    await new Promise((resolve) => setTimeout(resolve, 4000));
  } else {
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }

  const live = await captureLiveSession(state);
  if (!live.cookies.length && !live.storages.length) {
    throw new Error('没有读取到登录数据，请确认页面已登录后再试');
  }

  account.cookies = live.cookies;
  account.storages = live.storages;
  account.updatedAt = Date.now();
  await setState(state);

  return {
    name: account.name,
    cookieCount: live.cookies.length,
    storageCount: live.storages.length,
    openedTab: result.reloaded === 0
  };
}

async function updateActiveAccount(state) {
  if (!state.activeId) throw new Error('当前没有选中的账号');
  const account = state.accounts.find((item) => item.id === state.activeId);
  if (!account) throw new Error('当前账号不存在');

  const live = await captureLiveSession(state);
  if (!live.cookies.length && !live.storages.length) {
    throw new Error('没有读取到登录数据，请先打开并登录 WorkBuddy 网页版');
  }

  account.cookies = live.cookies;
  account.storages = live.storages;
  account.updatedAt = Date.now();
  await setState(state);

  return {
    name: account.name,
    cookieCount: live.cookies.length,
    storageCount: live.storages.length
  };
}

async function ensureAlarm() {
  const state = await getState();
  if (!state.autoRefresh.enabled) {
    await chrome.alarms.clear(AUTO_REFRESH_ALARM);
    return;
  }
  const period = Math.max(15, Number(state.autoRefresh.intervalMinutes) || 360);
  const existing = await chrome.alarms.get(AUTO_REFRESH_ALARM);
  if (!existing || Math.abs(existing.periodInMinutes - period) > 0.5) {
    await chrome.alarms.create(AUTO_REFRESH_ALARM, {
      delayInMinutes: Math.min(5, period),
      periodInMinutes: period
    });
  }
}

async function runAutoRefresh() {
  const state = await getState();
  if (!state.autoRefresh.enabled || state.autoRefresh.running || !state.accounts.length) {
    return { refreshed: [], skipped: true };
  }

  // 用户正在使用网页版时不切换会话，避免被踢下线
  const openTabs = await findDomainTabs(state.domains);
  if (openTabs.length) return { refreshed: [], skipped: true };

  state.autoRefresh.running = true;
  await setState(state);

  const originalActiveId = state.activeId;
  const refreshed = [];
  try {
    for (const account of [...state.accounts]) {
      await switchAccount(account.id, state);
      const tab = await chrome.tabs.create({
        url: 'https://www.workbuddy.cn/app',
        active: false
      });
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const live = await captureLiveSession(state);
      if (live.cookies.length || live.storages.length) {
        account.cookies = live.cookies;
        account.storages = live.storages;
        account.updatedAt = Date.now();
        refreshed.push(account.name);
      }
      try { await chrome.tabs.remove(tab.id); } catch (err) {}
    }

    if (originalActiveId && state.accounts.some((item) => item.id === originalActiveId)) {
      await switchAccount(originalActiveId, state);
    }
    state.autoRefresh.lastRunAt = Date.now();
  } finally {
    state.autoRefresh.running = false;
    await setState(state);
  }
  return { refreshed, skipped: false };
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_REFRESH_ALARM) runAutoRefresh().catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      await ensureAlarm();
      const state = await getState();
      switch (message.type) {
        case 'getState': {
          sendResponse({ ok: true, state });
          break;
        }
        case 'saveAccount': {
          const result = await captureAccount(message.name, state);
          sendResponse({ ok: true, result });
          break;
        }
        case 'switchAccount': {
          const result = await switchAccount(message.id, state);
          sendResponse({ ok: true, result });
          break;
        }
        case 'refreshAccount': {
          const result = await refreshAccount(message.id, state);
          sendResponse({ ok: true, result });
          break;
        }
        case 'updateActiveAccount': {
          const result = await updateActiveAccount(state);
          sendResponse({ ok: true, result });
          break;
        }
        case 'setAutoRefresh': {
          state.autoRefresh.enabled = Boolean(message.enabled);
          state.autoRefresh.intervalMinutes = Math.max(
            15,
            Number(message.intervalMinutes) || 360
          );
          await setState(state);
          await ensureAlarm();
          sendResponse({ ok: true, autoRefresh: state.autoRefresh });
          break;
        }
        case 'runAutoRefreshNow': {
          const result = await runAutoRefresh();
          sendResponse({ ok: true, result });
          break;
        }
        case 'deleteAccount': {
          state.accounts = state.accounts.filter((item) => item.id !== message.id);
          if (state.activeId === message.id) state.activeId = null;
          await setState(state);
          sendResponse({ ok: true });
          break;
        }
        case 'renameAccount': {
          const account = state.accounts.find((item) => item.id === message.id);
          if (!account) throw new Error('账号不存在');
          const next = (message.name || '').trim();
          if (!next) throw new Error('请填写账号名称');
          account.name = next;
          account.updatedAt = Date.now();
          await setState(state);
          sendResponse({ ok: true });
          break;
        }
        case 'setDomains': {
          const domains = (message.domains || '')
            .split(/[\n,，\s]+/)
            .map((item) => normalizeDomain(item))
            .filter(Boolean);
          if (!domains.length) throw new Error('至少填写一个域名');
          state.domains = Array.from(new Set(domains));
          await setState(state);
          sendResponse({ ok: true, domains: state.domains });
          break;
        }
        case 'importData': {
          const incoming = message.data;
          if (!incoming || !Array.isArray(incoming.accounts)) throw new Error('文件格式不正确');
          const accounts = incoming.accounts.filter((item) => item && item.id && item.name);
          if (!accounts.length) throw new Error('文件中没有可用账号');
          state.accounts = accounts;
          if (Array.isArray(incoming.domains) && incoming.domains.length) {
            state.domains = incoming.domains.map(normalizeDomain).filter(Boolean);
          }
          state.activeId = accounts.some((item) => item.id === incoming.activeId)
            ? incoming.activeId
            : null;
          await setState(state);
          sendResponse({ ok: true, count: accounts.length });
          break;
        }
        default: {
          sendResponse({ ok: false, error: '未知操作' });
        }
      }
    } catch (err) {
      sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  })();
  return true;
});
