'use strict';

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { promisify } = require('node:util');
const server = require('./server.cjs');

const root = path.resolve(__dirname, '../backend');
const python = path.join(root, 'python/bin/python3');
const existingURL = 'http://127.0.0.1:7800';

function existingHub() {
  return server.probe(existingURL, 1200).catch(() => null);
}

// Credentials from the bundled process are exclusively for its own
// HTTP loopback listeners, regardless of the saved remote address.
function privateOrigin(raw) {
  try {
    const url = new URL(raw);
    return url.hostname === '127.0.0.1' && url.protocol === 'http:' && !!url.port && url.origin === raw;
  } catch {
    return false;
  }
}

function childOptions(data) {
  const env = { ...process.env };
  for (const key of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE',
    'AGENT_HUB_URL', 'WEBFM_AUTH', 'WEBTERMINAL_AUTH', 'ELECTRON_ENABLE_LOGGING']) delete env[key];
  if (process.platform === 'darwin') {
    // Finder launches apps without the user's login-shell PATH.
    env.PATH = [...new Set([...(env.PATH || '').split(':'), '/opt/homebrew/bin',
      '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))].join(':');
    env.SHELL ||= '/bin/zsh';
    if (!env.LANG || env.LANG === 'C') env.LANG = 'en_US.UTF-8';
  }
  return { cwd: data, env };
}

async function tools(data, action = 'list', tool = '-') {
  const { stdout } = await promisify(execFile)(python, [
    '-I', '-B', path.join(root, 'integration.py'), action, tool, data,
  ], { ...childOptions(data), timeout: 12000 });
  return JSON.parse(stdout);
}

function launch(data, onStopped) {
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const child = spawn(python, ['-I', '-B', path.join(root, 'runner.py'), data], {
    ...childOptions(data), stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stopping = false, ready = false, tail = '';
  child.stderr.on('data', b => { tail = (tail + b.toString()).slice(-1500); });
  child.stdin.on('error', () => {});
  const exited = new Promise(resolve => child.once('close', resolve));
  const startup = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { reject(new Error('服务启动超时')); child.kill(); }, 30000);
    const lines = readline.createInterface({ input: child.stdout });
    lines.once('line', line => {
      clearTimeout(deadline);
      try {
        const info = JSON.parse(line);
        if (!privateOrigin(info.hub) || !info.headers[info.hub] ||
            Object.keys(info.headers).some(o => !privateOrigin(o))) throw new Error();
        ready = true;
        resolve(info);
      } catch {
        reject(new Error('内置服务握手失败'));
        child.kill();
      }
    });
    child.once('error', e => { clearTimeout(deadline); reject(e); });
    child.once('close', () => {
      clearTimeout(deadline);
      if (stopping) return;
      const message = tail.trim().split('\n').at(-1) || '本机服务已退出';
      if (ready) onStopped(message);
      else reject(new Error(message));
    });
  });
  const stop = async () => {
    stopping = true;
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGTERM'), 4500);
    await exited;
    clearTimeout(timer);
  };
  return { startup, stop };
}
module.exports = { launch, tools, existingHub, privateOrigin };
