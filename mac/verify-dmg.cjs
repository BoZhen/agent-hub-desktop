'use strict';
// Round-trip the release on Linux, including its Finder layout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {APP_NAME, linuxLayoutMetadata, layoutPython} = require('./mac-dmg.cjs');
const tools = process.env.MAC_TOOLS || path.join(os.homedir(),'.cache/codex-console-desktop/mac-tools');
const tool = (k,rel) => process.env[k] || path.join(tools,'libdmg-hfsplus/build',rel);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'agent-hub-dmg-'));
const disk=path.join(tmp,'dmg.hfs');
const root=path.join(tmp,'volume');
const app=path.join(root,APP_NAME+'.app');
function run(cmd,args){
  const r=execFileSync(cmd,args,{encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
  return r.trim();
}
try {
  const dmg=path.resolve(process.argv[2]);
  fs.mkdirSync(root);
  run('7z',['t','-bd',dmg]);
  run(tool('DMG_TOOL','dmg/dmg'),['extract',dmg,disk]);
  run(tool('HFSPLUS_TOOL','hfs/hfsplus'),[disk,'extractall','/',root]);
  assert.equal(fs.readlinkSync(path.join(root,'Applications')),'/Applications');
  const meta = linuxLayoutMetadata(disk,tmp);
  console.log(layoutPython([path.join(__dirname,'mac-layout-check.py'),root,JSON.stringify(meta)]));
  const python = process.env.DMG_PYTHON || 'python';
  console.log(run(python,[path.join(__dirname,'check-bundle.py'),app,'--signed']));
  console.log(run(python,[path.join(__dirname,'mac-signatures.py'),app]));
  console.log('PASS: disk image CRC, Applications link and binary and resource hashes');
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
