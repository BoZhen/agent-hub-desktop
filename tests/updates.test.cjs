'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Updater, findRelease } = require('../app/updates.cjs');

const DAY=86400000;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const filename = v => 'agent-hub-desktop_' + v + '_amd64.deb';
function release(v = '0.1.1', data = Buffer.from('package')) {
  const tag = 'desktop-v' + v;
  const asset = name => ({name, state:'uploaded', size:data.length, digest:'sha256:' + hash(data),
    browser_download_url:'https://github.com/BoZhen/agent-hub-desktop/releases/download/' + tag + '/' + name});
  return { tag_name:tag, assets:[asset(filename(v)), asset('SHA256SUMS')] };
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-updates-'));
  t.after(() => fs.rmSync(directory, {recursive:true,force:true}));
  const state = { time:DAY*10, requests:[], notifications:[], releases:[release()], directory };
  state.create = () => new Updater({version:'0.1.0', directory, changed:()=>{}, notify:v=>state.notifications.push(v),
    now:()=>state.time, fetchImpl:async (url, opts) => {
      state.requests.push(url);
      if (url.startsWith('https://api.github.com/')) return Response.json(state.releases);
      return state.download(url,opts);
    }});
  state.u = state.create();
  return state;
}

test('selects the highest stable desktop package, skips drafts and unrelated releases', () => {
  const items = [release('0.1.9'),release('0.1.12'),{...release('1.0.0'),draft:true},
    {...release('1.1.0'),prerelease:true},{...release('4.0.0'),tag_name:'v4.0.0-beta'}, {tag_name:'v10.0.0', assets:[]}];
  assert.equal(findRelease(items,'0.1.0').candidate.version,'0.1.12');
  assert.equal(findRelease(items,'0.1.12').phase,'current');
  assert.equal(findRelease(items,'2.0.1').phase,'current');
  assert.equal(findRelease([],'0.1.0').phase,'unpublished');
  const fake=release();
  fake.assets[0].browser_download_url = 'https://example.org/untrusted.deb';
  assert.throws(() => findRelease([fake],'0.1.0'), /地址/);
});

test('automatic reminders persist, never fetch a package, and respect opt-out and manual checks', async t=>{
  const a=fixture(t);
  await a.u.check(true);
  assert.equal(a.u.state().phase,'available');
  assert.deepEqual(a.notifications,['0.1.1']);
  await a.create().check(true);
  assert.equal(a.requests.length,1);
  a.time+=DAY;
  await a.u.check(true);
  assert.equal(a.requests.length,2);
  assert.equal(a.notifications.length,1);
  a.time+=DAY;
  a.releases=[release('0.2.0')];
  await a.u.check(true);
  assert.deepEqual(a.notifications,['0.1.1','0.2.0']);
  a.u.setAuto(false);
  const later=a.create();
  a.time+=DAY;
  await later.check(true);
  assert.equal(a.requests.length,3);
  await later.check();
  assert.equal(a.requests.length,4);
  assert(a.requests.every(url=>url.startsWith('https://api.github.com/')));
});

test('distinguishes empty feeds from network failure',async t=>{
  const a=fixture(t);
  a.releases=[];
  await a.u.check();
  assert.equal(a.u.state().phase,'unpublished');
  a.u.fetchImpl=async()=>{throw new Error('fetch failed')};
  await a.u.check();
  assert.equal(a.u.state().phase,'error');
  assert.match(a.u.state().message,/网络/);
});

test('blocks redirect outside GitHub and corrupted downloads',async t=>{
  const a=fixture(t);
  await a.u.check();
  a.download=()=>Response.redirect('https://not-github.example/evil',302);
  await a.u.fetchPackage();
  assert.equal(a.requests.length,2);
  assert.match(a.u.state().message,/地址/);
  a.download=()=>new Response('damaged');
  await a.u.fetchPackage();
  assert.match(a.u.state().message,/SHA-256/);
  assert.equal(await a.u.verifiedFile(),null);
  assert.deepEqual(fs.readdirSync(path.join(a.directory,'updates')),[]);
});

test('cancelled downloads leave no partial file',async t=>{
  const a=fixture(t);
  await a.u.check();
  a.download=(_,opts)=>new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)));
  const pending=a.u.fetchPackage();
  while(a.requests.length<2) await new Promise(resolve=>setImmediate(resolve));
  a.u.cancel();
  await pending;
  assert.equal(a.u.state().phase,'available');
  assert.match(a.u.state().message,/已取消/);
  assert.equal(await a.u.verifiedFile(),null);
  assert.deepEqual(fs.readdirSync(path.join(a.directory,'updates')),[]);
});

function testDeb(folder, declared) {
  fs.mkdirSync(path.join(folder,'pkg/DEBIAN'),{recursive:true});
  fs.writeFileSync(path.join(folder,'pkg/DEBIAN/control'),
    'Package: agent-hub-desktop\nVersion: '+declared+'\nArchitecture: amd64\nMaintainer: Example <noreply@example.org>\nDescription: test\n');
  execFileSync('dpkg-deb',['-b',path.join(folder,'pkg'),path.join(folder,'test.deb')]);
  return fs.readFileSync(path.join(folder,'test.deb'));
}

test('digest or SHA256SUMS verifies a .deb, local changes invalidate it before install',async t=>{
  const a=fixture(t);
  const data=testDeb(a.directory,'0.1.1');
  a.releases=[release('0.1.1',data)];
  delete a.releases[0].assets[0].digest;
  a.download=url=>url.endsWith('SHA256SUMS') ? new Response(hash(data)+'  '+filename('0.1.1')+'\n') : new Response(data);
  await a.u.check();
  await a.u.fetchPackage();
  assert.equal(a.u.state().phase,'ready',a.u.state().message);
  const file=await a.u.verifiedFile();
  assert.deepEqual(fs.readFileSync(file),data);
  fs.writeFileSync(file,'corrupted');
  assert.equal(await a.u.verifiedFile(),null);
  const wrong=testDeb(a.directory,'0.1.2');
  a.releases=[release('0.1.1',wrong)];
  a.download=()=>new Response(wrong);
  await a.u.check();
  await a.u.fetchPackage();
  assert.equal(a.u.state().phase,'available');
  assert.match(a.u.state().message,/不匹配/);
});

test('macOS selects only the matching CPU and stable disk image in a mixed release',()=>{
  const item = release('0.1.4');
  function mac(arch) {
    const name='agent-hub-desktop-0.1.4-mac-'+arch+'.dmg';
    return {...item.assets[0], name, browser_download_url:'https://github.com/BoZhen/agent-hub-desktop/releases/download/desktop-v0.1.4/'+name};
  }
  item.assets.push(mac('arm64'));
  assert.equal(findRelease([item],'0.1.3','darwin','x64').phase,'unpublished');
  assert.equal(findRelease([item],'0.1.3','linux','x64').candidate.name,filename('0.1.4'));
  const selected=findRelease([item,release('0.1.5')],'0.1.3','darwin','arm64').candidate;
  assert.equal(selected.name,'agent-hub-desktop-0.1.4-mac-arm64.dmg');
  assert.equal(findRelease([item],'0.1.4','darwin','arm64').phase,'current');
  item.assets.at(-1).browser_download_url='https://example.com/fake.dmg';
  assert.throws(()=>findRelease([item],'0.1.3','darwin','arm64'),/地址/);
});

test('0.1.6 queries and displays the standalone repository and rejects mismatched assets',async t=>{
  const a=fixture(t);
  a.releases=[release('0.1.6')];
  await a.u.check();
  assert.deepEqual(a.requests, ['https://api.github.com/repos/BoZhen/agent-hub-desktop/releases?per_page=50']);
  assert.equal(a.u.state().repository,'BoZhen/agent-hub-desktop');
  assert.equal(a.u.state().version,'0.1.6');
  const item=release('0.1.6');
  item.tag_name='v0.1.6';
  for (const asset of item.assets) asset.browser_download_url=asset.browser_download_url.replace('/desktop-v','/v');
  assert.equal(findRelease([item],'0.1.5','linux','x64').candidate.version,'0.1.6');
  assert.equal(findRelease([item],'0.1.6','linux','x64').phase,'current');
  item.assets[0].browser_download_url=item.assets[0].browser_download_url.replace('agent-hub-desktop/','agent-hub/');
  assert.throws(()=>findRelease([item],'0.1.5','linux','x64'),/地址/);
});
