'use strict';

// Importing source is a separate maintainer operation. Normal builds only
// read the pinned files below, without Git or access to other checkouts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../backend/upstream');
const projects = {
  hub: ['src/agent_hub', 'scripts/pi-hub-extension.js', 'scripts/opencode-hub-plugin.js', 'LICENSE'],
  terminal: ['webterminald.py', 'static'],
  files: ['web_file_manager.py', 'pdfjs', 'mathjax', 'LICENSE'],
};
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const manifest = name => path.join(root, name + '.json');

function allowed(name, file) {
  if (!Object.hasOwn(projects, name) || !/^[a-zA-Z0-9_+./-]+$/.test(file) ||
      file.split('/').some(part => !part || part.startsWith('.'))) return false;
  if (projects[name].includes(file) && !['static', 'src/agent_hub', 'mathjax', 'pdfjs'].includes(file)) return true;
  if (name === 'hub') return /^src\/agent_hub\/.+\.(py|html|js|css|svg)$/.test(file);
  if (name === 'terminal') return /^static\/.+\.(html|css|js|woff2|txt)$/.test(file);
  return /^(pdfjs|mathjax)\/(?:.+\.(?:js|mjs|css|svg|html|json|md|bcmap|ftl|woff|ttf|pfb|gif)|(?:.*\/)?LICENSE(?:_FOXIT|_LIBERATION)?)$/.test(file);
}

function read(base, file) {
  const full = path.join(base, file);
  if (fs.realpathSync(full) !== full || !fs.lstatSync(full).isFile()) {
    throw new Error('Expected a regular source file: ' + file);
  }
  return fs.readFileSync(full);
}

function write(base, file, bytes) {
  const full = path.join(base, file);
  fs.mkdirSync(path.dirname(full), {recursive:true});
  fs.writeFileSync(full, bytes, {flag:'wx', mode:0o644});
}

function verify(name, dest) {
  const folder = path.join(root, name);
  const { files, commit } = JSON.parse(read(root, name + '.json'));
  if (!/^[0-9a-f]{40}$/.test(commit) || !Object.keys(files).length) throw new Error('Invalid manifest for ' + name);
  for (const [file, expected] of Object.entries(files)) {
    if (!allowed(name, file)) throw new Error('Unexpected source path: ' + file);
    const data = read(folder, file);
    if (digest(data) !== expected) throw new Error('Source hash mismatch: ' + name + '/' + file);
    if (dest) {
      const output = name === 'hub' ? file.replace(/^src\//, '') : name + '/' + file;
      write(dest, output, data);
    }
  }
  console.log(name + ' ' + commit.slice(0, 12) + ' · ' + Object.keys(files).length + ' files verified');
}

function sync(name, repository, revision) {
  if (!Object.hasOwn(projects, name) || !repository || !revision) {
    throw new Error('Usage: sync <hub|terminal|files> <checkout> <commit|--worktree>');
  }
  const base = fs.realpathSync(repository);
  const git = (...args) => execFileSync('git', ['-C',base,...args], {maxBuffer: 8 * 1024 * 1024});
  const working = revision === '--worktree';
  const commit = git('rev-parse','--verify','--end-of-options', (working ? 'HEAD' : revision) + '^{commit}').toString().trim();
  const listing = working ? git('ls-files','-z','--',...projects[name]) :
    git('ls-tree','-rz','--name-only',commit,'--',...projects[name]);
  const files = listing.toString().split('\0').filter(Boolean).sort();
  for (const required of projects[name]) {
    if (!files.some(f => f === required || f.startsWith(required + '/'))) throw new Error('Missing ' + required);
  }
  const output = path.join(root, name);
  fs.mkdirSync(root, {recursive:true});
  if (fs.existsSync(output)) {
    // Never replace locally edited or unrecorded source files on refresh.
    verify(name);
    const old = JSON.parse(read(root, name + '.json')).files;
    for (const f of fs.readdirSync(output, {recursive:true})) {
      if (!fs.lstatSync(path.join(output,f)).isDirectory() && !Object.hasOwn(old,f)) {
        throw new Error('Unrecorded file in destination: ' + f);
      }
    }
  }
  const tmp = fs.mkdtempSync(path.join(root, '.sync-'));
  const hashes = {};
  try {
    for (const file of files) {
      if (!allowed(name, file)) throw new Error('Review unexpected source path: ' + file);
      const data = working ? read(base, file) : git('show', commit + ':' + file);
      hashes[file] = digest(data);
      write(tmp, file, data);
    }
    const metadata = {commit, worktree:working, files:hashes};
    if (fs.existsSync(output)) fs.rmSync(output,{recursive:true});
    fs.renameSync(tmp, output);
    fs.writeFileSync(manifest(name), JSON.stringify(metadata,null,2) + '\n');
    verify(name);
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp,{recursive:true});
  }
}

if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'sync') sync(...args);
  else if (command === 'verify' || (command === 'stage' && args[0])) {
    for (const name of Object.keys(projects)) verify(name, command === 'stage' ? args[0] : null);
  } else throw new Error('Expected verify, stage <dest>, or sync <name> <checkout> <revision>');
}
module.exports = {allowed};
