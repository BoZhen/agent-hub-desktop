/* Shared theme catalog.
   The twelve interface colours and sixteen ANSI colours per theme are the
   same values Agent Hub uses in hub.css, so an embedded terminal and the
   page around it never disagree. `css` order: bg, panel, panel2, key,
   border, text, muted, brand, running, waiting, danger, approve. */
(function (global) {
  'use strict';

  const THEMES = {
    graphite:{name:'Graphite',tone:'dark',css:['#071019','#121821','#18212b','#1f2a36','#344256','#e6edf5','#a5b3c2','#5cc8ff','#67b7ff','#f3b94e','#e06c75','#4ec98f'],ansi:['#071019','#e06c75','#35c47c','#f3b94e','#67b7ff','#b79cff','#55c6d9','#e6edf5','#6b7a8c','#f08a94','#6dd6a0','#ffd27a','#8bc9ff','#caaeff','#7de0ee','#ffffff']},
    midnight:{name:'Midnight',tone:'dark',css:['#070914','#10162a','#18213a','#202c49','#3b4b70','#eef2ff','#b8c2df','#7aa2f7','#7dcfff','#e0af68','#f7768e','#9ece6a'],ansi:['#070914','#f7768e','#9ece6a','#e0af68','#7aa2f7','#bb9af7','#7dcfff','#c0caf5','#565f89','#ff899d','#b9f27c','#f0c674','#9abdff','#c9adff','#a9e8ff','#ffffff']},
    nord:{name:'Nord',tone:'dark',css:['#20242d','#2e3440','#3b4252','#434c5e','#5e6a81','#eceff4','#d8dee9','#88c0d0','#81a1c1','#ebcb8b','#bf616a','#8fbcbb'],ansi:['#2e3440','#bf616a','#a3be8c','#ebcb8b','#81a1c1','#b48ead','#88c0d0','#e5e9f0','#4c566a','#d08770','#b1d196','#f0d399','#8fbcbb','#c6a0c6','#93ccdc','#eceff4']},
    tokyo:{name:'Tokyo Night',tone:'dark',css:['#0c0d14','#16161e','#1a1b26','#24283b','#414868','#c0caf5','#a9b1d6','#7aa2f7','#7dcfff','#e0af68','#f7768e','#73daca'],ansi:['#15161e','#f7768e','#9ece6a','#e0af68','#7aa2f7','#bb9af7','#7dcfff','#a9b1d6','#414868','#ff899d','#b9f27c','#f0c674','#9abdf5','#c7a9ff','#a9e8ff','#c0caf5']},
    mocha:{name:'Mocha',tone:'dark',css:['#0d0d16','#181825','#1e1e2e','#313244','#585b70','#cdd6f4','#bac2de','#89b4fa','#89dceb','#f9e2af','#f38ba8','#94e2d5'],ansi:['#11111b','#f38ba8','#a6e3a1','#f9e2af','#89b4fa','#cba6f7','#89dceb','#cdd6f4','#6c7086','#f5a9bd','#b8e9b2','#fae8bd','#a6c6fa','#d7b9f8','#a5e6ee','#ffffff']},
    dracula:{name:'Dracula',tone:'dark',css:['#282a36','#21222c','#282a36','#343746','#565a73','#f8f8f2','#c9cbd6','#bd93f9','#8be9fd','#ffb86c','#ff5555','#5af78e'],ansi:['#21222c','#ff5555','#50fa7b','#f1fa8c','#bd93f9','#ff79c6','#8be9fd','#f8f8f2','#6272a4','#ff6e6e','#69ff94','#ffffa5','#d6acff','#ff92df','#a4ffff','#ffffff']},
    paper:{name:'Paper',tone:'light',css:['#f4f6f8','#ffffff','#eef1f4','#e4e9ee','#b8c3ce','#17212b','#465666','#1677b8','#1977ba','#9a6800','#b94b56','#187c5d'],ansi:['#17212b','#b94b56','#168a57','#9a6800','#1677b8','#8b5fbf','#1977ba','#465666','#71808f','#d45f69','#25a56d','#b9820c','#3192d5','#a879d4','#31a0b7','#17212b']},
    solarized:{name:'Solarized',tone:'light',css:['#fdf6e3','#fffaf0','#eee8d5','#e6dfc9','#bfb68f','#073642','#405d63','#268bd2','#2aa198','#9b6f00','#dc322f','#2f8a71'],ansi:['#073642','#dc322f','#859900','#b58900','#268bd2','#d33682','#2aa198','#657b83','#839496','#cb4b16','#586e75','#657b83','#268bd2','#6c71c4','#2aa198','#073642']},
    'one-light':{name:'One Light',tone:'light',css:['#fafafa','#ffffff','#f0f0f1','#e7e7e9','#b9bbc0','#383a42','#555963','#4078f2','#0184bc','#986801','#e45649','#2d8b68'],ansi:['#383a42','#e45649','#50a14f','#c18401','#4078f2','#a626a4','#0184bc','#555963','#7f848e','#ca1243','#50a14f','#986801','#526fff','#a626a4','#0997b3','#383a42']},
    'rose-dawn':{name:'Rosé Dawn',tone:'light',css:['#fffaf3','#fffaf3','#f2e9e1','#e9dfd7','#c9c1c2','#575279','#6e6989','#286983','#2d7f9d','#9a6b17','#b4637a','#428a7d'],ansi:['#575279','#b4637a','#56949f','#ea9d34','#286983','#907aa9','#d7827e','#6e6989','#9893a5','#c9788d','#6aa5ae','#e3a54c','#4b8399','#a28bb9','#e19a94','#575279']},
    latte:{name:'Latte',tone:'light',css:['#f7f8fb','#ffffff','#e6e9ef','#dce0e8','#acb0be','#4c4f69','#5c5f77','#1e66f5','#209fb5','#9a6a00','#d20f39','#17946d'],ansi:['#4c4f69','#d20f39','#40a02b','#df8e1d','#1e66f5','#8839ef','#179299','#5c5f77','#7c7f93','#e64553','#53b33d','#e59d2d','#3b7bf6','#9b51f2','#2aa9b8','#4c4f69']},
    'gruvbox-light':{name:'Gruvbox Light',tone:'light',css:['#fbf1c7','#fbf1c7','#ebdbb2','#e5d5ad','#bdae93','#3c3836','#665c54','#076678','#076678','#a8650a','#9d0006','#427b58'],ansi:['#3c3836','#9d0006','#79740e','#b57614','#076678','#8f3f71','#427b58','#504945','#7c6f64','#cc241d','#98971a','#d79921','#458588','#b16286','#689d6a','#3c3836']}
  };

  const IDS = Object.keys(THEMES);
  const VARS = ['bg', 'panel', 'panel2', 'key', 'border', 'text', 'muted', 'brand', 'running', 'waiting', 'danger', 'approve'];
  const STORAGE_KEY = 'webterminalTheme';
  const DEFAULT = 'graphite';

  function isTheme(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(THEMES, id);
  }

  /* Theme precedence: ?theme= in the URL, then the browser's stored choice,
     then Graphite. */
  function initial(params) {
    const fromUrl = params.get('theme');
    if (isTheme(fromUrl)) return fromUrl;
    let stored = null;
    try { stored = localStorage.getItem(STORAGE_KEY); } catch (_) { /* storage blocked */ }
    return isTheme(stored) ? stored : DEFAULT;
  }

  function applyCss(id) {
    const t = THEMES[id];
    const root = document.documentElement;
    VARS.forEach((name, i) => root.style.setProperty('--wt-' + name, t.css[i]));
    root.style.colorScheme = t.tone;
    root.dataset.theme = id;
  }

  function xtermTheme(id) {
    const t = THEMES[id];
    const a = t.ansi;
    return {
      background: t.css[0], foreground: t.css[5],
      cursor: t.css[7], cursorAccent: t.css[0],
      selectionBackground: t.css[7] + '44', selectionInactiveBackground: t.css[7] + '22',
      black: a[0], red: a[1], green: a[2], yellow: a[3], blue: a[4], magenta: a[5], cyan: a[6], white: a[7],
      brightBlack: a[8], brightRed: a[9], brightGreen: a[10], brightYellow: a[11], brightBlue: a[12], brightMagenta: a[13], brightCyan: a[14], brightWhite: a[15]
    };
  }

  /* xterm's minimumContrastRatio for a theme. A TUI may paint text in exact
     RGB colours chosen for a dark background, white among them, which no
     palette entry can remap; on a light theme xterm darkens any such
     colour until it reaches 4.5:1 against its background (the WCAG AA
     level for text). Dark themes keep every colour as sent. */
  function minimumContrast(id) {
    return THEMES[id].tone === 'light' ? 4.5 : 1;
  }

  function persist(id) {
    try { localStorage.setItem(STORAGE_KEY, id); } catch (_) { /* storage blocked */ }
  }

  /* Runs in <head> so the first paint already has the right colours. */
  function bootstrap() {
    const id = initial(new URLSearchParams(location.search));
    applyCss(id);
    return id;
  }

  global.WebTerminalThemes = {THEMES, IDS, VARS, DEFAULT, isTheme, initial, applyCss, xtermTheme, minimumContrast, persist, bootstrap};
})(window);
