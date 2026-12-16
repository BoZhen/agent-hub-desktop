/* Touch keys: a compact bar of terminal keys plus a full on-screen keyboard
   for phones and tablets. Modifiers are one-shot: tap Ctrl, then a key.
   Shown by default on touch devices; a strip button toggles it elsewhere. */
(function () {
  'use strict';

  const WT = window.WT;
  // keys=off: the embedding page brings its own controls (the Hub's phone
  // page has an Esc button); the phone's own keyboard still types here.
  if (new URLSearchParams(location.search).get('keys') === 'off') return;
  const term = WT.term;
  const $ = id => document.getElementById(id);
  const keysDiv = $('keys');
  const fullkbDiv = $('fullkb');
  const showKbBtn = $('showkb');
  const STORAGE = 'webterminalKeys'; // 'on' | 'off'; absent means follow the device
  const touchDevice = WT.coarse || navigator.maxTouchPoints > 0;

  let keysOn = (() => {
    let stored = null;
    try { stored = localStorage.getItem(STORAGE); } catch (_) { /* storage blocked */ }
    if (stored === 'on') return true;
    if (stored === 'off') return false;
    return touchDevice;
  })();
  let fullkbActive = false;
  let fullkbHidden = false;
  let symLayer = false;
  let capsLock = false;

  /* ---------------- one-shot modifiers ---------------- */
  const modState = {ctrl: false, alt: false, shift: false};
  function resetMods() {
    modState.ctrl = modState.alt = modState.shift = false;
    document.querySelectorAll('[data-mod]').forEach(b => b.classList.remove('held'));
  }
  function toggleMod(name) {
    modState[name] = !modState[name];
    document.querySelectorAll(`[data-mod="${name}"]`).forEach(b => b.classList.toggle('held', modState[name]));
  }
  function modsActive() { return modState.ctrl || modState.alt || modState.shift; }
  function withMods(ch) {
    if (modState.shift && ch === '\t') return '\x1b[Z';
    if (modState.shift && ch.length === 1 && ch >= 'a' && ch <= 'z') ch = ch.toUpperCase();
    if (modState.ctrl && ch.length === 1 && ch >= ' ' && ch <= '~') ch = String.fromCharCode(ch.toUpperCase().charCodeAt(0) & 0x1f);
    if (modState.alt) ch = '\x1b' + ch;
    return ch;
  }
  // Text typed on the phone's own keyboard also goes through the modifiers.
  WT.transformInput = data => {
    if (!modsActive()) return data;
    let out = '';
    for (const ch of data) out += withMods(ch);
    resetMods();
    return out;
  };
  function keyData(k) {
    return withMods((modState.shift && k.shifted) ? k.shifted : k.send);
  }

  /* ---------------- key elements ---------------- */
  function press(el) {
    el.classList.add('is-pressed');
    clearTimeout(el._pressTimer);
    el._pressTimer = setTimeout(() => el.classList.remove('is-pressed'), 120);
  }

  // Bind without stealing focus from the terminal.
  function bindBtn(el, fn, repeat) {
    if (repeat) {
      let timer = null;
      let iv = null;
      const start = () => { press(el); fn(); timer = setTimeout(() => { iv = setInterval(fn, 60); }, 400); };
      const stop = () => { clearTimeout(timer); clearInterval(iv); timer = iv = null; };
      el.addEventListener('touchstart', e => { e.preventDefault(); start(); }, {passive: false});
      el.addEventListener('touchend', e => { e.preventDefault(); stop(); });
      el.addEventListener('touchcancel', stop);
      el.addEventListener('mousedown', e => { e.preventDefault(); start(); });
      el.addEventListener('mouseup', stop);
      el.addEventListener('mouseleave', stop);
    } else {
      el.addEventListener('touchstart', e => e.preventDefault(), {passive: false});
      el.addEventListener('touchend', e => { e.preventDefault(); press(el); fn(); });
      el.addEventListener('mousedown', e => e.preventDefault());
      el.addEventListener('click', e => { e.preventDefault(); press(el); fn(); });
    }
  }

  function makeKey(k, className) {
    const btn = document.createElement('span');
    btn.className = className + (k.mod ? ' mod' : '') + (k.cls ? ' ' + k.cls : '');
    btn.setAttribute('role', 'button');
    if (k.icon) btn.innerHTML = `<svg class="i"><use href="#${k.icon}"/></svg>`;
    else btn.textContent = k.label;
    if (k.mod) btn.setAttribute('data-mod', k.mod);
    if (k.title) { btn.title = k.title; btn.setAttribute('aria-label', k.title); }
    bindBtn(btn, () => {
      if (k.action === 'toggle') { toggleFullKB(!fullkbActive); return; }
      if (k.action === 'hide') { hideFullKB(); return; }
      if (k.action === 'sym') { symLayer = !symLayer; buildFullKB(); return; }
      if (k.action === 'caps') { capsLock = !capsLock; buildFullKB(); return; }
      if (k.mod) { toggleMod(k.mod); return; }
      WT.send(keyData(k));
      resetMods();
      if (!fullkbActive) term.focus();
    }, k.repeat);
    return btn;
  }

  /* ---------------- compact bar ---------------- */
  // The bar keeps to keys the phone keyboard lacks. Modifiers live on the
  // full keyboard, where they pair with its own letter keys.
  const compactKeys = [
    {label: 'Esc', send: '\x1b', cls: 'esc'},
    {label: 'Tab', send: '\t'},
    {label: '↑', send: '\x1b[A', cls: 'arrow'},
    {label: '↓', send: '\x1b[B', cls: 'arrow'},
    {label: '←', send: '\x1b[D', cls: 'arrow', repeat: true},
    {label: '→', send: '\x1b[C', cls: 'arrow', repeat: true},
    {label: 'Home', send: '\x1b[H'},
    {label: 'End', send: '\x1b[F'},
    {label: 'Enter', send: '\r', cls: 'enter'},
    {label: 'C-c', send: '\x03'},
    {label: 'C-d', send: '\x04'},
  ];
  function buildCompact() {
    keysDiv.innerHTML = '';
    compactKeys.forEach(k => keysDiv.appendChild(makeKey(k, 'k')));
    keysDiv.appendChild(makeKey({icon: 'i-keyboard', action: 'toggle', cls: 'toggle', title: 'Full keyboard'}, 'k'));
  }

  /* ---------------- full keyboard ---------------- */
  const mainRows = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
    ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
  ];
  const symRows = [
    ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')'],
    ['`', '~', '-', '_', '=', '+', '[', ']', '{', '}'],
    ['\\', '|', ';', ':', '\'', '"'],
    ['/', '?', '<'],
  ];
  const cased = c => (capsLock && !symLayer && c >= 'a' && c <= 'z') ? c.toUpperCase() : c;
  const charKeys = row => row.map(c => ({label: cased(c), send: cased(c)}));

  function addRow(keys, extra = {}) {
    const row = document.createElement('div');
    row.className = 'kbrow';
    const items = [...(extra.before || []), ...keys, ...(extra.after || [])].map(k => makeKey(k, 'fk'));
    const mid = extra.splitAt != null ? extra.splitAt : Math.ceil(items.length / 2);
    items.forEach((el, i) => {
      row.appendChild(el);
      if (i === mid - 1) {
        const split = document.createElement('span');
        split.className = 'split';
        row.appendChild(split);
      }
    });
    fullkbDiv.appendChild(row);
  }

  function buildFullKB() {
    fullkbDiv.innerHTML = '';
    const rows = symLayer ? symRows : mainRows;
    addRow(charKeys(rows[0]), {
      before: [{label: 'Esc', send: '\x1b', cls: 'esc'}],
      after: [{label: '⌫', send: '\x7f', cls: 'wide del', repeat: true}],
    });
    addRow(charKeys(rows[1]), {
      before: [{label: 'Tab', send: '\t', shifted: '\x1b[Z'}],
      after: [{label: symLayer ? 'Main' : 'Sym', action: 'sym', cls: 'toggle'}],
    });
    addRow(charKeys(rows[2]), {
      before: [{label: 'Caps', action: 'caps', cls: capsLock ? 'mod held' : 'mod'}],
      after: [{label: '↵', send: '\r', cls: 'wide enter'}],
    });
    const row3after = symLayer
      ? [{label: 'Del', send: '\x1b[3~', cls: 'esc'}, {label: '>', send: '>'}, {label: '↑', send: '\x1b[A', cls: 'arrow'}, {label: ',', send: ','}, {label: '.', send: '.'}]
      : [{label: '↑', send: '\x1b[A', cls: 'arrow'}, {label: ',', send: ','}, {label: '.', send: '.'}];
    addRow(charKeys(rows[3]), {
      before: [{label: 'Shift', mod: 'shift'}],
      after: row3after,
      splitAt: symLayer ? 4 : undefined,
    });
    const bottom = document.createElement('div');
    bottom.className = 'kbrow';
    [{label: '▼', action: 'hide', cls: 'toggle', title: 'Hide keyboard'}, {label: 'Ctrl', mod: 'ctrl'}, {label: 'Alt', mod: 'alt'}]
      .forEach(k => bottom.appendChild(makeKey(k, 'fk')));
    bottom.appendChild(makeKey({label: '', send: ' ', cls: 'space', title: 'Space'}, 'fk'));
    [{label: '←', send: '\x1b[D', cls: 'arrow', repeat: true}, {label: '↓', send: '\x1b[B', cls: 'arrow'}, {label: '→', send: '\x1b[C', cls: 'arrow', repeat: true}, {icon: 'i-keyboard', action: 'toggle', cls: 'toggle', title: 'Compact keys'}]
      .forEach(k => bottom.appendChild(makeKey(k, 'fk')));
    fullkbDiv.appendChild(bottom);
  }

  /* The full keyboard replaces the phone's own keyboard, so the hidden
     textarea must stop asking for it. */
  function suppressPhoneKB(yes) {
    const ta = term.textarea;
    if (!ta) return;
    if (yes) {
      ta.setAttribute('inputmode', 'none');
      ta.setAttribute('readonly', '');
      ta.blur();
    } else {
      ta.removeAttribute('inputmode');
      ta.removeAttribute('readonly');
      term.focus();
    }
  }

  function fitAndScroll() {
    WT.keyboardSwitching = true;
    requestAnimationFrame(() => {
      WT.fit();
      setTimeout(() => { WT.keyboardSwitching = false; }, 500);
    });
  }

  function toggleFullKB(on) {
    fullkbActive = on;
    fullkbHidden = false;
    if (on) {
      buildFullKB();
      keysDiv.hidden = true;
      fullkbDiv.hidden = false;
      showKbBtn.hidden = true;
      suppressPhoneKB(true);
    } else {
      fullkbDiv.hidden = true;
      showKbBtn.hidden = true;
      keysDiv.hidden = !keysOn;
      suppressPhoneKB(false);
      resetMods();
    }
    fitAndScroll();
  }

  function hideFullKB() {
    fullkbHidden = true;
    fullkbDiv.hidden = true;
    showKbBtn.hidden = false;
    fitAndScroll();
  }
  bindBtn(showKbBtn, () => {
    fullkbHidden = false;
    showKbBtn.hidden = true;
    fullkbDiv.hidden = false;
    fitAndScroll();
  });

  function renderKeys() {
    if (!keysOn) {
      keysDiv.hidden = true;
      fullkbDiv.hidden = true;
      showKbBtn.hidden = true;
      if (fullkbActive) { fullkbActive = false; suppressPhoneKB(false); }
      resetMods();
    } else if (fullkbActive) {
      keysDiv.hidden = true;
      fullkbDiv.hidden = fullkbHidden;
      showKbBtn.hidden = !fullkbHidden;
    } else {
      keysDiv.hidden = false;
    }
    WT.setKeysPressed(keysOn);
    WT.fit();
  }

  WT.onToggleKeys = () => {
    keysOn = !keysOn;
    try { localStorage.setItem(STORAGE, keysOn ? 'on' : 'off'); } catch (_) { /* storage blocked */ }
    renderKeys();
    if (keysOn) term.focus();
  };

  WT.whenReady(() => {
    buildCompact();
    renderKeys();
  });
})();
