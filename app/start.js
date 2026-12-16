const params = new URLSearchParams(location.search);
const error = params.get('error');
if (params.get('url')) document.querySelector('#status').textContent = '正在连接 ' + params.get('url') + '…';
if (error) {
  document.querySelector('h1').textContent = '工作台暂时无法连接';
  document.querySelector('#status').textContent = error;
  document.querySelector('#pending').hidden = true;
  document.querySelector('#server').hidden = false;
  document.querySelector('#retry').hidden = false;
}
