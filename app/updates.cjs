'use strict';

// Release metadata and package requests run in the main process. No renderer
// supplies URLs, file paths, shell commands or versions.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REPO = 'BoZhen/agent-hub-desktop';
const API = 'https://api.github.com/repos/' + REPO + '/releases?per_page=50';
const SOURCE = 'https://github.com/' + REPO + '/releases/download/';
const HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 512 * 1024 * 1024;

function compare(a, b) {
  const right = b.split('.').map(Number);
  const left = a.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}

function findRelease(items, version, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(items)) throw new Error('GitHub 返回了无法识别的版本信息。');
  let latest = null;
  for (const item of items) {
    if (!item || item.draft || item.prerelease || !Array.isArray(item.assets)) continue;
    const match = /^(?:desktop-v|v)?((?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))$/.exec(item.tag_name);
    if (!match) continue;
    const next = match[1];
    const name = platform === 'darwin' && ['arm64','x64'].includes(arch)
      ? 'agent-hub-desktop-' + next + '-mac-' + arch + '.dmg'
      : platform === 'linux' && arch === 'x64' ? 'agent-hub-desktop_' + next + '_amd64.deb' : null;
    if (!name) continue;
    const asset = item.assets.find(a => a.name === name && a.state === 'uploaded');
    if (!asset || (latest && compare(next, latest.version) <= 0)) continue;
    const base = SOURCE + item.tag_name + '/';
    if (asset.browser_download_url !== base + name || !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 || asset.size > MAX_BYTES) throw new Error('安装包地址或大小异常，已停止检查。');
    const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
    const sums = item.assets.find(a => a.name === 'SHA256SUMS' && a.state === 'uploaded');
    latest = { version: next, name, size: asset.size, url: base + name,
      hash: digest?.[1].toLowerCase(), sums: sums?.browser_download_url === base + 'SHA256SUMS' ? base + 'SHA256SUMS' : null };
  }
  if (latest && compare(latest.version, version) <= 0) return { phase: 'current' };
  return latest ? { phase:'available', candidate:latest } : { phase:'unpublished' };
}

async function request(url, signal, fetchImpl) {
  const metadata = url === API;
  for (let hops = 0; hops <= 4; hops++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port ||
        !(metadata ? u.href === API : HOSTS.has(u.hostname))) throw new Error('更新地址异常，已取消。');
    const response = await fetchImpl(u.href, {
      method:'GET', signal, redirect:'manual', credentials:'omit',
      headers:{'User-Agent':'Agent-Hub-Desktop', Accept:metadata ? 'application/vnd.github+json' : 'application/octet-stream'},
    });
    if (response.status === 200) return response;
    await response.body?.cancel();
    if (!metadata && [301,302,303,307,308].includes(response.status) && response.headers.get('location')) {
      url = new URL(response.headers.get('location'), u).href;
      continue;
    }
    if ([403,429].includes(response.status)) throw new Error('GitHub 暂时限制了请求，请稍后再试。');
    throw new Error('无法获取更新，GitHub 返回 HTTP ' + response.status + '。');
  }
  throw new Error('更新下载重定向次数过多。');
}

async function smallText(response, limit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('更新信息超过大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function expectedHash(candidate, signal, fetchImpl) {
  if (candidate.hash) return candidate.hash;
  if (!candidate.sums) throw new Error('缺少 SHA-256 校验信息，已停止下载。');
  const text = await smallText(await request(candidate.sums, signal, fetchImpl), 64 * 1024);
  const entries = text.split(/\r?\n/).map(line => /^([a-f0-9]{64}) [ *](.+)$/i.exec(line))
    .filter(m => m && m[2] === candidate.name);
  if (entries.length !== 1) throw new Error('校验文件没有唯一匹配的安装包。');
  return entries[0][1].toLowerCase();
}

async function verify(file, candidate) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size !== candidate.size) throw new Error('安装包大小异常。');
  const digest = crypto.createHash('sha256');
  for await (const part of fs.createReadStream(file)) digest.update(part);
  if (digest.digest('hex') !== candidate.hash) throw new Error('SHA-256 校验失败，请重新下载。');
  if (candidate.name.endsWith('.dmg')) {
    await promisify(execFile)('/usr/bin/hdiutil', ['verify', '-quiet', file], {timeout:120000});
    return;
  }
  const { stdout } = await promisify(execFile)('/usr/bin/dpkg-deb', ['--field', file, 'Package', 'Version', 'Architecture'],
    { timeout:10000, maxBuffer:4096, env:{ LC_ALL:'C', PATH:'/usr/bin:/bin' } });
  const fields = Object.fromEntries(stdout.trim().split('\n').map(line => line.split(': ')));
  if (fields.Package !== 'agent-hub-desktop' || fields.Architecture !== 'amd64' || fields.Version !== candidate.version) {
    throw new Error('软件包名称、版本或架构不匹配。');
  }
}

async function download(candidate, folder, signal, fetchImpl, progress) {
  candidate.hash = await expectedHash(candidate, signal, fetchImpl);
  await fs.promises.mkdir(folder, {recursive:true, mode:0o700});
  const file = path.join(folder, candidate.name);
  const tmp = file + '.' + crypto.randomUUID() + '.part' + path.extname(file);
  let received = 0;
  try {
    const response = await request(candidate.url, signal, fetchImpl);
    const count = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > candidate.size) return cb(new Error('下载内容超出声明的大小。'));
        progress(received);
        cb(null,chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), count, fs.createWriteStream(tmp,{flags:'wx',mode:0o600}), {signal});
    await verify(tmp, candidate);
    if (candidate.name.endsWith('.dmg')) {
      await promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine',
        '0001;' + Math.floor(Date.now()/1000).toString(16) + ';Agent Hub;', tmp], {timeout:10000});
    }
    signal.throwIfAborted();
    await fs.promises.rename(tmp,file);
    return file;
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

class Updater {
  constructor({version, directory, changed, notify, fetchImpl = fetch, now = Date.now}) {
    Object.assign(this, {version, directory, changed, notify, fetchImpl, now});
    this.config = path.join(directory, 'updates.json');
    let saved;
    try { saved = JSON.parse(fs.readFileSync(this.config, 'utf8')); } catch {}
    this.prefs = { auto:saved?.auto !== false, checked:Number(saved?.checked) || 0, notified:saved?.notified || '' };
    this.phase = 'idle';
    this.message = '';
  }
  save() {
    fs.writeFileSync(this.config, JSON.stringify(this.prefs), {mode:0o600});
  }
  state() {
    return { current:this.version, repository:REPO, phase:this.phase, auto:this.prefs.auto, checked:this.prefs.checked,
      mac:process.platform === 'darwin', platform:process.platform === 'darwin'
        ? (process.arch === 'arm64' ? 'macOS · Apple 芯片' : 'macOS · Intel') : 'Linux x86-64',
      version:this.candidate?.version, size:this.candidate?.size, received:this.received || 0, message:this.message,
      ready:!!this.file };
  }
  emit() { this.changed(this.state()); }
  setAuto(value) {
    this.prefs.auto = !!value;
    this.save();
    this.emit();
  }
  cancel() { this.controller?.abort(); }
  async operation(task, timeout) {
    const controller = this.controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
    this.message = '';
    this.emit();
    try { await task(signal); }
    catch (e) {
      this.phase = this.file ? 'ready' : this.candidate ? 'available' : 'error';
      this.message = controller.signal.aborted ? '已取消。' : signal.aborted ? '连接超时，请稍后再试。' :
        e.message === 'fetch failed' ? '无法连接 GitHub，请检查网络后重试。' : e.message;
    } finally {
      this.controller = null;
      this.emit();
    }
  }
  async check(automatic = false) {
    if (this.controller) return;
    if (automatic && (!this.prefs.auto || this.now() - this.prefs.checked < DAY)) return;
    this.phase = 'checking';
    this.received = 0;
    return this.operation(async signal => {
      const data = JSON.parse(await smallText(await request(API,signal,this.fetchImpl), 3 * 1024 * 1024));
      const result = findRelease(data, this.version);
      this.candidate = result.candidate;
      this.file = null;
      this.phase = result.phase;
      this.prefs.checked = this.now();
      if (this.candidate) {
        const file = path.join(this.directory, 'updates', this.candidate.name);
        if (this.candidate.hash && fs.existsSync(file)) {
          try { await verify(file,this.candidate); this.file = file; this.phase = 'ready'; } catch {}
        }
        const next = this.candidate.version;
        if (automatic && this.prefs.auto && this.prefs.notified !== next && !this.file) {
          this.notify(next);
        }
        if (!automatic || this.prefs.auto) this.prefs.notified = next;
      }
      this.save();
    }, 20000);
  }
  async fetchPackage() {
    if (!this.candidate || this.controller || this.file) return;
    this.phase = 'downloading';
    this.received = 0;
    return this.operation(async signal => {
      this.file = await download(this.candidate, path.join(this.directory, 'updates'), signal, this.fetchImpl, bytes => {
        if (bytes - this.received >= 256 * 1024 || bytes === this.candidate.size) {
          this.received = bytes; this.emit();
        }
      });
      this.phase = 'ready';
    }, 15 * 60 * 1000);
  }
  async verifiedFile() {
    if (!this.file || !this.candidate || this.controller) return null;
    const file = this.file;
    try {
      await verify(file, this.candidate);
      return file;
    } catch {
      this.message = '文件已更改或不可用，请重新下载。';
      this.file = null;
      this.phase = 'available';
      this.emit();
      return null;
    }
  }
}

module.exports = { Updater, findRelease };
