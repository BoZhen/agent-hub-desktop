'use strict';
// Test the same ANSI sequences Codex sends through tmux in both xterm renderers.
// No connection to a user's tmux or AI CLI is needed.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(process.argv[2]);

async function check(browser, renderer) {
  const page = await browser.newPage({ viewport: {width:600, height:240} });
  await page.setContent('<body style="margin:0"><main id="terminal"></main></body>');
  await page.addStyleTag({path:path.join(root,'vendor/xterm/xterm.min.css')});
  for (const script of ['themes.js','vendor/xterm/xterm.min.js','vendor/xterm/addon-webgl.min.js']) {
    await page.addScriptTag({path:path.join(root,script)});
  }
  const themes = await page.evaluate(async renderer => {
    const t = window.WebTerminalThemes;
    const term = window.t = new Terminal({cols:28, rows:4, fontSize:20, lineHeight:1.4, allowProposedApi:true,
      theme:t.xtermTheme('graphite'), minimumContrastRatio:t.minimumContrast('graphite')});
    term.open(document.querySelector('#terminal'));
    if (renderer === 'webgl') term.loadAddon(new WebglAddon.WebglAddon());
    await new Promise(done=>term.write([
      '\x1b[48;5;255m  Input  请输入  MMMMMM  \x1b[0m',
      '\x1b[48;2;245;245;245m\x1b[38;2;255;255;255m  RGB  MMMMMM  \x1b[0m',
      '\x1b[38;5;255m  Text  MMMMMM  \x1b[0m',
      '',
    ].join('\r\n'),done));
    return Object.keys(t.THEMES);
  }, renderer);
  assert.equal(themes.length,12);
  let min = Infinity;
  for (const id of [...themes,'graphite']) {
    const dark = await page.evaluate(async id => {
      const themes = window.WebTerminalThemes;
      window.t.options.theme = themes.xtermTheme(id);
      window.t.options.minimumContrastRatio = themes.minimumContrast(id);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return themes.THEMES[id].tone === 'dark';
    },id);
    const frame = await page.locator('.xterm-screen').screenshot({animations:'disabled'});
    const { background, ratios } = await page.evaluate(async b64 => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + b64;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      const {width,height} = canvas;
      const pixels = ctx.getImageData(0,0,width,height).data;
      function luminance(p) {
        const linear = i => {
          const x = pixels[p+i]/255;
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        };
        return linear(0)*0.2126+linear(1)*0.7152+linear(2)*0.0722;
      }
      const ratios = [];
      for(let row=0;row<3;row++){
        const start = Math.floor(height*row/4);
        const end = Math.floor(height*(row+1)/4);
        const bg = luminance((start*width+2)*4);
        let best = 1;
        for(let y=start+2;y<end-2;y++) for(let x=3;x<width*.45;x++) {
          const l=luminance((y*width+x)*4);
          best=Math.max(best,(Math.max(l,bg)+0.05)/(Math.min(l,bg)+0.05));
        }
        ratios.push(best);
      }
      return {background:luminance(8),ratios};
    },frame.toString('base64'));
    assert.equal(background < .2, dark, renderer + ' ' + id + ' prompt background');
    // Pixel coverage and rounding introduce a small tolerance in screenshots.
    assert(ratios.every(ratio=>ratio>4.25),renderer+' '+id+' contrast '+ratios.join(', '));
    min=Math.min(min,...ratios);
  }
  console.log('PASS',renderer, '12 themes + live switch back to Graphite, minimum measured ratio', min.toFixed(2));
  await page.close();
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',chromiumSandbox:true});
  try {
    for(const renderer of ['dom','webgl']) await check(browser,renderer);
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
