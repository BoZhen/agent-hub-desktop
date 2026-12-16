'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright-core');

// Export the project's vector mark at each Finder/Dock size. Do not scale
// up the low-resolution Electron window icon.
async function render(directory, logo) {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',chromiumSandbox:true});
  try {
    const page = await browser.newPage({viewport:{width:1024,height:1024}});
    await page.setContent(`<!doctype html><style>
      * { margin:0 }
      svg { position:absolute; top:9%; left:9%; width:82%; height:82%;
            filter:drop-shadow(0 1.45vw 1.45vw #04172a38) drop-shadow(0 .3vw .3vw #04172a20) }
      </style>${fs.readFileSync(logo,'utf8')}`);
    const entries = [];
    for (const [type,size] of Object.entries({ic10:1024,ic09:512,ic08:256,ic07:128,icp6:64,icp5:32,icp4:16})) {
      await page.setViewportSize({width:size,height:size});
      const png = await page.screenshot({omitBackground:true});
      const entry = Buffer.alloc(8);
      entry.write(type); entry.writeUInt32BE(png.length+8,4);
      entries.push(entry, png);
    }
    const header = Buffer.alloc(8);
    header.write('icns'); header.writeUInt32BE(entries.reduce((sum,item)=>sum+item.length,8),4);
    fs.writeFileSync(path.join(directory,'AgentHub.icns'),Buffer.concat([header,...entries]));
    await page.setViewportSize({width:760,height:560});
    await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <style>
      *{box-sizing:border-box;margin:0}
      body{width:760px;height:560px;background:linear-gradient(#f9fcff,#eef4fa);color:#17283c;
           font:16px/1.45 'Noto Sans CJK SC',system-ui,sans-serif;text-align:center}
      h1,p{position:absolute;width:100%;left:0}
      h1{top:27px;letter-spacing:-1px;font:700 33px/1.3 system-ui}
      .guide{top:81px;font-weight:600;font-size:18px}
      .en{font:14px/1.35 system-ui;color:#4c637b;top:112px}
      .arrow{position:absolute;left:328px;top:184px;width:104px;height:42px}
      .launch{top:320px;font-weight:550}
      .en.second{top:349px}
      footer{position:absolute;left:66px;right:66px;top:400px;border-top:1px solid #c6d4e0;padding:21px 0 0}
      footer strong{font-size:13px;color:#265577;letter-spacing:.6px}
      footer div{font-size:15px;line-height:1.7;margin-top:9px}
      footer small{font:13px/1.5 system-ui;color:#4c637b;display:block;margin-top:6px}
      </style>
      <h1>Agent Hub</h1>
      <p class="guide">把左侧的 Agent Hub 拖到右侧的“应用程序”文件夹</p>
      <p class="en">Drag Agent Hub into Applications to install.</p>
      <svg class="arrow" viewBox="0 0 104 42" fill="none" stroke="#2688c2" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21H97M80 4L97 21 80 38"/></svg>
      <p class="launch">拷贝完成后，推出磁盘映像，从“应用程序”打开 Agent Hub</p>
      <p class="en second">Eject the disk image, then open Agent Hub from Applications.</p>
      <footer><strong>首次打开　/　FIRST LAUNCH</strong>
      <div>此版本未经 Apple 公证。若系统阻止打开，请先确认安装包来源可信，<br>再到“系统设置 → 隐私与安全性”中选择“仍要打开”。</div>
      <small>If macOS blocks this unnotarized app, verify its source before using Open Anyway<br> in System Settings → Privacy &amp; Security.</small></footer>
      </html>`);
    await page.evaluate(()=>document.fonts.ready);
    if (await page.evaluate(()=>document.body.scrollWidth > 760 || document.body.scrollHeight > 560)) throw Error('DMG artwork overflow');
    await page.screenshot({path:path.join(directory,'background.png')});
  } finally {await browser.close();}
}
module.exports = {render};
