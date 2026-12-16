const $ = id => document.getElementById(id);
const names = { claude: 'Claude Code', codex: 'Codex', pi: 'pi', opencode: 'OpenCode', kimi: 'Kimi Code' };
async function update(action = 'list', tool) {
  const buttons = document.querySelectorAll('button:enabled');
  buttons.forEach(btn => { btn.disabled = true; });
  try {
    const data = await window.hubDesktop.tools(action, tool);
    if (data.error) throw new Error(data.error);
    $('tools').replaceChildren(...data.tools.map(row => {
      const line = document.createElement('div');
      const name = document.createElement('strong');
      const status = document.createElement('span');
      const btn = document.createElement('button');
      line.className = 'tool';
      name.textContent = names[row.tool];
      status.textContent = row.enabled ? '已接入' : row.installed ? '已安装' : '未检测到';
      status.className = row.enabled ? 'on' : row.installed ? 'ready' : '';
      btn.textContent = row.enabled ? '移除接入' : '启用接入';
      btn.disabled = !row.installed && !row.enabled;
      btn.title = row.file;
      btn.onclick = () => update(row.enabled ? 'remove' : 'install', row.tool);
      line.append(name, status, btn);
      return line;
    }));
    $('message').className = '';
    const reloadKey = navigator.platform.startsWith('Mac') ? '⌘R' : 'F5';
    $('message').textContent = '更改前会备份已有配置。请重新启动对应的 CLI 使设置生效，工作台按 ' + reloadKey + ' 刷新。';
  } catch (e) {
    $('message').textContent = e.message;
    $('message').className = 'error';
    buttons.forEach(btn => { btn.disabled = false; });
  } finally {
    $('refresh').disabled = false;
    $('done').disabled = false;
  }
}
$('refresh').onclick = () => update();
$('done').onclick = () => window.close();
document.addEventListener('keydown', e => { if (e.key === 'Escape') window.close(); });
update();
