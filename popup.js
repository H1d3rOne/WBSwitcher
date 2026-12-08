const $ = (selector) => document.querySelector(selector);

let state = null;
let toastTimer = null;

function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => resolve(response || { ok: false, error: '无响应' }));
  });
}

function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 2200);
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

async function refresh() {
  const response = await send({ type: 'getState' });
  if (!response.ok) {
    toast(response.error, true);
    return;
  }
  state = response.state;
  render();
}

function render() {
  const list = $('#list');
  list.innerHTML = '';
  $('#accountCount').textContent = String(state.accounts.length);
  $('#domains').value = state.domains.join('\n');
  const auto = state.autoRefresh || {};
  $('#autoRefreshEnabled').checked = Boolean(auto.enabled);
  $('#autoRefreshInterval').value = String(auto.intervalMinutes || 360);
  $('#autoRefreshStatus').textContent = auto.lastRunAt
    ? `上次自动刷新：${formatTime(auto.lastRunAt)}${auto.running ? '（进行中）' : ''}`
    : '尚未自动刷新过';

  if (!state.accounts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '还没有保存的账号<br>先登录一个账号，然后填名字点「保存」';
    list.appendChild(empty);
    return;
  }

  const sorted = [...state.accounts].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const account of sorted) {
    const card = document.createElement('div');
    card.className = `account${state.activeId === account.id ? ' active' : ''}`;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = account.name.slice(0, 1).toUpperCase();

    const info = document.createElement('div');
    info.className = 'account-info';
    const name = document.createElement('div');
    name.className = 'account-name';
    name.textContent = account.name;
    const meta = document.createElement('div');
    meta.className = 'account-meta';
    meta.textContent = `${(account.cookies || []).length} 条 Cookie · ${formatTime(account.updatedAt)}`;
    info.appendChild(name);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'account-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'mini-btn';
    refreshBtn.textContent = '刷新';
    refreshBtn.title = '切到该账号并重新保存最新登录态';
    refreshBtn.addEventListener('click', () => withBusy(refreshBtn, () => doRefresh(account)));

    const switchBtn = document.createElement('button');
    switchBtn.className = 'mini-btn switch';
    switchBtn.textContent = '切换';
    switchBtn.addEventListener('click', () => doSwitch(account));

    const renameBtn = document.createElement('button');
    renameBtn.className = 'mini-btn';
    renameBtn.textContent = '改名';
    renameBtn.addEventListener('click', () => doRename(account));

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'mini-btn';
    deleteBtn.textContent = '删除';
    deleteBtn.addEventListener('click', () => doDelete(account));

    actions.appendChild(refreshBtn);
    actions.appendChild(switchBtn);
    actions.appendChild(renameBtn);
    actions.appendChild(deleteBtn);

    card.appendChild(avatar);
    card.appendChild(info);
    card.appendChild(actions);
    list.appendChild(card);
  }
}

async function withBusy(button, action) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '处理中…';
  try {
    await action();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function doSave(button) {
  const name = $('#accountName').value.trim();
  if (!name) {
    toast('请先填写账号名称', true);
    return;
  }
  await withBusy(button, async () => {
    const response = await send({ type: 'saveAccount', name });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    const { cookieCount, storageCount, overwritten } = response.result;
    toast(`${overwritten ? '已更新' : '已保存'}：${cookieCount} 条 Cookie，${storageCount} 个页面数据`);
    $('#accountName').value = '';
    await refresh();
  });
}

async function doSwitch(account) {
  const response = await send({ type: 'switchAccount', id: account.id });
  if (!response.ok) {
    toast(response.error, true);
    return;
  }
  toast(`已切换到「${response.result.name}」，刷新了 ${response.result.reloaded} 个标签页`);
  await refresh();
}

async function doRefresh(account) {
  const response = await send({ type: 'refreshAccount', id: account.id });
  if (!response.ok) {
    toast(response.error, true);
    return;
  }
  const { name, cookieCount, storageCount } = response.result;
  toast(`已刷新「${name}」：${cookieCount} 条 Cookie，${storageCount} 个页面数据`);
  await refresh();
}

async function doUpdateActive(button) {
  await withBusy(button, async () => {
    const response = await send({ type: 'updateActiveAccount' });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    const { name, cookieCount, storageCount } = response.result;
    toast(`已更新「${name}」：${cookieCount} 条 Cookie，${storageCount} 个页面数据`);
    await refresh();
  });
}

async function doRename(account) {
  const next = window.prompt('新的账号名称', account.name);
  if (next === null) return;
  const response = await send({ type: 'renameAccount', id: account.id, name: next });
  if (!response.ok) {
    toast(response.error, true);
    return;
  }
  toast('已改名');
  await refresh();
}

async function doDelete(account) {
  if (!window.confirm(`确定删除「${account.name}」的会话吗？`)) return;
  const response = await send({ type: 'deleteAccount', id: account.id });
  if (!response.ok) {
    toast(response.error, true);
    return;
  }
  toast('已删除');
  await refresh();
}

$('#saveBtn').addEventListener('click', (event) => doSave(event.currentTarget));

$('#updateActiveBtn').addEventListener('click', (event) => doUpdateActive(event.currentTarget));

$('#accountName').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') doSave($('#saveBtn'));
});

$('#openWeb').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://www.workbuddy.cn/app' });
  window.close();
});

$('#saveDomains').addEventListener('click', async (event) => {
  await withBusy(event.currentTarget, async () => {
    const response = await send({ type: 'setDomains', domains: $('#domains').value });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    toast(`已设置 ${response.domains.length} 个域名`);
    await refresh();
  });
});

$('#saveAutoRefresh').addEventListener('click', async (event) => {
  await withBusy(event.currentTarget, async () => {
    const response = await send({
      type: 'setAutoRefresh',
      enabled: $('#autoRefreshEnabled').checked,
      intervalMinutes: Number($('#autoRefreshInterval').value)
    });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    toast('自动刷新设置已保存');
    await refresh();
  });
});

$('#runAutoRefreshNow').addEventListener('click', async (event) => {
  await withBusy(event.currentTarget, async () => {
    const response = await send({ type: 'runAutoRefreshNow' });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    const { refreshed, skipped } = response.result;
    if (skipped) {
      toast('已跳过：正在使用网页版或没有可刷新的账号', true);
    } else {
      toast(`已刷新 ${refreshed.length} 个账号`);
    }
    await refresh();
  });
});

$('#exportBtn').addEventListener('click', () => {
  if (!state) return;
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const day = new Date().toISOString().slice(0, 10);
  link.download = `wbswitcher-backup-${day}.json`;
  link.click();
  URL.revokeObjectURL(url);
  toast('备份已导出');
});

$('#importBtn').addEventListener('click', () => $('#importFile').click());

$('#importFile').addEventListener('change', async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const response = await send({ type: 'importData', data });
    if (!response.ok) {
      toast(response.error, true);
      return;
    }
    toast(`已导入 ${response.count} 个账号`);
    await refresh();
  } catch (err) {
    toast('文件解析失败', true);
  } finally {
    event.target.value = '';
  }
});

refresh();
