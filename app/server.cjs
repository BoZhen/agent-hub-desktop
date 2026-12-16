'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');

// A Hub is mounted at the origin root. Never put credentials, paths or
// parameters from a pasted browser URL into the saved connection.
function address(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const invalid = new Error('请填写工作台地址和端口，不要包含账号、密码、路径或查询参数。');
  if (!text || text.length > 512 || /[\s\\@?#]/.test(text)) throw invalid;
  const input = /^https?:\/\//i.test(text) ? text : 'http://' + text;
  if (!/^https?:\/\/[^/]+\/?$/i.test(input)) throw invalid;
  let url;
  try { url = new URL(input); } catch { throw invalid; }
  if (!url.hostname || url.port === '0' || url.username || url.password) throw invalid;
  return url.origin;
}

function serviceOrigin(raw) {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === 'ws:') url.protocol = 'http:';
    if (url.protocol === 'wss:') url.protocol = 'https:';
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
}

function trustedOrigins(info) {
  if (!info.external) return new Set(Object.keys(info.headers));
  const url = new URL(info.hub);
  const origins = new Set([url.origin]);
  for (const port of ['7700', '7701']) {
    url.port = port;
    origins.add(url.origin);
  }
  return origins;
}

function partition(target) {
  if (target.mode === 'local') return 'persist:workspace';
  return 'persist:remote-' + createHash('sha256').update(address(target.url)).digest('hex').slice(0, 24);
}

function selection(value) {
  if (value?.mode === 'local') return { mode: 'local', url: value.url ? address(value.url) : '' };
  if (value?.mode === 'remote') return { mode: 'remote', url: address(value.url) };
  throw new Error('请选择本机或远程工作台。');
}

function read(file) {
  try { return selection(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return { mode: 'local', url: '' };
    throw new Error('无法读取保存的服务器设置，请重新选择工作台。');
  }
}

function save(file, value) {
  const normalized = selection(value);
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(normalized), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
    throw new Error('无法保存服务器设置，请检查应用设置目录的写入权限。');
  }
}

// Probe without cookies or local backend headers. A failed remote probe
// must never trigger local discovery or launch a local CLI.
async function probe(raw, timeout = 8000) {
  const hub = address(raw);
  let response;
  try {
    response = await fetch(hub + '/openapi.json', {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new Error('无法连接 ' + hub + '。请检查 Nebula、网络权限和服务器地址。');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('无法验证工作台，' + hub + '/openapi.json 返回 HTTP ' + response.status + '。');
  }
  const api = await response.json().catch(() => null);
  if (api?.info?.title !== 'Agent Hub' || !api.paths?.['/api/sessions']?.get || !api.paths['/api/tmux/new']?.post) {
    throw new Error('未检测到 Agent Hub，请填写工作台端口（通常为 7800）。');
  }
  return { hub, headers: {}, external: true };
}

module.exports = { address, serviceOrigin, trustedOrigins, partition, selection, read, save, probe };
