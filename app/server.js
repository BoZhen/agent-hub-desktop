'use strict';
const params = new URLSearchParams(location.search);
const form = document.querySelector('form');
const remote = document.querySelector('#remote');
const url = document.querySelector('#url');
const message = document.querySelector('#message');
const connect = document.querySelector('#connect');
document.querySelector('#current').textContent = '当前 · ' + params.get('current');
document.querySelector(params.get('mode') === 'remote' ? '#remote' : '#local').checked = true;
url.value = params.get('url') || '';

function showMode() {
  message.textContent = '';
  document.querySelector('#hint').textContent = remote.checked
    ? '会话、终端和文件都来自远程电脑。仅在 Nebula 等可信专用网络中使用 HTTP。下次启动会自动连接此地址。'
    : '优先连接这台电脑已有的 Agent Hub，找不到时启动内置服务。切换工作台会断开当前窗口，保留 tmux 会话。';
}
showMode();
form.querySelector('fieldset').onchange = () => {
  showMode();
  if (remote.checked) url.select();
};
url.oninput = () => { remote.checked = true; showMode(); };
document.querySelector('#cancel').onclick = () => window.close();
document.onkeydown = e => { if (e.key === 'Escape') window.close(); };
form.onsubmit = async event => {
  event.preventDefault();
  if (connect.disabled) return;
  const selection = remote.checked ? {mode:'remote', url:url.value} : {mode:'local', url:params.get('url')};
  for (const input of form.querySelectorAll('input, #connect')) input.disabled = true;
  message.className = '';
  message.textContent = remote.checked ? '正在验证远程工作台…' : '正在切换工作台…';
  const error = await window.hubDesktop.server(selection).catch(() => '连接失败，请重试。');
  if (error) {
    for (const input of form.querySelectorAll('input, #connect')) input.disabled = false;
    message.className = 'error';
    message.textContent = error;
    url.focus();
  }
};
