'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const server = require('../app/server.cjs');
const { privateOrigin } = require('../app/backend.cjs');

test('a pasted server address identifies exactly one origin', () => {
  assert.equal(server.address(' 10.1.2.3:7800/ '), 'http://10.1.2.3:7800');
  assert.equal(server.address('https://Hub.Example:443/'), 'https://hub.example');
  for (const input of [null, '', 'http://', 'file:///tmp/test', 'ws://example.org', 'javascript:alert(1)',
    'https://user:pass@host', 'http://@host', 'hub:7800/login', 'host#test', 'host?token=abc',
    'http://host/..', 'http://host\\whatever', 'host:70000', 'host:0', 'host\n:7800']) {
    assert.throws(() => server.address(input), /地址/);
  }
});

test('WebSockets and companions only match the chosen host, scheme and ports', () => {
  const origins = server.trustedOrigins({external:true, hub:'http://10.1.2.3:7800'});
  for (const url of ['ws://10.1.2.3:7800/ws','ws://10.1.2.3:7700/ws', 'http://10.1.2.3:7701/?open=x']) {
    assert.ok(origins.has(server.serviceOrigin(url)));
  }
  for (const url of ['ws://127.0.0.1:7800/ws', 'http://10.1.2.3:7801', 'http://10.1.2.3.evil:7800',
    'http://name@10.1.2.3:7701', 'file:///etc/hosts', 'https://10.1.2.3:7800']) {
    assert.ok(!origins.has(server.serviceOrigin(url)));
  }
  assert.equal(server.serviceOrigin('wss://hub.example/ws'), 'https://hub.example');
  assert.deepEqual([...server.trustedOrigins({headers:{'http://127.0.0.1:35105':'auth'}})], ['http://127.0.0.1:35105']);
});

test('the private process handshake still only accepts loopback listeners', () => {
  assert.ok(privateOrigin('http://127.0.0.1:35271'));
  for (const origin of ['http://10.1.2.3:7800', 'http://127.0.0.1:7800/path', 'http://a@127.0.0.1:7800',
    'ws://127.0.0.1:7800', 'https://127.0.0.1:7800', 'http://127.0.0.1']) assert.ok(!privateOrigin(origin));
});

test('settings remember the last remote origin and isolate browser partitions', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-server-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'connection.json');
  const local = server.read(file);
  assert.deepEqual(local, {mode:'local', url:''});
  server.save(file, {mode:'remote', url:'node.example:7800/', ignored:'ignored'});
  const remote = server.read(file);
  assert.deepEqual(remote, {mode:'remote', url:'http://node.example:7800'});
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('ignored'));
  assert.notEqual(server.partition(remote), server.partition(local));
  assert.notEqual(server.partition(remote), server.partition({...remote,url:'node.example:7801'}));
  assert.throws(() => server.save(file, {mode:'remote',url:'http://foo:bar@host'}));
  assert.deepEqual(server.read(file), remote);
  server.save(file, {...remote, mode:'local'});
  assert.equal(server.read(file).url, remote.url);
  fs.writeFileSync(file,'{"mode":"remote"}');
  assert.throws(() => server.read(file), /设置/);
});

test('discovery rejects redirects and incompatible services and sends no credentials', async t => {
  let status = 200, valid = true, requests = 0;
  const httpd = http.createServer((req,res) => {
    requests++;
    assert.equal(req.url, '/openapi.json');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    res.writeHead(status, {'content-type':'application/json', location:'/redirect'});
    res.end(JSON.stringify({ info:{title:'Agent Hub'}, paths:valid ?
      {'/api/sessions':{get:{}},'/api/tmux/new':{post:{}}} : {} }));
  });
  httpd.listen(0, '127.0.0.1');
  await once(httpd,'listening');
  t.after(() => httpd.close());
  const hub = 'http://127.0.0.1:' + httpd.address().port;
  assert.deepEqual(await server.probe(hub), {hub, headers:{},external:true});
  valid = false;
  await assert.rejects(server.probe(hub), /未检测到/);
  status = 401;
  await assert.rejects(server.probe(hub), /401/);
  status = 302;
  await assert.rejects(server.probe(hub), /无法连接/);
  assert.equal(requests, 4);
});
