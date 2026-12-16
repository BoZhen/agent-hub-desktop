document.querySelector('#origin').textContent = new URLSearchParams(location.search).get('origin');
document.querySelector('#cancel').onclick = () => window.close();
document.querySelector('form').onsubmit = e => {
  e.preventDefault();
  window.hubDesktop.login(document.querySelector('#user').value, document.querySelector('#pass').value);
};
