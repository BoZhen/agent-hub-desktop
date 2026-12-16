'use strict';
// Test the files extracted from the .deb, with a blank HOME and a private
// tmux socket. Run under Xvfb with a sandbox-enabled Electron runtime.
const { _electron } = require('playwright-core');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const appDir = path.resolve(process.argv[2]);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
const runtime = path.join(home, 'run');
const data = path.join(home, '.local/share/agent-hub-desktop');
const backend = path.resolve(appDir, '../backend');
const tmux = path.join(backend, 'bin/tmux');
fs.mkdirSync(runtime, {mode:0o700});
fs.writeFileSync(path.join(home,'welcome.txt'), 'Welcome to Agent Hub\n');
fs.writeFileSync(path.join(home,'guide.md'), '# Offline Markdown\n\nThis guide is bundled.\n');
fs.writeFileSync(path.join(home,'.bash_profile'), 'export PS1="hub $ "\n');
const env = {
  DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
  XDG_RUNTIME_DIR:runtime, HOME:home, SHELL:'/bin/bash', PATH:'/usr/bin:/bin', LANG:'C.UTF-8',
  XDG_CONFIG_HOME:path.join(home,'.config'), XDG_DATA_HOME:path.join(home,'.local/share'),
  PS1:'hub $ ',
};
const check = { ...env, TMUX_TMPDIR: path.join(runtime,'agent-hub-desktop') };
let instance, page;
async function start() {
  instance = await _electron.launch({executablePath:process.env.ELECTRON_EXECUTABLE,
    args:[appDir,'--builtin','--ozone-platform=x11','--disable-gpu'], env, chromiumSandbox:true, timeout:18000});
  page = await instance.firstWindow({timeout:12000});
  page.setDefaultTimeout(8500);
  page.on('pageerror', error => console.error('page:',error.message));
  page.on('response', r => { if (r.status() >= 400) console.error('response',new URL(r.url()).pathname,r.status()); });
  await page.locator('#shell').waitFor({timeout:15000});
  const state = await instance.evaluate(({BrowserWindow}) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return [prefs.sandbox,prefs.contextIsolation,prefs.nodeIntegration];
  });
  assert.deepEqual(state,[true,true,false]);
  assert.equal((await fetch(page.url())).status,403);
  assert.equal(await page.evaluate(()=>typeof window.require), 'undefined');
  assert.equal(await page.locator('[data-raw="1"]').count(),0);
  console.log('PASS  isolated first launch, protected Hub and sandboxed window');
}
async function run() {
  await start();
  const opened = instance.waitForEvent('window', {timeout:8000});
  await page.getByText('CLI setup',{exact:true}).click();
  const setup = await opened;
  await setup.waitForSelector('#tools .tool:nth-child(5)', {timeout:6000});
  assert.equal(await setup.locator('.tool button:disabled').count(),5);
  if (process.env.HUB_TEST_SCREENSHOT) await setup.screenshot({path:process.env.HUB_TEST_SCREENSHOT + '-setup.png'});
  await setup.locator('#done').click();
  assert(!fs.existsSync(path.join(home,'.claude/settings.json')));
  console.log('PASS  integrations panel, no automatic config changes');
  const checking = instance.waitForEvent('window', {timeout:8000});
  await instance.evaluate(({Menu}) => Menu.getApplicationMenu().items
    .find(menu => menu.label === '帮助').submenu.items.find(item => item.label === '检查更新…').click());
  const updates = await checking;
  await updates.waitForSelector('#auto:checked', {timeout:8000});
  assert.match(await updates.locator('#version').innerText(), /当前版本 \d+\.\d+\.\d+/);
  await updates.locator('#auto').uncheck();
  await updates.waitForFunction(() => !document.querySelector('#check').disabled, null, {timeout:23000});
  assert(!fs.existsSync(path.join(home,'.config/agent-hub-desktop/updates')));
  console.log('PASS  manual update check without automatic downloads:', await updates.locator('#phase').innerText());
  if (process.env.HUB_TEST_SCREENSHOT) await updates.screenshot({path:process.env.HUB_TEST_SCREENSHOT + '-updates.png'});
  await updates.locator('#close').click();
  await page.locator('#btn-new-claude').click();
  await page.locator('#nc-tools .choice.is-active').waitFor();
  assert.equal(await page.locator('#nc-tools .choice.is-active').innerText(), 'Shell');
  await page.locator('#nc-name').fill('hub-demo');
  await page.locator('#nc-display').fill('Local terminal');
  await page.locator('#nc-create').click();
  await page.locator('#preview-pane[data-conn="connected"]').waitFor();
  const terminal = page.frameLocator('.stage-frame').locator('.xterm-helper-textarea');
  await terminal.focus();
  await page.keyboard.type('printf "desktop-ok" > smoke.txt');
  await page.keyboard.press('Enter');
  const output = path.join(home,'smoke.txt');
  for (let i = 0; i < 80 && !fs.existsSync(output); i++) await new Promise(resolve => setTimeout(resolve,50));
  assert.equal(fs.readFileSync(output,'utf8'),'desktop-ok');
  console.log('PASS  terminal WebSocket, PTY and real shell input');
  await page.locator('#preview-folder').click();
  await page.frameLocator('#file-preview-frame').getByText('welcome.txt',{exact:true}).first().waitFor();
  const files = page.frameLocator('#file-preview-frame');
  await files.getByText('guide.md',{exact:true}).first().click();
  await files.getByText('Offline Markdown',{exact:true}).first().waitFor();
  console.log('PASS  private file preview, directory listing and offline Markdown');
  await page.locator('#file-preview [data-action="close-file-preview"]').click();
  await page.waitForFunction(() => document.querySelector('#shell').scrollLeft === 0);
  if (process.env.HUB_TEST_SCREENSHOT) await page.screenshot({path:process.env.HUB_TEST_SCREENSHOT});
  const url = page.url();
  await instance.close();
  instance = null;
  assert(!fs.existsSync(path.join(data,'events.json')));
  assert(await fetch(url).then(()=>false,()=>true));
  execFileSync(tmux,['has-session','-t','=hub-demo'],{env:check});
  console.log('PASS  quit releases backend ports and preserves tmux');
  instance = await _electron.launch({executablePath:process.env.ELECTRON_EXECUTABLE,
    args:[appDir,'--builtin','--ozone-platform=x11','--disable-gpu'], env, chromiumSandbox:true, timeout:18000});
  page = await instance.firstWindow();
  page.setDefaultTimeout(12000);
  await page.locator('.session-row[data-tmux=hub-demo]').waitFor();
  await page.locator('.session-row[data-tmux=hub-demo] .session-select').click({position:{x:20,y:14}});
  await page.locator('#preview-pane[data-conn=connected]').waitFor();
  console.log('PASS  reopen and reattach');
}
run().catch(async error => {
  console.error(error);
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText({timeout:1500}).catch(()=>'' )).slice(0,350));
    if (process.env.HUB_TEST_SCREENSHOT) await page.screenshot({path:process.env.HUB_TEST_SCREENSHOT}).catch(()=>{});
  }
  process.exitCode=1;
}).finally(async () => {
  if (instance) await instance.close().catch(()=>{});
  if (fs.existsSync(check.TMUX_TMPDIR)) {
    spawnSync(tmux,['kill-server'],{env:check});
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100});
});
