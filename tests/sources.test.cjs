'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { allowed } = require('../packaging/sources.cjs');

test('source paths stay within the reviewed projects', () => {
  for (const file of ['.env','src/agent_hub/hub.db','src/agent_hub/../test.py',
    'src/agent_hub/.private/data.py','src/agent_hub/history.jsonl','src/agent_hub/connection.json',
    'scripts/test.js', 'session_snapshot/notes.md', '/tmp/external.py']) {
    assert.equal(allowed('hub',file), false, file);
  }
  assert.equal(allowed('terminal','static/keys.js'), true);
  assert.equal(allowed('files','pdfjs/build/pdf.mjs'), true);
  assert.equal(allowed('files','pdfjs/.env'), false);
  assert.equal(allowed('files','config.json'), false);
});

test('standalone staging excludes local extras and detects tampering and links', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'hub-stage-test-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const tool = path.join(temp,'packaging/sources.cjs');
  const upstream = path.join(temp,'backend/upstream');
  const stage = path.join(temp,'stage');
  fs.mkdirSync(path.dirname(tool));
  fs.copyFileSync(require.resolve('../packaging/sources.cjs'),tool);
  fs.cpSync(path.join(__dirname,'../backend/upstream'), upstream, {recursive:true});
  const pkg = path.join(upstream,'hub/src/agent_hub');
  fs.writeFileSync(path.join(pkg,'unexpected.py'),'local');
  fs.writeFileSync(path.join(pkg,'.env'),'private');
  execFileSync(process.execPath,[tool,'stage',stage]);
  assert.ok(fs.existsSync(path.join(stage,'agent_hub/main.py')));
  assert.ok(fs.existsSync(path.join(stage,'terminal/webterminald.py')));
  assert.ok(fs.existsSync(path.join(stage,'files/pdfjs/build/pdf.mjs')));
  assert.ok(!fs.existsSync(path.join(stage,'agent_hub/unexpected.py')));
  assert.ok(!fs.existsSync(path.join(stage,'agent_hub/.env')));
  const run = () => spawnSync(process.execPath,[tool,'verify'],{encoding:'utf8'});
  const entry = path.join(pkg,'main.py');
  fs.appendFileSync(entry,'# changed');
  assert.match(run().stderr,/hash mismatch/);
  fs.unlinkSync(entry);
  fs.symlinkSync('.env',entry);
  assert.match(run().stderr,/regular source file/);
});
