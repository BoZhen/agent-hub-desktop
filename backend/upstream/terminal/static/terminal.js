/* Web Terminal front-end: connection, terminal, status strip, theme picker
   and find. keys.js layers the touch keyboard on the WT object exported at
   the bottom of this file. */
(function () {
  'use strict';

  const Themes = window.WebTerminalThemes;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const embedMode = params.get('embed') === '1';
  const parentOrigin = (() => {
    try { return params.get('parent_origin') ? new URL(params.get('parent_origin')).origin : null; }
    catch (_) { return null; }
  })();
  const sessionLabel = params.get('attach') || params.get('name') || '';
  // Named and attached tmux sessions outlive a dropped socket, so they are
  // worth reconnecting to. Anonymous sessions are killed server-side on close.
  const reconnectable = params.has('attach') || params.has('name');

  document.body.classList.toggle('embed', embedMode);
  if (sessionLabel) document.title = sessionLabel;
  if (!embedMode) {
    $('strip').hidden = false;
    $('strip-session').textContent = sessionLabel || 'Terminal';
  }

  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const compactViewport = coarse && window.innerWidth < 500;
  let currentTheme = Themes.initial(params);
  let parentVisible = true;

  /* ---------------------------------------------------------------- */
  /* Terminal                                                          */
  /* ---------------------------------------------------------------- */
  const term = new Terminal({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--wt-mono').trim() || 'monospace',
    fontSize: compactViewport ? 12 : 14,
    lineHeight: 1.2,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10000,
    overviewRulerWidth: 0,
    theme: Themes.xtermTheme(currentTheme),
    minimumContrastRatio: Themes.minimumContrast(currentTheme),
    // Hyperlinks a program sends (OSC 8); Claude Code sends file:// ones.
    linkHandler: {activate: (event, uri) => openUri(uri), allowNonHttpProtocols: true},
  });
  const fitAddon = new FitAddon.FitAddon();
  const searchAddon = new SearchAddon.SearchAddon();
  let readyCallbacks = [];

  function emitParent(type, detail = {}) {
    if (window.parent !== window && parentOrigin) {
      window.parent.postMessage({source: 'web-terminal', type: 'webterminal:' + type, session: sessionLabel || null, ...detail}, parentOrigin);
    }
  }

  /* ---------------------------------------------------------------- */
  /* File links                                                        */
  /* ---------------------------------------------------------------- */
  /* File paths in the text (/a/b, ~/a) and file:// hyperlinks open the file.
     Embedded in Agent Hub, the Hub shows it in its preview panel; on its own
     the terminal opens it in web-file-manager in a new tab (?webfm= gives
     its address; default this host on port 7701, the file manager's own). */
  const PATH_RE = /(?<![\w./~-])~?\/[^\s'"`<>|]+/g;
  const PATH_TRAIL = /[.,;:!?)\]}>'"，。；：、！？）》」』]+$/u;

  function openFile(path) {
    if (embedMode && parentOrigin) emitParent('open-file', {path});
    else window.open(webfmUrl(path), '_blank', 'noopener');
  }

  function webfmUrl(path) {
    const base = (params.get('webfm') || `${location.protocol}//${location.hostname}:7701`).replace(/\/+$/, '');
    return `${base}/?open=${encodeURIComponent(path)}`;
  }

  function openUri(uri) {
    if (/^file:/i.test(uri)) {
      try { openFile(decodeURIComponent(new URL(uri).pathname)); } catch (_) { /* not a URL */ }
    } else if (/^https?:/i.test(uri)) {
      window.open(uri, '_blank', 'noopener');
    }
  }

  /* A path worth a link: under home (~/a) or at least two levels deep
     (/a/b), so text such as "/m" or "and/or" stays text. Trailing
     punctuation and a :line suffix are not part of it. */
  function cleanPath(raw) {
    const path = raw.replace(PATH_TRAIL, '').replace(/:\d+(?::\d+)?$/, '');
    if (path.startsWith('~/')) return path.length > 2 ? path : null;
    return /^\/[^/]+\/[^/]/.test(path) ? path : null;
  }

  /* The text of the wrapped line that holds buffer row y, with the cell of
     every character (wide characters take two cells). */
  function logicalLine(y) {
    const buffer = term.buffer.active;
    let start = y;
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
    let text = '';
    const cells = [];
    for (let row = start; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      if (!line || (row > start && !line.isWrapped)) break;
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || ' ';
        for (let i = 0; i < chars.length; i++) {
          text += chars[i];
          cells.push({x, y: row, width: cell.getWidth()});
        }
      }
    }
    return {text, cells};
  }

  const fileLinks = {
    provideLinks(lineNumber, callback) {
      const row = lineNumber - 1;
      const {text, cells} = logicalLine(row);
      const links = [];
      for (const match of text.matchAll(PATH_RE)) {
        const path = cleanPath(match[0]);
        if (!path) continue;
        const first = cells[match.index];
        const last = cells[match.index + path.length - 1];
        if (!first || !last || first.y > row || last.y < row) continue;
        links.push({
          range: {start: {x: first.x + 1, y: first.y + 1}, end: {x: last.x + last.width, y: last.y + 1}},
          text: path,
          decorations: {underline: true, pointerCursor: true},
          activate: () => openFile(path),
        });
      }
      callback(links.length ? links : undefined);
    },
  };

  /* xterm measures the cell size once when it opens. Waiting for the web
     font keeps the grid aligned; the 1.5 s cap means a missing font never
     blocks the terminal. */
  function fontsReady() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    const loads = [document.fonts.load('400 14px "JetBrains Mono"'), document.fonts.load('700 14px "JetBrains Mono"')];
    return Promise.race([Promise.all(loads), new Promise(resolve => setTimeout(resolve, 1500))]).catch(() => {});
  }

  /* Copies a program sends with OSC 52. tmux forwards them (load-buffer -w,
     copy mode) with an empty selection name, which the addon's own provider
     drops, as it writes only for "c". A browser has a single clipboard, so an
     empty name writes to it as "c" does. Reads stay limited to "c". */
  const osc52Clipboard = {
    readText: sel => (sel === 'c' && navigator.clipboard) ? navigator.clipboard.readText() : Promise.resolve(''),
    writeText: (sel, text) => ((sel === 'c' || sel === '') && navigator.clipboard)
      ? navigator.clipboard.writeText(text) : Promise.resolve(),
  };

  function boot() {
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon.WebLinksAddon());
    term.registerLinkProvider(fileLinks);
    term.loadAddon(searchAddon);
    try { term.loadAddon(new ClipboardAddon.ClipboardAddon(undefined, osc52Clipboard)); } catch (_) { /* optional */ }
    try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; } catch (_) { /* optional */ }
    term.open($('terminal'));
    // ?renderer=dom keeps the DOM renderer, which helps when a device's
    // WebGL misbehaves.
    if (params.get('renderer') !== 'dom') {
      try {
        const webgl = new WebglAddon.WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch (_) {
        console.warn('WebGL renderer unavailable, using the DOM renderer');
      }
    }
    fitAddon.fit();
    term.textarea.addEventListener('focus', () => emitParent('focus'));
    new ResizeObserver(debouncedFit).observe($('terminal-host'));
    window.addEventListener('resize', debouncedFit);
    installTouchScroll();
    installViewportSync();
    connect();
    const callbacks = readyCallbacks;
    readyCallbacks = null;
    callbacks.forEach(fn => fn());
    emitParent('ready', {theme: currentTheme, embed: embedMode});
  }

  function sendResize() {
    if (ws && ws.readyState === WebSocket.OPEN && !document.hidden && parentVisible) {
      ws.send(JSON.stringify({type: 'resize', cols: term.cols, rows: term.rows}));
    }
  }
  term.onResize(sendResize);

  let fitTimer = 0;
  function debouncedFit() {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      if (!term.element) return;
      // A hidden iframe measures 0×0; fitting to that would shrink the
      // terminal to one cell and reflow the buffer for nothing.
      const box = $('terminal-host').getBoundingClientRect();
      if (box.width < 40 || box.height < 24) return;
      fitAddon.fit();
      sendResize();
      if (WT.keyboardSwitching) term.scrollToBottom();
    }, 50);
  }

  /* ---------------------------------------------------------------- */
  /* Connection with bounded exponential backoff                       */
  /* ---------------------------------------------------------------- */
  let ws = null;
  let connectedOnce = false;
  let attempt = 0;
  let reconnectTimer = 0;
  let countdownTimer = 0;
  let closedForGood = false;
  let connState = 'connecting';
  const PERMANENT = {4400: 'Invalid session name', 4401: 'Sign-in required', 4404: 'Session not found'};

  function copyParams(target, keys) {
    keys.forEach(k => { if (params.has(k)) target.set(k, params.get(k)); });
  }

  function wsUrl(first) {
    const q = new URLSearchParams();
    if (params.has('attach')) {
      q.set('attach', params.get('attach'));
    } else if (params.has('name')) {
      // cwd and cmd only apply when the session is created. On a reconnect
      // the session already exists, so attach to it instead.
      if (first) { q.set('name', params.get('name')); copyParams(q, ['cwd', 'cmd']); }
      else q.set('attach', params.get('name'));
    } else if (first) {
      copyParams(q, ['cwd', 'cmd']);
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const s = q.toString();
    return `${proto}//${location.host}/ws${s ? '?' + s : ''}`;
  }

  function setConn(state, label) {
    connState = state;
    $('conn-dot').dataset.state = state;
    $('conn-label').textContent = label;
    const conn = $('strip-conn');
    conn.dataset.clickable = state === 'reconnecting' ? '1' : '0';
    conn.title = state === 'reconnecting' ? 'Reconnect now' : '';
  }

  function connect() {
    clearTimeout(reconnectTimer);
    clearInterval(countdownTimer);
    const first = !connectedOnce;
    setConn(first ? 'connecting' : 'reconnecting', first ? 'Connecting' : 'Reconnecting');
    const socket = new WebSocket(wsUrl(first));
    socket.binaryType = 'arraybuffer';
    ws = socket;
    socket.onopen = () => {
      if (ws !== socket) return;
      // tmux repaints the whole screen on attach. Start from an empty grid
      // so the previous screen does not linger above the new one.
      if (connectedOnce) term.reset();
      connectedOnce = true;
      attempt = 0;
      sendResize();
      term.focus();
      setConn('connected', 'Connected');
      emitParent('connected', {theme: currentTheme});
    };
    socket.onmessage = e => {
      term.write(e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data);
    };
    socket.onclose = e => {
      if (ws !== socket) return;
      ws = null;
      emitParent('disconnected', {code: e.code});
      if (PERMANENT[e.code]) { closedForGood = true; setConn('disconnected', PERMANENT[e.code]); return; }
      if (!reconnectable) { closedForGood = true; setConn('disconnected', 'Disconnected'); return; }
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    attempt += 1;
    const base = Math.min(30000, 1000 * Math.pow(2, attempt - 1));
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    let remaining = Math.max(1, Math.round(delay / 1000));
    setConn('reconnecting', `Reconnecting in ${remaining}s`);
    emitParent('reconnecting', {attempt, delay});
    countdownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) setConn('reconnecting', `Reconnecting in ${remaining}s`);
    }, 1000);
    reconnectTimer = setTimeout(connect, delay);
  }

  function reconnectNow() {
    if (ws || closedForGood || !reconnectable) return;
    connect();
  }
  $('strip-conn').addEventListener('click', reconnectNow);
  window.addEventListener('online', reconnectNow);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    reconnectNow();
    if (parentVisible) { debouncedFit(); setTimeout(sendResize, 80); }
  });

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */
  function send(data) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(data);
  }
  term.onData(data => send(WT.transformInput(data)));
  term.attachCustomKeyEventHandler(ev => {
    if (ev.type !== 'keydown') return true;
    if (ev.ctrlKey && ev.shiftKey && ev.code === 'KeyF') { openSearch(); return false; }
    if (ev.ctrlKey && ev.shiftKey && ev.code === 'KeyC' && term.hasSelection()) {
      if (navigator.clipboard) navigator.clipboard.writeText(term.getSelection()).catch(() => {});
      return false;
    }
    return true;
  });

  /* Messages from the embedding page. Only theme, visibility and focus are
     accepted; terminal input never arrives this way. */
  window.addEventListener('message', event => {
    if (!parentOrigin || event.origin !== parentOrigin || event.source !== window.parent) return;
    const msg = event.data || {};
    if (msg.type === 'agent-hub:set-theme') applyTheme(msg.theme, false);
    if (msg.type === 'agent-hub:visibility') {
      parentVisible = !!msg.visible;
      if (parentVisible) { debouncedFit(); setTimeout(sendResize, 80); reconnectNow(); }
    }
    if (msg.type === 'agent-hub:focus') term.focus();
  });

  /* ---------------------------------------------------------------- */
  /* Theme                                                             */
  /* ---------------------------------------------------------------- */
  function applyTheme(id, persist) {
    if (!Themes.isTheme(id)) return;
    currentTheme = id;
    Themes.applyCss(id);
    term.options.theme = Themes.xtermTheme(id);
    term.options.minimumContrastRatio = Themes.minimumContrast(id);
    reportColours();
    if (persist) Themes.persist(id);
    $('theme-label').textContent = Themes.THEMES[id].name;
    $('theme-panel').querySelectorAll('.menu-item').forEach(b => b.setAttribute('aria-checked', String(b.dataset.theme === id)));
  }

  /* Tell tmux the theme's colours in the form of an answer to a colour
     query (OSC 10/11). tmux asks a terminal for them only when it attaches,
     and answers programs in its panes from what it learned, so after a theme
     change a program that asks (opencode, a restarted Codex) would get the
     old colours. Before the socket is open this sends nothing; tmux asks
     when it attaches. */
  function oscColour(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? `rgb:${m[1]}${m[1]}/${m[2]}${m[2]}/${m[3]}${m[3]}` : null;
  }
  function reportColours() {
    const theme = term.options.theme || {};
    const fg = oscColour(theme.foreground);
    const bg = oscColour(theme.background);
    if (fg && bg) send(`\x1b]10;${fg}\x1b\\\x1b]11;${bg}\x1b\\`);
  }

  function buildThemePanel() {
    const panel = $('theme-panel');
    panel.innerHTML = '';
    [['dark', 'Dark'], ['light', 'Light']].forEach(([tone, title]) => {
      const head = document.createElement('div');
      head.className = 'popover-title';
      head.textContent = title;
      panel.appendChild(head);
      Themes.IDS.filter(id => Themes.THEMES[id].tone === tone).forEach(id => {
        const t = Themes.THEMES[id];
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'menu-item';
        item.setAttribute('role', 'menuitemradio');
        item.dataset.theme = id;
        item.setAttribute('aria-checked', String(id === currentTheme));
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = t.css[0];
        [t.css[7], t.ansi[2], t.ansi[3]].forEach(c => {
          const bar = document.createElement('i');
          bar.style.background = c;
          swatch.appendChild(bar);
        });
        item.appendChild(swatch);
        item.appendChild(document.createTextNode(t.name));
        item.addEventListener('click', () => { applyTheme(id, true); toggleThemePanel(false); term.focus(); });
        panel.appendChild(item);
      });
    });
  }

  function toggleThemePanel(open) {
    const panel = $('theme-panel');
    const show = open === undefined ? panel.hidden : open;
    panel.hidden = !show;
    $('btn-theme').setAttribute('aria-expanded', String(show));
    if (show) panel.querySelector('[aria-checked="true"]')?.focus();
  }

  if (!embedMode) {
    buildThemePanel();
    $('theme-label').textContent = Themes.THEMES[currentTheme].name;
    $('btn-theme').addEventListener('click', () => toggleThemePanel());
    document.addEventListener('click', e => {
      if (!$('theme-panel').hidden && !e.target.closest('.popover-host')) toggleThemePanel(false);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('theme-panel').hidden) { toggleThemePanel(false); term.focus(); }
    });
    $('btn-search').addEventListener('click', () => ($('search').hidden ? openSearch() : closeSearch()));
  }

  /* ---------------------------------------------------------------- */
  /* Find                                                              */
  /* ---------------------------------------------------------------- */
  function searchOptions(incremental) {
    const accent = Themes.THEMES[currentTheme].css[9];
    return {
      regex: false, caseSensitive: false, incremental,
      decorations: {
        matchBackground: accent + '3a', matchBorder: accent + '00', matchOverviewRuler: accent,
        activeMatchBackground: accent + '8c', activeMatchBorder: accent, activeMatchColorOverviewRuler: accent,
      },
    };
  }
  function openSearch() {
    $('search').hidden = false;
    $('btn-search').setAttribute('aria-pressed', 'true');
    const input = $('search-input');
    input.focus();
    input.select();
    if (input.value) searchAddon.findNext(input.value, searchOptions(true));
  }
  function closeSearch() {
    $('search').hidden = true;
    $('btn-search').setAttribute('aria-pressed', 'false');
    $('search-count').textContent = '';
    searchAddon.clearDecorations();
    term.focus();
  }
  function findFromInput(backwards) {
    const value = $('search-input').value;
    if (!value) return;
    if (backwards) searchAddon.findPrevious(value, searchOptions(false));
    else searchAddon.findNext(value, searchOptions(false));
  }
  $('search-input').addEventListener('input', e => {
    const value = e.target.value;
    if (value) searchAddon.findNext(value, searchOptions(true));
    else { searchAddon.clearDecorations(); $('search-count').textContent = ''; }
  });
  $('search-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); findFromInput(e.shiftKey); }
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  });
  $('search-next').addEventListener('click', () => findFromInput(false));
  $('search-prev').addEventListener('click', () => findFromInput(true));
  $('search-close').addEventListener('click', closeSearch);
  searchAddon.onDidChangeResults(r => {
    if (r.resultCount > 0) $('search-count').textContent = `${r.resultIndex + 1}/${r.resultCount}`;
    else $('search-count').textContent = $('search-input').value ? '0' : '';
  });

  /* ---------------------------------------------------------------- */
  /* Touch scrolling and soft-keyboard layout                          */
  /* ---------------------------------------------------------------- */
  /* One-finger drag becomes wheel events, so tmux mouse mode scrolls on
     phones the same way a desktop wheel does. Every touchmove is
     cancelled from the first one: the browser decides on its own
     gesture (pull-to-refresh at the top of the page, overscroll) at the
     first uncancelled move, and later preventDefault calls are ignored. */
  function installTouchScroll() {
    const el = term.element;
    const target = el.querySelector('.xterm-screen') || el;
    const STEP = 24;
    let lastY = 0;
    let active = false;
    el.addEventListener('touchstart', e => {
      active = e.touches.length === 1;
      if (active) lastY = e.touches[0].clientY;
    }, {passive: true});
    el.addEventListener('touchmove', e => {
      if (!active || e.touches.length !== 1) return;
      e.preventDefault();
      const y = e.touches[0].clientY;
      const dy = lastY - y;
      if (Math.abs(dy) < STEP) return;
      lastY = y;
      target.dispatchEvent(new WheelEvent('wheel', {deltaY: dy, deltaMode: 0, clientX: e.touches[0].clientX, clientY: y, bubbles: true, cancelable: true}));
    }, {passive: false});
  }

  /* Keep the terminal above the soft keyboard. Chrome shrinks the layout
     viewport (interactive-widget=resizes-content); iPhone and newer iPad
     shrink visualViewport; older iPadOS does neither, so a fallback
     estimates the keyboard height when focus does not change vv.height. */
  function installViewportSync() {
    if (!window.visualViewport) return;
    const vv = window.visualViewport;
    const bodyHeight = () => (embedMode ? Math.min(vv.height, window.innerHeight) : vv.height) + 'px';
    const syncVV = () => { document.body.style.height = bodyHeight(); debouncedFit(); };
    vv.addEventListener('resize', syncVV);
    vv.addEventListener('scroll', syncVV);
    syncVV();
    if (!coarse || !term.textarea) return;
    const ta = term.textarea;
    let fallbackActive = false;
    const estimateVisibleH = () => {
      const vh = window.innerHeight;
      const portrait = vh > window.innerWidth;
      return Math.round(vh * (portrait ? 0.58 : 0.48));
    };
    ta.addEventListener('focus', () => {
      if (ta.readOnly || ta.getAttribute('inputmode') === 'none') return;
      const initialH = vv.height;
      setTimeout(() => {
        if (document.activeElement !== ta) return;
        if (Math.abs(vv.height - initialH) < 50) {
          fallbackActive = true;
          document.body.style.height = estimateVisibleH() + 'px';
        }
      }, 450);
    });
    ta.addEventListener('blur', () => {
      if (fallbackActive) { fallbackActive = false; document.body.style.height = bodyHeight(); }
    });
  }

  /* ---------------------------------------------------------------- */
  /* Exported surface for keys.js                                      */
  /* ---------------------------------------------------------------- */
  const WT = {
    term, send, coarse, embedMode,
    get state() { return connState; },
    transformInput: data => data,
    keyboardSwitching: false,
    fit: debouncedFit,
    whenReady(fn) { if (readyCallbacks) readyCallbacks.push(fn); else fn(); },
    setKeysPressed(on) {
      const b = $('btn-keys');
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? 'Hide touch keys' : 'Show touch keys');
    },
    onToggleKeys: null,
  };
  window.WT = WT;
  $('btn-keys').addEventListener('click', () => { if (WT.onToggleKeys) WT.onToggleKeys(); });

  fontsReady().then(boot);
})();
