'use strict';
const $ = id => document.getElementById(id);
const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';
function render(s) {
  if (!s) return;
  const busy = ['checking', 'downloading'].includes(s.phase);
  const states = {
    idle: ['检查更新', '可以随时手动检查新版本。'],
    checking: ['正在检查更新…', '正在查询 GitHub 上发布的桌面版。'],
    current: ['已是最新版本', '没有更新的稳定版安装包。'],
    unpublished: ['暂未发布桌面安装包', '发布适用于 ' + s.platform + ' 的安装包后，这里会显示可用更新。'],
    error: ['检查更新失败', '应用仍可正常使用。'],
    available: ['发现新版本 ' + s.version, s.platform + '  ·  ' + mb(s.size) + '。仅在你点击后开始下载，下载完成后由你决定何时安装。'],
    downloading: ['正在下载安装包', mb(s.received) + ' / ' + mb(s.size) + '，下载后将校验 SHA-256。'],
    ready: ['版本 ' + s.version + ' 已校验', s.mac ? '打开磁盘映像后，按 ⌘Q 退出 Agent Hub，再将新版拖入“应用程序”替换旧版。' : '打开系统安装器后还需要确认安装。安装完成后请退出并重新启动 Agent Hub。'],
  };
  const [title, text] = states[s.phase];
  $('phase').textContent = title;
  $('detail').textContent = text;
  $('feedback').textContent = s.message;
  $('version').textContent = '当前版本 ' + s.current + '  ·  ' + s.platform;
  $('install').textContent = s.mac ? '打开磁盘映像' : '打开系统安装器';
  $('timestamp').textContent = 'GitHub · BoZhen/agent-hub' + (s.checked ? '  ·  上次检查 ' + new Date(s.checked).toLocaleString('zh-CN') : '');
  $('auto').checked = s.auto;
  $('progress').hidden = s.phase !== 'downloading';
  $('progress').max = s.size || 1;
  $('progress').value = s.received;
  $('check').disabled = busy;
  $('cancel').hidden = s.phase !== 'downloading';
  $('download').hidden = s.phase !== 'available';
  $('install').hidden = $('reveal').hidden = s.phase !== 'ready';
  $('close').textContent = s.phase === 'downloading' ? '后台下载' : '关闭';
}
async function action(name, value) {
  try { render(await window.hubDesktop.update(name, value)); }
  catch { $('feedback').textContent = '操作失败，请稍后重试。'; }
}
for (const name of ['check', 'download', 'cancel', 'reveal', 'install']) $(name).onclick = () => action(name);
$('auto').onchange = () => action('auto', $('auto').checked);
$('close').onclick = () => window.close();
document.addEventListener('keydown', e => { if (e.key === 'Escape') window.close(); });
window.hubDesktop.onUpdate(render);
action('state');
