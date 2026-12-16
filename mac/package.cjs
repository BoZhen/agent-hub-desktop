'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {packager} = require('@electron/packager');
const {render} = require('./artwork.cjs');
const {createMacDmg} = require('./mac-dmg.cjs');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const version = require('../app/package.json').version;
const [work, electronZipDir] = process.argv.slice(2);
const name = 'Agent Hub';
const arch = 'arm64';

async function main() {
  await render(work, path.join(root,'backend/upstream/hub/src/agent_hub/web/static/icon.svg'));
  const [folder] = await packager({
    dir:path.join(work,'app'), platform:'darwin', arch, electronVersion:'44.9.3', electronZipDir,
    out:path.join(work,'package'), overwrite:true, asar:false, prune:false,
    name, executableName:name, appBundleId:'io.github.BoZhen.AgentHub',
    appCategoryType:'public.app-category.developer-tools', appVersion:version,
    icon:path.join(work,'AgentHub.icns'),
    extendInfo:{ LSMinimumSystemVersion:'13.0', NSHighResolutionCapable:true,
      NSLocalNetworkUsageDescription:'Agent Hub connects to the server you choose for sessions, terminals and files.',
      NSDocumentsFolderUsageDescription:'Agent Hub opens the project folders and files you select.',
      NSDesktopFolderUsageDescription:'Agent Hub can use projects on your Desktop.',
      NSDownloadsFolderUsageDescription:'Agent Hub can open files you select in Downloads.' },
  });
  const app = path.join(folder, name + '.app');
  const resources = path.join(app,'Contents/Resources');
  fs.renameSync(path.join(work,'backend'),path.join(resources,'backend'));
  fs.copyFileSync(path.join(root,'LICENSE'),path.join(resources,'LICENSE.agent-hub'));
  fs.copyFileSync(path.join(__dirname,'LICENSE.codex-console-desktop'),path.join(resources,'LICENSE.dmg-tools'));
  for (const file of ['LICENSE','LICENSES.chromium.html']) {
    if (fs.existsSync(path.join(folder,file))) fs.copyFileSync(path.join(folder,file),path.join(resources,file));
  }
  const python=process.env.DMG_PYTHON || 'python';
  const audit=(signed)=>execFileSync(python,[path.join(__dirname,'check-bundle.py'),app,...(signed?['--signed']:[])],{stdio:'inherit'});
  audit(false);
  console.log('Signing Agent Hub and building HFS+ DMG');
  const dmg=createMacDmg(folder, arch, version, path.join(work,'background.png'));
  audit(true);
  const out=path.resolve(__dirname,'../dist');
  const dest=path.join(out,path.basename(dmg));
  fs.renameSync(dmg,dest);
  fs.copyFileSync(path.join(work,'background.png'),path.join(out,'mac-installer-background.png'));
  console.log(dest);
}
main().catch(e=>{console.error(e.stack || e);process.exitCode=1;});
