'use strict';

const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, session, shell, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const backend = require('./backend.cjs');
const server = require('./server.cjs');
const { Updater } = require('./updates.cjs');

const mac = process.platform === 'darwin';
app.setName('Agent Hub');
if (!mac) app.setDesktopName('agent-hub-desktop.desktop');
app.setPath('userData', path.join(app.getPath('appData'), mac ? 'Agent Hub' : 'agent-hub-desktop'));
app.enableSandbox();
const home = app.getPath('home');
const data = mac ? path.join(app.getPath('userData'), 'Local') :
  path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'agent-hub-desktop');
const stateFile = path.join(app.getPath('userData'), 'window.json');
const serverFile = path.join(app.getPath('userData'), 'connection.json');
const icon = path.join(__dirname, 'icon.png');
const forceLocal = process.argv.includes('--builtin');
const splash = path.join(__dirname, 'start.html');
const preferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true };
let win, setup, chooser, owned, connection, target, quitting = false, busy = false;
let trusted = new Set();
const children = new Set();
const configured = new WeakSet();

function readWindow() {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const dimension = (value, fallback, max) => Math.min(Number.isInteger(value) && value > 0 ? value : fallback, max);
  return { width: dimension(saved?.width, 1420, width), height: dimension(saved?.height, 920, height), maximized: !!saved?.maximized };
}

function saveWindow() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getNormalBounds();
  try {
    fs.writeFileSync(stateFile, JSON.stringify({ width, height, maximized: win.isMaximized() }), { mode: 0o600 });
  } catch {}
}

function focus() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function requestPolicy() {
  const s = session.fromPartition(server.partition(target || {mode:'local'}));
  if (configured.has(s)) return s;
  configured.add(s);
  const current = () => connection && !win.isDestroyed() && win.webContents.session === s;
  const allowed = url => current() && trusted.has(server.serviceOrigin(url));
  s.setPermissionRequestHandler((_wc, permission, allow, details) => {
    allow(permission === 'clipboard-sanitized-write' && !!allowed(details.requestingUrl));
  });
  s.setPermissionCheckHandler((_wc, permission, origin) =>
    permission === 'clipboard-sanitized-write' && !!allowed(origin));
  s.on('will-download', (event, item) => {
    if (!allowed(item.getURL())) event.preventDefault();
  });
  s.webRequest.onBeforeSendHeaders((details, done) => {
    const headers = details.requestHeaders;
    if (!/^(?:https?|wss?):/.test(details.url)) return done({ requestHeaders: headers });
    if (!current()) return done({ cancel: true });
    const origin = server.serviceOrigin(details.url);
    if ((!connection.external || target.mode === 'remote') && !trusted.has(origin)) return done({ cancel: true });
    if (!connection.external) {
      const from = headers.Origin || headers.origin;
      if (from && from !== origin && !['GET', 'HEAD'].includes(details.method)) return done({ cancel: true });
      headers.Authorization = connection.headers[origin];
    }
    done({ requestHeaders: headers });
  });
  return s;
}

async function externalLink(target) {
  let parsed;
  try { parsed = new URL(target); } catch { return; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return;
  const answer = await dialog.showMessageBox(win, {
    type: 'question', message: '在默认浏览器中打开链接？', detail: parsed.href.slice(0, 600),
    buttons: ['取消', '打开'], defaultId: 0, cancelId: 0,
  });
  if (answer.response === 1) await shell.openExternal(parsed.href);
}

function routeLink(target) {
  if (!connection) return;
  const origin = server.serviceOrigin(target);
  if (!trusted.has(origin)) return void externalLink(target);
  if (!connection.external && target === connection.hub + '/desktop/setup') return showSetup();
  if (!connection.external && target === connection.hub + '/desktop/server') return showServer();
  const child = new BrowserWindow({ parent: win, width: 1100, height: 780, icon,
    autoHideMenuBar: true, webPreferences: { ...preferences, session: win.webContents.session } });
  if (!mac) child.removeMenu();
  children.add(child);
  child.on('closed', () => children.delete(child));
  guard(child, () => origin);
  child.loadURL(target).catch(() => { if (!child.isDestroyed()) child.close(); });
}

function guard(window, origin) {
  const wc = window.webContents;
  wc.setWindowOpenHandler(({url}) => {
    const start = pathToFileURL(splash).href;
    if (window === win && !connection && wc.getURL().startsWith(start + '?')) {
      if (url === start + '?retry') void connect();
      if (url === start + '?server') showServer();
    } else routeLink(url);
    return {action:'deny'};
  });
  wc.on('will-attach-webview', e => e.preventDefault());
  const restrict = (e, url) => {
    if (origin() && server.serviceOrigin(url) === origin()) return;
    e.preventDefault();
    if (url.startsWith('http:') || url.startsWith('https:')) routeLink(url);
  };
  wc.on('will-navigate', restrict);
  wc.on('will-redirect', (e, url, _isInPlace, main) => { if (main) restrict(e, url); });
}

function localDialog(file, title, size, query = {}) {
  const child = new BrowserWindow({ ...size, title, parent: win, icon, modal: true,
    resizable: false, backgroundColor: '#121821', webPreferences: {
      ...preferences, preload: path.join(__dirname, 'preload.cjs'),
    } });
  if (!mac) child.removeMenu();
  child.webContents.on('will-navigate', e => e.preventDefault());
  child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  child.loadFile(path.join(__dirname, file), {query});
  return child;
}

function showServer() {
  if (chooser && !chooser.isDestroyed()) return chooser.focus();
  if (!win || win.isDestroyed() || quitting) return;
  chooser = localDialog('server.html', '连接服务器', {width: 530, height: 430}, {
    mode: target?.mode || 'remote', url: target?.url || '',
    current: connection ? (target.mode === 'remote' ? connection.hub : '本机工作台') : '未连接',
  });
  chooser.on('closed', () => { chooser = null; });
}

ipcMain.handle('hub:server', async (event, value) => {
  const panel = chooser;
  if (!panel || event.sender !== panel.webContents || event.senderFrame !== panel.webContents.mainFrame) return;
  if (busy) return '正在连接，请稍后重试。';
  try {
    const next = server.selection(value);
    const info = next.mode === 'remote' ? await server.probe(next.url) : null;
    // Cancellation while probing must leave the current workspace untouched.
    if (panel !== chooser || panel.isDestroyed() || quitting) return;
    server.save(serverFile, next);
    panel.close();
    const same = next.mode === target?.mode && (next.mode === 'local' || next.url === target.url);
    target = next;
    if (!connection || !same) void connect(info);
  } catch (error) {
    return error.message;
  }
});

function showSetup() {
  if (setup && !setup.isDestroyed()) return setup.focus();
  if (!connection) return;
  if (connection.external) {
    return void dialog.showMessageBox(win, {
      message: target.mode === 'remote' ? 'CLI 在远程电脑上运行' : '已连接本机现有的 Agent Hub',
      detail: '当前使用 ' + connection.hub + '。CLI 接入沿用该服务器的配置。退出桌面应用不会停止该服务。' });
  }
  setup = localDialog('setup.html', '接入命令行工具', {width: 620, height: 595});
  setup.on('closed', () => { setup = null; });
}

ipcMain.handle('hub:tools', async (e, action, tool) => {
  if (!setup || e.sender !== setup.webContents || e.senderFrame !== setup.webContents.mainFrame) return;
  if (action === 'list') return backend.tools(data);
  if (!['install','remove'].includes(action) || !['codex','claude','kimi','pi','opencode'].includes(tool)) return;
  const verb = action === 'install' ? '接入' : '移除接入';
  const result = await dialog.showMessageBox(setup, {
    type: 'question', message: verb + ' · ' + tool,
    detail: '将更新该工具的用户配置，保留原有设置并先备份已有文件。' +
      (action === 'install' ? '运行时会向本机内置服务报告会话事件和对话摘要。' : ''),
    buttons: ['取消', verb], defaultId: 0, cancelId: 0,
  });
  return result.response === 1 ? backend.tools(data, action, tool) : backend.tools(data);
});

app.on('login', (e, contents, request, auth, callback) => {
  const origin = server.serviceOrigin(request.url);
  if (!connection?.external || !trusted.has(origin) || auth.isProxy || auth.scheme !== 'basic' ||
      !contents || contents.session !== win.webContents.session) return;
  e.preventDefault();
  const popup = localDialog('login.html', '服务登录', {width:440, height:350}, {origin});
  children.add(popup);
  let sent = false;
  const accept = (event, username, password) => {
    if (popup.isDestroyed() || event.sender !== popup.webContents || event.senderFrame !== popup.webContents.mainFrame) return;
    sent = true;
    callback(username, password);
    popup.close();
  };
  ipcMain.on('hub:login', accept);
  popup.on('closed', () => {
    children.delete(popup);
    ipcMain.removeListener('hub:login', accept);
    if (!sent) callback();
  });
});

let updateWindow, updater, notice;
function showUpdates(manual) {
  if (updateWindow && !updateWindow.isDestroyed()) {
    updateWindow.focus();
  } else {
    updateWindow = localDialog('updates.html', '软件更新', {width: 540, height: 425});
    updateWindow.on('closed', () => { updateWindow = null; });
  }
  if (manual && !updater.file) void updater.check();
}

function initUpdater() {
  updater = new Updater({
    version: app.getVersion(),
    directory: app.getPath('userData'),
    changed: state => {
      if (updateWindow && !updateWindow.isDestroyed()) updateWindow.webContents.send('hub:update-state', state);
    },
    notify: version => {
      if (updateWindow || !win || win.isDestroyed()) return;
      if (!Notification.isSupported()) { showUpdates(false); return; }
      notice = new Notification({title:'Agent Hub 有新版本', body: '版本 ' + version + ' 已发布。点击查看更新。', icon});
      notice.on('click', () => { focus(); showUpdates(false); });
      notice.show();
    },
  });
  if (app.isPackaged) {
    const scheduled = () => { if (!quitting) void updater.check(true); };
    setTimeout(scheduled, 20000).unref();
    setInterval(scheduled, 60 * 60 * 1000).unref();
  }
}

ipcMain.handle('hub:update', async (event, action, value) => {
  if (!updateWindow || event.sender !== updateWindow.webContents || event.senderFrame !== updateWindow.webContents.mainFrame) return;
  switch (action) {
    case 'check': void updater.check(); break;
    case 'auto': updater.setAuto(value === true); break;
    case 'download': void updater.fetchPackage(); break;
    case 'cancel': updater.cancel(); break;
    case 'reveal':
    case 'install': {
      const file = await updater.verifiedFile();
      if (!file) break;
      if (action === 'reveal') shell.showItemInFolder(file);
      else {
        const error = await shell.openPath(file);
        if (error) {
          shell.showItemInFolder(file);
          updater.message = mac ? '磁盘映像未打开，请在 Finder 中打开已校验的 .dmg 文件。'
            : '未找到系统安装器。请用软件包管理器打开已校验的 .deb 文件。';
        }
      }
      break;
    }
  }
  return updater.state();
});

function appMenu() {
  const reload = () => { if (connection) win.reload(); else void connect(); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label: 'Agent Hub', submenu: [
      { label: '回到工作台', accelerator:'Alt+Home', click:() => {
        if (connection) win.loadURL(connection.hub).catch(() => {}); // did-fail-load handles disconnection
      } },
      { label:'连接服务器…', accelerator:'CmdOrCtrl+Shift+S', click:showServer },
      { label:'接入命令行工具…', accelerator:'CmdOrCtrl+,', click:showSetup },
      { label:'重新加载', accelerator:mac ? 'Command+R' : 'F5', click:reload },
      ...(mac ? [{type:'separator'}, {role:'hide'}, {role:'hideOthers'}, {role:'unhide'}] : []),
      { type:'separator' }, {label:'退出 Agent Hub', accelerator:mac ? 'Command+Q' : 'Ctrl+Shift+Q', click:() => app.quit()},
    ]},
    ...(mac ? [{role:'editMenu'}, {role:'windowMenu'}] : []),
    {label:'视图', submenu: [
      {label:'后退', accelerator:'Alt+Left', click:() => {const h = win.webContents.navigationHistory; if(h.canGoBack()) h.goBack();}},
      {label:'前进', accelerator:'Alt+Right', click:() => {const h = win.webContents.navigationHistory; if(h.canGoForward()) h.goForward();}},
      {type:'separator'}, {role:'zoomIn',label:'放大'}, {role:'zoomOut',label:'缩小'}, {role:'resetZoom',label:'实际大小'},
      {role:'togglefullscreen',label:'全屏',accelerator:'F11'},
    ]},
    {label:'帮助', submenu:[
      {label:'检查更新…', accelerator:'CmdOrCtrl+Alt+U', click:() => showUpdates(true)},
      {label:'关于 Agent Hub', click:() => dialog.showMessageBox(win, {
        message:'Agent Hub ' + app.getVersion(), detail: (!connection ? '未连接工作台' :
          connection.external ? '使用现有 Hub  ·  ' + connection.hub : '使用内置 Hub、终端和文件预览') +
          '\n\n关闭窗口不会结束 tmux 会话。需要结束时，选择 End session。'
      })},
    ]},
  ]));
}

function detach() {
  connection = null;
  trusted.clear();
  for (const child of children) child.destroy();
  setup?.close();
}

function failed(message) {
  if (quitting || win.isDestroyed()) return;
  detach();
  win.loadFile(splash, { query: { error: message || '无法连接工作台。' } }).catch(() => {});
}

function workspaceWindow() {
  const workspace = requestPolicy();
  if (win && win.webContents.session === workspace) return;
  // Each remote server has its own browser storage, navigation history
  // and authentication cache, separate from the local workspace.
  const previous = win;
  if (previous) saveWindow();
  const saved = readWindow();
  const remote = target?.mode === 'remote';
  const title = remote ? 'Agent Hub · 远程 · ' + new URL(target.url).host : 'Agent Hub';
  win = new BrowserWindow({ width:saved.width, height:saved.height, minWidth:800, minHeight:540,
    title, icon, backgroundColor:'#0b0f14', autoHideMenuBar:true,
    webPreferences: { ...preferences, session:workspace } });
  const current = win;
  guard(win, () => connection?.hub);
  if (remote) win.on('page-title-updated', event => event.preventDefault());
  if (previous) {
    win.setBounds(previous.getNormalBounds());
    previous.destroy();
  }
  if (saved.maximized) win.maximize();
  win.on('close', event => {
    saveWindow();
    if (mac && !quitting) {
      event.preventDefault();
      win.hide();
      return;
    }
    for (const child of children) child.destroy();
  });
  win.webContents.on('render-process-gone', () => {
    if (win === current) failed('工作台意外关闭，请重新连接。');
  });
  win.webContents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    if (win === current && remote && mainFrame && code !== -3 && !busy &&
        server.serviceOrigin(url) === connection?.hub) {
      failed('无法连接 ' + target.url + '。请检查 Nebula 和服务器状态。');
    }
  });
}

async function connect(verified) {
  if (busy || quitting) return;
  busy = true;
  try {
    detach();
    if (!target) {
      try { target = server.read(serverFile); }
      catch (error) {
        // Leave target unset so a retry re-reads the settings.
        if (!forceLocal) {
          workspaceWindow();
          return failed(error.message);
        }
        target = {mode:'local', url:''};
      }
      if (forceLocal) target.mode = 'local';
    }
    workspaceWindow();
    const remote = target.mode === 'remote';
    await win.loadFile(splash, {query: remote ? {url:target.url} : {}});
    if (owned) { await owned.stop(); owned = null; }
    if (quitting || win.isDestroyed()) return;
    let info;
    if (remote) {
      info = verified || await server.probe(target.url);
    } else {
      info = !forceLocal && await backend.existingHub();
      if (quitting || win.isDestroyed()) return;
      if (!info) {
        owned = backend.launch(data, failed);
        info = await owned.startup;
      }
    }
    if (quitting || win.isDestroyed()) return;
    connection = info;
    trusted = server.trustedOrigins(info);
    await win.loadURL(info.hub);
    win.webContents.navigationHistory.clear();
  } catch (error) { failed(error.message); }
  finally { busy = false; }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', focus);
  if (mac) app.on('activate', focus);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', async e => {
    updater?.cancel();
    if (quitting) return;
    quitting = true;
    if (!owned) return;
    e.preventDefault();
    await owned.stop();
    app.quit();
  });
  app.whenReady().then(() => {
    initUpdater();
    appMenu();
    void connect();
  });
}
