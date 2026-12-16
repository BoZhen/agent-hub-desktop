'use strict';
// Exercise the packaged desktop without a live user's sessions. Companion
// ports in Chromium resolve to test-only listeners on ephemeral ports.
const { _electron } = require('playwright-core');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const appDir = path.resolve(process.argv[2]);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-remote-'));
const runtime = path.join(home, 'run');
const config = path.join(home, '.config', 'agent-hub-desktop', 'connection.json');
const events = path.join(home, '.local/share/agent-hub-desktop/events.json');
fs.mkdirSync(runtime, {mode:0o700});
const env = {
  DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY,
  DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS,
  XDG_RUNTIME_DIR:runtime, HOME:home, SHELL:'/bin/bash', PATH:'/usr/bin:/bin', LANG:'C.UTF-8',
  XDG_CONFIG_HOME:path.join(home,'.config'), XDG_DATA_HOME:path.join(home,'.local/share'),
};
const host = '127.0.0.2';
const servers = [];
const requests = [];
let instance, page, valid = false, hub, rules;
async function listener(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  server.listen(0, host);
  await once(server, 'listening');
  return server;
}
async function fixtures() {
  const endpoint = await listener((req,res) => {
    requests.push(req.headers.authorization);
    if (req.url === '/openapi.json') {
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({info:{title:'Agent Hub'}, paths:valid ?
        {'/api/sessions':{get:{}},'/api/tmux/new':{post:{}}} : {}}));
    }
    res.setHeader('Content-Type','text/html');
    res.end('<title>Sample server</title><main id="remote-hub">Server</main>' +
      '<button id="files" onclick="document.querySelector(\'iframe\').src=\'http://' + host + ':7701/__test_files\'">Files</button>' +
      '<iframe></iframe>');
  });
  hub = 'http://' + host + ':' + endpoint.address().port;
  const term = await listener((_req,res) => res.end());
  term.on('upgrade',(req,socket) => {
    requests.push(req.headers.authorization);
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] +
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.on('error',() => {});
    socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  });
  const files = await listener((req,res) => {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('tester:example').toString('base64')) {
      res.writeHead(401,{'WWW-Authenticate':'Basic realm="files"'});
      return res.end();
    }
    res.writeHead(200,{'content-type':'text/html'});
    res.end('<p>Remote files</p>');
  });
  rules = '--host-resolver-rules=MAP '+host+':7700 '+host+':'+term.address().port+
    ',MAP '+host+':7701 '+host+':'+files.address().port;
}
async function launch(builtin) {
  instance = await _electron.launch({executablePath:process.env.ELECTRON_EXECUTABLE,
    args:[appDir,...(builtin ? ['--builtin'] : []),rules,'--ozone-platform=x11','--disable-gpu'],
    env, chromiumSandbox:true, timeout:18000});
  page = await instance.firstWindow({timeout:12000});
  page.setDefaultTimeout(12000);
}
const newWindow = () => instance.waitForEvent('window', {timeout:10000});
async function openPanel() {
  const panel = newWindow();
  await instance.evaluate(({Menu}) => Menu.getApplicationMenu().items[0].submenu.items
    .find(item => item.label === '连接服务器…').click());
  return panel;
}
async function usePanel(panel) {
  const next = newWindow();
  await panel.locator('#connect').click();
  page = await next;
  page.setDefaultTimeout(12000);
}
async function remoteReady() {
  await page.locator('#remote-hub').waitFor();
  assert.equal(page.url(), hub + '/');
  assert.equal(await page.evaluate(() => typeof window.hubDesktop),'undefined');
  assert.equal(await page.evaluate(() => typeof window.require),'undefined');
  const title = await instance.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].getTitle());
  assert.ok(title.includes(new URL(hub).host), title);
  assert.ok(!fs.existsSync(events));
}
async function run() {
  await fixtures();
  await launch(true);
  await page.locator('#shell').waitFor();
  const localURL = page.url();
  const chooser = newWindow();
  await page.getByText('Connect',{exact:true}).click();
  const panel = await chooser;
  await panel.locator('#url').fill(new URL(hub).host);
  if (process.env.HUB_TEST_SCREENSHOT) await panel.screenshot({path:process.env.HUB_TEST_SCREENSHOT});
  await panel.locator('#connect').click();
  await panel.locator('#message.error').waitFor({timeout:5000});
  assert.equal(page.url(), localURL);
  assert.ok(fs.existsSync(events) && !fs.existsSync(config));
  console.log('PASS  an invalid remote leaves the active local backend and settings untouched');
  valid = true;
  await usePanel(panel);
  await remoteReady();
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), {mode:'remote',url:hub});
  assert.ok(await fetch(localURL).then(()=>false,()=>true));
  console.log('PASS  saved remote, stopped owned backend, isolated renderer and native title');
  const ws = await page.evaluate(url => new Promise(resolve => {
    const socket = new WebSocket(url);
    socket.onopen = () => resolve(true);
    socket.onerror = () => resolve(false);
  }), 'ws://' + host + ':7700/__test_ws');
  assert.ok(ws);
  const login = newWindow();
  await page.locator('#files').click();
  const prompt = await login;
  assert.equal(await prompt.locator('#origin').innerText(), 'http://' + host + ':7701');
  await prompt.locator('#user').fill('tester');
  await prompt.locator('#pass').fill('example');
  await prompt.locator('button[type=submit]').click();
  await page.frameLocator('iframe').getByText('Remote files').waitFor();
  assert.ok(requests.every(header => header === undefined));
  console.log('PASS  remote terminal WebSocket and separate file preview login, no local credentials');
  await instance.close();
  await launch(false);
  await remoteReady();
  console.log('PASS  restart reconnects to saved remote');
  await instance.close();
  valid = false;
  await launch(false);
  await page.locator('#retry').waitFor();
  assert.ok(!fs.existsSync(events));
  const change = newWindow();
  await page.locator('#server').click();
  const offline = await change;
  assert.equal(await offline.locator('#url').inputValue(), hub);
  await offline.locator('#cancel').click();
  valid = true;
  await page.locator('#retry').click();
  await remoteReady();
  console.log('PASS  offline startup offers server choice and retry, never falls back to local');
  await instance.close();
  await launch(true);
  await page.locator('#shell').waitFor();
  assert.ok(fs.existsSync(events));
  assert.equal(JSON.parse(fs.readFileSync(config)).mode,'remote');
  const again = await openPanel();
  await again.locator('#remote').check();
  await usePanel(again);
  await remoteReady();
  const local = await openPanel();
  await local.locator('#local').check();
  await usePanel(local);
  await page.locator('#shell').waitFor();
  assert.ok(fs.existsSync(events));
  assert.deepEqual(JSON.parse(fs.readFileSync(config)),{mode:'local',url:hub});
  console.log('PASS  temporary --builtin override, menu switching in both directions');
  await instance.close();
  fs.writeFileSync(config, '{"mode":"remote"}');
  await launch(false);
  await page.locator('#retry').waitFor();
  assert.ok(!fs.existsSync(events));
  fs.writeFileSync(config, JSON.stringify({mode:'remote',url:hub}));
  const retry = newWindow();
  await page.locator('#retry').click();
  page = await retry;
  await remoteReady();
  console.log('PASS  damaged settings do not default to local and retry re-reads the repaired address');
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (instance) await instance.close().catch(()=>{});
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100});
});
