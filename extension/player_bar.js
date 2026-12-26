/*
 * Barra de Aurion bajo el reproductor, vestida con la portada de la serie y sus colores.
 * Vive en un shadow DOM para que la web y la barra no se estropeen los estilos.
 */
(() => {
  const FONTS = [
    ['Aurion Display', '400', 'dela-gothic-one-latin-400-normal'],
    ['Aurion Text', '500', 'zen-kaku-gothic-new-latin-500-normal'],
    ['Aurion Text', '700', 'zen-kaku-gothic-new-latin-700-normal']
  ];

  const ICONS = {
    idle: 'M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14',
    sending: 'M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14',
    sent: 'm5 12.5 4.5 4.5L19 7.5',
    error: 'M19 12a7 7 0 1 1-2.2-5.1M19 4v4h-4',
    close: 'm7 7 10 10M17 7 7 17',
    looking: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 4.5 4.5',
    open: 'm6 15 6-6 6 6'
  };

  const LABELS = { idle: 'Enviar a Aurion', sending: 'Enviando', sent: 'Enviado', error: 'Reintentar', looking: 'Buscando' };

  const SERVER_NAMES = {
    STREAMWISH: 'Streamwish', FILELIONS: 'FileLions', VIDHIDE: 'VidHide', MP4UPLOAD: 'Mp4upload',
    STREAMTAPE: 'Streamtape', DOODSTREAM: 'Doodstream', YOURUPLOAD: 'YourUpload', OKRU: 'OK.ru',
    FILEMOON: 'Filemoon', LULUSTREAM: 'LuluStream', VIDGUARD: 'VidGuard', MIXDROP: 'Mixdrop',
    UQLOAD: 'Uqload', PIXELDRAIN: 'Pixeldrain', GOFILE: 'Gofile', EARNVIDS: 'EarnVids'
  };

  // Los dos tonos de la portada, --light y --dark, tiñen todo lo demás. Sin portada, uno propio de la serie.
  const CSS = `
    .skin {
      --light: oklch(.8 .07 250); --dark: oklch(.42 .07 262);
      --room: oklch(from var(--dark) .235 min(c, .06) h);
      --raised: oklch(from var(--dark) .36 min(c, .08) h);
      --well: oklch(from var(--dark) .165 min(c, .045) h);
      --text: oklch(from var(--light) .975 min(c, .012) h);
      --soft: oklch(from var(--light) .86 min(c, .04) h);
      --paper: oklch(from var(--light) .87 min(c * 1.25, .11) h);
      --paper-edge: oklch(from var(--light) .62 min(c * 1.25, .1) h);
      --ink: oklch(from var(--dark) .2 min(c, .05) h);
      --alert: oklch(.86 .085 28); --alert-ink: oklch(.25 .08 28);
      --display: "Aurion Display", "Yu Gothic UI", "Segoe UI", sans-serif;
      --body: "Aurion Text", "Yu Gothic UI", "Segoe UI", sans-serif;
      --out: cubic-bezier(.23, 1, .32, 1);
      color: var(--text); font-size: 14px; line-height: 1.3; text-align: left;
    }
    * { box-sizing: border-box; margin: 0; font-family: var(--body); }
    .bar {
      position: relative; display: flex; align-items: center; gap: 14px; min-height: 64px; margin-bottom: 5px; padding: 6px 8px 8px 12px;
      border-radius: 16px; background: var(--room);
      box-shadow: inset 0 1px 0 oklch(1 0 0 / .16), 0 5px 0 var(--well), 0 16px 30px -8px oklch(0 0 0 / .55);
    }
    .bar > :not(.art) { position: relative; }
    /* La ilustración, desenfocada, es el fondo; encima va una capa que deja leer */
    .art { position: absolute; inset: 0; isolation: isolate; overflow: hidden; border-radius: inherit; pointer-events: none; }
    .art i { position: absolute; inset: -18px; background: var(--image, none) 50% 28% / cover; filter: blur(9px) saturate(1.25); }
    .art::before { content: ""; position: absolute; inset: 0; z-index: 1; background: linear-gradient(90deg, oklch(from var(--room) l c h / .74), oklch(from var(--room) l c h / .86) 45%, oklch(from var(--room) l c h / .5)); }
    .art::after {
      content: ""; position: absolute; inset: 0; z-index: 2; background: linear-gradient(180deg, transparent calc(100% - 5px), var(--paper) 0), oklch(from var(--paper) l c h / .2);
      transform: scaleX(0); transform-origin: 0 50%; transition: transform .5s var(--out);
    }
    .bar[data-state="sending"] .art::after { transform: scaleX(var(--done, .6)); }
    .bar[data-state="sent"] .art::after { transform: scaleX(1); }
    .cover {
      flex: none; align-self: flex-end; width: 41px; height: 58px; margin: -4px 0 -2px; object-fit: cover; border-radius: 6px 3px 3px 6px;
      background: var(--raised); box-shadow: 3px 0 0 -1px oklch(.93 .012 85), 5px 7px 12px -2px oklch(0 0 0 / .6);
    }
    .is-floating .cover { width: 60px; height: 85px; margin-top: -33px; }
    .mark { flex: none; padding: 9px 13px 10px; border-radius: 11px; background: var(--raised); color: var(--paper); font-family: var(--display); font-size: 15px; }
    .cover:not([hidden]) ~ .mark { display: none; }
    .text { flex: 1 1 0; min-width: 0; text-shadow: 0 0 8px var(--room), 0 1px 1px var(--room); }
    .title {
      overflow: hidden; font-family: var(--display); font-size: 16px; font-weight: 400;
      line-height: 1.35; text-overflow: ellipsis; white-space: nowrap;
    }
    .meta {
      display: flex; align-items: center; gap: 0 12px; margin-top: 1px; color: var(--soft);
      font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .meta span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .meta select:has(~ span) { flex: none; }
    .meta .note { display: -webkit-box; font-size: 13px; line-height: 1.25; white-space: normal; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .bar[data-state="error"] .meta .note, .bar[data-state="error"] .meta span { color: oklch(.89 .08 35); }
    button, select { border: 0; font-size: 14px; font-weight: 700; cursor: pointer; }
    select {
      flex: 0 1 auto; min-width: 0; height: 26px; padding: 0 4px 0 7px; border-radius: 8px;
      background: var(--raised); color: var(--text); font-weight: 700; text-overflow: ellipsis;
    }
    option { background: oklch(.25 .02 260); color: oklch(.96 .01 260); }
    button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; color: inherit; }
    svg { flex: none; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
    .send {
      flex: none; height: 40px; padding: 0 17px; border-radius: 12px; background: var(--paper); color: var(--ink); white-space: nowrap;
      box-shadow: inset 0 1px 0 oklch(1 0 0 / .6), 0 4px 0 var(--paper-edge);
      transform: translateY(-2px); transition: transform .16s var(--out), box-shadow .16s var(--out);
    }
    .bar[data-state="error"] .send { background: var(--alert); color: var(--alert-ink); box-shadow: inset 0 1px 0 oklch(1 0 0 / .5), 0 4px 0 oklch(.6 .11 28); }
    .send:active:not(:disabled) { transform: translateY(2px); box-shadow: inset 0 1px 0 oklch(1 0 0 / .5), 0 0 0 var(--paper-edge); }
    .send:disabled { cursor: default; }
    .send:disabled:not([data-busy]) { opacity: .55; }
    .list { position: relative; flex: none; height: 36px; padding: 0 12px; border-radius: 11px; background: var(--raised); white-space: nowrap; }
    .list svg { width: 16px; height: 16px; transition: rotate .25s var(--out); }
    .list[aria-expanded="true"] svg { rotate: 180deg; }
    .list b { display: grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--alert); color: var(--alert-ink); font-size: 12.5px; font-variant-numeric: tabular-nums; }

    .sheet {
      position: relative; display: flex; flex-direction: column; max-height: min(calc(100vh - 136px), 580px); margin-bottom: 26px; overflow: hidden;
      border-radius: 18px; background: var(--room); box-shadow: inset 0 1px 0 oklch(1 0 0 / .16), 0 5px 0 var(--well), 0 24px 44px -6px oklch(0 0 0 / .6);
    }
    .sheet > .art::before { background: oklch(from var(--room) l c h / .88); }
    .problem {
      position: relative; flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 9px 14px; padding: 12px 16px; background: var(--alert); color: var(--alert-ink);
    }
    .problem p { flex: 1 1 230px; line-height: 1.35; }
    .problem p b { display: block; font-weight: 700; }
    .problem div { display: flex; flex-wrap: wrap; gap: 7px; }
    .problem button { min-height: 34px; padding: 0 12px; border-radius: 10px; background: var(--alert-ink); color: oklch(.95 .03 50); white-space: nowrap; }
    .problem button.quiet { background: none; color: inherit; box-shadow: inset 0 0 0 1.5px oklch(from var(--alert-ink) l c h / .45); }
    .rows { position: relative; min-height: 0; padding: 16px 18px 26px; overflow-y: auto; overscroll-behavior: contain; mask: linear-gradient(#000 calc(100% - 22px), transparent); scrollbar-width: thin; scrollbar-color: var(--raised) transparent; }
    .season + .season { margin-top: 18px; padding-top: 16px; border-top: 1.5px solid var(--raised); }
    .season-head { display: flex; align-items: center; gap: 10px; margin-bottom: 9px; }
    .season-head b { font-family: var(--display); font-size: 15px; font-weight: 400; }
    .season-head span { flex: 1; color: var(--soft); font-weight: 500; font-variant-numeric: tabular-nums; }
    .season-head button { height: 30px; padding: 0 10px; border-radius: 9px; background: none; text-decoration: underline; text-underline-offset: 3px; }
    .chips { display: grid; grid-template-columns: repeat(auto-fill, minmax(46px, 1fr)); gap: 6px; }
    .chips button {
      position: relative; height: 38px; border-radius: 10px; background: var(--well); color: var(--soft);
      font-variant-numeric: tabular-nums; transition: background-color .15s, color .15s, transform .15s var(--out);
    }
    .chips button[aria-pressed="true"] { background: var(--paper); color: var(--ink); box-shadow: inset 0 1px 0 oklch(1 0 0 / .55); }
    .chips button[data-problem] { background: oklch(.3 .07 28); color: oklch(.86 .07 30); text-decoration: line-through; text-decoration-thickness: 2px; }
    .chips button.is-asked { outline: 2.5px solid var(--alert); outline-offset: 1px; }
    .chips button[data-own]::after { content: ""; position: absolute; top: 5px; right: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--ink); }
    .chips button:active:not(:disabled) { transform: scale(.94); }
    .sheet button:disabled { cursor: default; opacity: .6; }
    .close { flex: none; width: 34px; height: 34px; margin-left: -6px; border-radius: 10px; background: none; color: var(--soft); }
    :focus-visible { outline: 2.5px solid var(--paper); outline-offset: 2px; }
    .problem :focus-visible { outline-color: var(--alert-ink); }
    [hidden] { display: none !important; }
    .sr { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

    @media (hover: hover) and (pointer: fine) {
      .send:hover:not(:disabled) { transform: translateY(-3px); box-shadow: inset 0 1px 0 oklch(1 0 0 / .6), 0 5px 0 var(--paper-edge); }
      .close:hover, .season-head button:hover:not(:disabled) { background: var(--raised); }
      .list:hover { filter: brightness(1.15); }
      .chips button:hover:not(:disabled, [aria-pressed="true"], [data-problem]) { background: var(--raised); color: var(--text); }
      .chips button[data-problem]:hover { background: oklch(.37 .09 28); }
    }
    @media (prefers-reduced-motion: no-preference) {
      .bar.is-new { animation: rise .45s var(--out); }
      .bar.is-new .cover { animation: settle .5s .12s var(--out) backwards; }
      .bar.is-changed .text { animation: settle .3s var(--out); }
      .sheet:not([hidden]) { animation: rise .3s var(--out); }
      .bar[data-state="looking"] .send svg { animation: look 1.1s infinite ease-in-out; }
      .bar[data-state="sending"] .send svg { animation: drop .7s infinite var(--out); }
      .bar[data-state="sent"] .send svg { animation: stamp .38s var(--out); }
    }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; } }
    @keyframes settle { from { opacity: 0; translate: 0 12px; } }
    @keyframes drop { 0% { translate: 0 -5px; opacity: 0; } 45% { opacity: 1; } 100% { translate: 0 4px; opacity: 0; } }
    @keyframes rise { from { opacity: 0; translate: 0 14px; } }
    @keyframes look { 50% { translate: 3px -2px; } }
    @keyframes stamp { from { scale: 1.9; rotate: -14deg; opacity: 0; } }

    @container (max-width: 640px) { .bar { gap: 10px; } .is-floating .cover { width: 48px; height: 68px; margin-top: -16px; } }
    @container (max-width: 560px) { .mark { display: none; } .send { padding: 0 13px; } .send .long:not(.keep) { display: none; } .list { padding: 0 10px; } .list span { display: none; } .meta select ~ span:not(.note) { display: none; } }
    @container (max-width: 400px) { .title { font-size: 14px; } .cover { display: none; } .rows { padding: 13px 12px 14px; } }
  `;

  /** Sin portada, un color propio: siempre el mismo para el mismo nombre. */
  function toneFromName(name) {
    let hue = 7;
    for (const char of String(name)) hue = (hue * 31 + char.codePointAt(0)) % 360;
    return { light: `oklch(.8 .08 ${hue})`, dark: `oklch(.42 .08 ${hue})` };
  }

  /** La portada de la serie que ya enseña la página, o ''. */
  function findArtwork(page = document) {
    const images = ['.sheader .poster img', '.poster img[itemprop="image"]', '.AnimeCover img', '.anime__details__pic', '.thumb figure img', '.cover img'];
    const nodes = images.flatMap((name) => [...page.querySelectorAll(name)]);
    const meta = page.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute('content');
    const addresses = [...nodes.map((node) => node.dataset?.setbg || node.dataset?.src || node.currentSrc || node.src), meta];
    for (const address of addresses) {
      try {
        const url = new URL(address || '', page.baseURI);
        // TMDB guarda la misma portada en varios tamaños
        if (url.protocol === 'https:' && !/logo|favicon|default/i.test(url.pathname)) return url.href.replace(/(image\.tmdb\.org\/t\/p\/)w\d+\//, '$1w342/').replace(/["'()\\\s]/g, encodeURIComponent);
      } catch (_) {}
    }
    return '';
  }

  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
  }

  // Los bytes llegan de la extensión: así la web no puede bloquear las letras ni verlas.
  async function loadFonts() {
    try {
      const { fonts } = await chrome.runtime.sendMessage({
        type: 'AURION_FONTS', files: FONTS.map(([, , file]) => file)
      });
      FONTS.forEach(([family, weight], index) => {
        if (!fonts[index]) return;
        const bytes = Uint8Array.from(atob(fonts[index]), (char) => char.charCodeAt(0));
        document.fonts.add(new FontFace(family, bytes, { weight }));
      });
    } catch (_) {}
  }

  function formatSize(bytes) {
    const mb = bytes / 1048576;
    return mb >= 1024 ? `${(mb / 1024).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(mb))} MB`;
  }

  // Solo datos reales. En HLS y DASH el tamaño sale de la calidad anunciada: es aproximado.
  function describeMedia(media) {
    const parts = [];
    const server = SERVER_NAMES[media.source] || (/STREAM$|^DIRECT /.test(media.source || '') ? '' : media.source);
    if (server) parts.push(server);
    if (media.resolution && media.resolution !== 'Auto') parts.push(media.resolution);
    if (media.bytes > 0) parts.push((media.protocol === 'http' ? '' : 'unos ') + formatSize(media.bytes));
    return parts;
  }

  /** Un marco fijo sobre toda la ventana es un anuncio, no el reproductor. */
  function isOverlay(frame, rect) {
    if (rect.width < innerWidth * .9 || rect.height < innerHeight * .9) return false;
    for (let node = frame; node; node = node.parentElement) if (getComputedStyle(node).position === 'fixed') return true;
    return false;
  }

  function findPlayer(host) {
    let best = null;
    let bestArea = 0;
    for (const frame of document.querySelectorAll('iframe, video')) {
      const rect = frame.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (rect.width < 280 || rect.height < 150 || area <= bestArea || host.contains(frame)) continue;
      if (getComputedStyle(frame).visibility === 'hidden') continue;
      // Hay anuncios que cuelgan fuera de la página, donde la barra no puede ir
      if (!document.body?.contains(frame) || isOverlay(frame, rect)) continue;
      best = frame;
      bestArea = area;
    }
    return best;
  }

  // La caja más externa que mide lo mismo que el reproductor.
  function findPlayerBox(player) {
    const size = player.getBoundingClientRect();
    let box = player;
    for (let parent = box.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const rect = parent.getBoundingClientRect();
      if (Math.abs(rect.height - size.height) > 14 || Math.abs(rect.width - size.width) > 24) break;
      box = parent;
    }
    return box;
  }

  // ¿La barra ha quedado debajo del reproductor, entera y sin pisar nada?
  function fitsBelow(host, player) {
    const bar = host.getBoundingClientRect();
    const view = player.getBoundingClientRect();
    if (bar.height < 40 || bar.width < Math.min(260, view.width * 0.9)) return false;
    if (bar.top < view.bottom - 2 || bar.top > view.bottom + 60 || Math.abs(bar.left - view.left) > 4) return false;

    for (let node = host; node.parentElement && node.parentElement !== document.body; node = node.parentElement) {
      const parent = node.parentElement;
      if (getComputedStyle(parent).overflowY !== 'visible'
        && parent.getBoundingClientRect().bottom < bar.bottom - 1) return false;
      for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
        const rect = next.getBoundingClientRect();
        if (!rect.height || !rect.width || ['absolute', 'fixed'].includes(getComputedStyle(next).position)) continue;
        const overlaps = rect.top < bar.bottom - 2 && rect.bottom > bar.top + 2
          && rect.left < bar.right - 2 && rect.right > bar.left + 2;
        if (overlaps) return false;
      }
    }
    return true;
  }

  /**
   * Los episodios de cada temporada, marcados o no. `problems`: Map de dirección a { text, others, byHand }
   * con los que no se pueden bajar en el idioma elegido y en cuáles sí.
   */
  function createSheet({ onMark, onPick, onOpen }) {
    const rowsBox = el('div', 'rows');
    const problem = el('div', 'problem');
    const sheet = el('div', 'sheet', el('span', 'art', el('i')), problem, rowsBox);
    sheet.id = 'sheet';
    sheet.hidden = problem.hidden = true;
    problem.setAttribute('role', 'status');
    sheet.setAttribute('role', 'group');
    sheet.setAttribute('aria-label', 'Episodios que se descargan');
    let rows = null;
    let built = null;     // el reparto en temporadas que se está enseñando
    let last = null;      // lo último pintado
    let asked = '';       // el episodio con problemas que se ha pulsado
    let shownProblem = '';

    const textButton = (text, onClick, className = '') => {
      const button = el('button', className, text);
      button.type = 'button';
      button.addEventListener('click', onClick);
      return button;
    };

    const nameOf = (season) => season.label || `Temporada ${season.number}`;

    function build(seasons) {
      built = seasons;
      rowsBox.replaceChildren();
      rows = seasons.map((season) => {
        const count = el('span');
        const toggle = textButton('', () => {
          const free = season.episodes.filter((episode) => !last.problems.has(episode.url));
          onMark(free.map((episode) => episode.url), toggle.dataset.next === 'on');
        });
        const chips = season.episodes.map((episode) => {
          const chip = textButton(String(episode.number), () => {
            if (last.problems.has(episode.url)) {
              asked = asked === episode.url ? '' : episode.url;
              render(...last.args);
            } else onMark([episode.url], chip.getAttribute('aria-pressed') !== 'true');
          });
          return chip;
        });
        const box = el('div', 'season', el('div', 'season-head', el('b', '', nameOf(season)), count, toggle), el('div', 'chips', ...chips));
        rowsBox.append(box);
        return { season, count, toggle, chips, box };
      });
    }

    /** Arriba: qué pasa con el episodio pulsado o, sin pulsar ninguno, con todos los que fallan. */
    function renderProblem(problems, isBusy, language) {
      if (!problems.has(asked)) asked = '';
      problem.hidden = !problems.size;
      const urls = asked ? [asked] : [...problems.keys()];
      const key = JSON.stringify([asked, isBusy, language, [...problems].map(([url, { text, others }]) => [url, text, others])]);
      if (key === shownProblem) return;
      shownProblem = key;
      if (!problems.size) return;
      const first = problems.get(urls[0]);
      const isOne = urls.length === 1;
      // Cada idioma, con los episodios que arregla
      const others = [...new Set(urls.flatMap((url) => problems.get(url).others))]
        .map((name) => [name, urls.filter((url) => problems.get(url).others.includes(name))]).sort((a, b) => b[1].length - a[1].length);
      const text = isOne
        ? [first.text, first.byHand ? 'Pregunta si eres un robot, así que lo abres tú: dale a sus dos plays y pulsa Enviar.' : others.length ? 'Puedes bajar solo este en otro idioma.' : 'Tampoco hay otro idioma que funcione. No se envía.']
        : [`${urls.length} episodios no se pueden bajar en ${language}`, 'Están tachados y no se envían. Púlsalos para ver qué pasa.'];
      const actions = el('div', '', ...others.slice(0, 3).map(([name, fixed]) => textButton(isOne ? `Usar ${name}` : `${fixed.length} en ${name}`, () => { asked = ''; onPick(fixed, name); })));
      if (isOne) actions[first.byHand ? 'prepend' : 'append'](textButton('Abrir su página', () => onOpen(urls[0]), first.byHand ? '' : 'quiet'));
      actions.querySelectorAll('button').forEach((button) => { button.disabled = isBusy; });
      problem.replaceChildren(el('p', '', el('b', '', text[0]), text[1]), actions);
    }

    function render(seasons, marked, { isBusy = false, problems = new Map(), own = new Map(), language = '' } = {}) {
      last = { args: [seasons, marked, { isBusy, problems, own, language }], problems };
      if (built !== seasons) build(seasons);
      renderProblem(problems, isBusy, language);
      for (const { season, count, toggle, chips } of rows) {
        let total = 0;
        let free = 0;
        season.episodes.forEach((episode, index) => {
          const chip = chips[index];
          const trouble = problems.get(episode.url);
          const isOn = marked.has(episode.url);
          total += isOn;
          free += !trouble;
          chip.setAttribute('aria-pressed', isOn);
          chip.toggleAttribute('data-problem', Boolean(trouble));
          chip.toggleAttribute('data-own', own.has(episode.url) && !trouble);
          chip.classList.toggle('is-asked', asked === episode.url);
          chip.title = trouble?.text || (own.has(episode.url) ? `En ${own.get(episode.url)}` : '');
          chip.setAttribute('aria-label', `${nameOf(season)}, episodio ${episode.number}${chip.title ? `. ${chip.title}` : ''}`);
          chip.disabled = isBusy;
        });
        const isWhole = total >= free && total > 0;
        count.textContent = `${total} de ${season.episodes.length}`;
        toggle.textContent = isWhole ? 'Quitar todos' : 'Marcar todos';
        toggle.setAttribute('aria-label', `${toggle.textContent}: ${nameOf(season)}`);
        toggle.dataset.next = isWhole ? 'off' : 'on';
        toggle.disabled = isBusy || !free;
      }
    }
    /** Al abrirse, lo marcado queda a la vista. */
    function reveal() {
      const first = rows?.find(({ chips }) => chips.some((chip) => chip.getAttribute('aria-pressed') === 'true'));
      if (first) rowsBox.scrollTop = first.box.offsetTop - rows[0].box.offsetTop;
    }
    return { sheet, render, reveal };
  }

  const PLAYER_WAIT_MS = 2500;

  /**
   * `isFloating`: abajo en la ventana, para las páginas sin reproductor. `needsPlayer: false`: hay webs que no lo
   * ponen hasta darle al play; si tarda, la barra espera abajo y se coloca debajo de él cuando llega.
   */
  function createPlayerBar({ onSend, onChoose, onClose, onMark, onPick, onOpen, onList, isFloating = false, needsPlayer = true }) {
    const host = document.createElement('aurion-bar');
    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    globalThis.AurionGuard?.bars.set(host, root);

    const title = el('div', 'title');
    const meta = el('div', 'meta');
    const select = el('select');
    select.setAttribute('aria-label', 'Vídeo que se envía');
    const label = el('span');
    const send = el('button', 'send', icon('idle'), label);
    const close = el('button', 'close', icon('close'));
    send.type = close.type = 'button';
    close.title = 'Ocultar en esta página';
    close.setAttribute('aria-label', 'Ocultar la barra de Aurion en esta página');
    const status = el('span', 'sr');
    status.setAttribute('role', 'status');
    const cover = el('img', 'cover');
    cover.alt = '';
    cover.hidden = true;
    cover.referrerPolicy = 'no-referrer';
    cover.addEventListener('error', () => { cover.hidden = true; skin.style.setProperty('--image', 'none'); });
    const bar = el('section', 'bar is-new', el('span', 'art', el('i')), cover, el('span', 'mark', 'Aurion'),
      el('div', 'text', title, meta), send, close, status);
    bar.setAttribute('aria-label', 'Aurion');
    const skin = el('div', isFloating ? 'skin is-floating' : 'skin', bar);
    root.append(skin);

    const episodes = onMark ? createSheet({ onMark, onPick, onOpen }) : null;
    const problemCount = el('b');
    problemCount.hidden = true;
    const listButton = el('button', 'list', icon('open'), el('span', '', 'Episodios'), problemCount);
    listButton.type = 'button';
    listButton.setAttribute('aria-controls', 'sheet');
    listButton.setAttribute('aria-label', 'Elegir episodios');

    function openSheet(isOpen) {
      episodes.sheet.hidden = !isOpen;
      listButton.setAttribute('aria-expanded', isOpen);
      if (isOpen) {
        episodes.reveal();
        onList?.();
      }
    }

    if (episodes && isFloating) {
      bar.before(episodes.sheet);
      send.before(listButton);
      openSheet(false);
      listButton.addEventListener('click', () => openSheet(episodes.sheet.hidden));
      root.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || episodes.sheet.hidden) return;
        openSheet(false);
        listButton.focus();
      });
    }

    let mode = '';
    let player = null;
    const createdAt = Date.now();
    let recentPlacements = [];
    let shown = null;
    let shownUrl = '';
    let shownNames = '';
    let shownLabel = '';
    let dressed = null;   // la portada o, sin ella, el nombre que da el color

    const resizer = new ResizeObserver(() => align());

    function style(values) {
      host.style.cssText = Object.entries({
        all: 'initial', display: 'block', 'box-sizing': 'border-box',
        'container-type': 'inline-size', 'color-scheme': 'dark', ...values
      }).map(([key, value]) => `${key}:${value}!important`).join(';');
    }

    // Mismo ancho y mismo borde izquierdo que el reproductor.
    function align() {
      if (mode !== 'below' || host.hidden || !player?.isConnected) return;
      const view = player.getBoundingClientRect();
      if (!view.width) return;
      const base = {
        position: 'relative', flex: 'none', clear: 'both', 'z-index': '2', width: `${Math.round(view.width)}px`,
        'max-width': '100%', 'margin-top': '8px', 'margin-bottom': '12px'
      };
      style({ ...base, 'margin-left': '0px' });
      const offset = Math.round(view.left - host.getBoundingClientRect().left);
      if (offset) style({ ...base, 'margin-left': `${offset}px` });
    }

    /** Hay webs con un anuncio invisible sobre toda la ventana, que se queda con los clics: por encima de él. */
    function raise() {
      try {
        host.popover = 'manual';
        if (!host.matches(':popover-open')) host.showPopover();
      } catch (_) { /* sin capa superior queda el z-index */ }
    }

    /** ¿La tapa algo que ocupa toda la ventana? Un menú que pasa por encima no cuenta. */
    function isCovered() {
      const box = host.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!top || top === host || top.contains(host)) return false;
      const area = top.getBoundingClientRect();
      return area.width >= innerWidth * .9 && area.height >= innerHeight * .9;
    }

    function float() {
      mode = 'float';
      player = null;
      resizer.disconnect();
      if (host.parentElement !== document.body) document.body.append(host);
      style({
        position: 'fixed', left: '50%', bottom: '14px', width: 'min(760px, calc(100vw - 28px))',
        translate: '-50% 0', 'z-index': '2147483647'
      });
      raise();
    }

    function placeBelow(target) {
      mode = 'below';
      player = target;
      host.popover = null;
      let box = findPlayerBox(target);
      for (let attempt = 0; attempt < 4 && box && box !== document.body; attempt++) {
        box.after(host);
        align();
        if (fitsBelow(host, target)) {
          resizer.disconnect();
          resizer.observe(target);
          return true;
        }
        box = box.parentElement;
      }
      return false;
    }

    function place() {
      if (!document.body || host.hidden) return;
      if (isFloating) {
        if (!host.isConnected || mode !== 'float') float();
        else raise();
        return;
      }
      const target = findPlayer(host);
      const settled = host.isConnected && target === player
        && (mode === 'float' || (mode === 'below' && fitsBelow(host, target)));
      if (settled) {
        if (mode === 'float') raise();
        else if (isCovered()) {
          float();
          player = target;
        }
        return;
      }
      // Sin reproductor a la vista no hay nada que ofrecer: portadas, listados, anuncios. Y entre
      // un servidor y el siguiente la página se queda un momento sin él: la barra espera donde está.
      if (!target) {
        if (!needsPlayer && !mode && Date.now() - createdAt >= PLAYER_WAIT_MS) float();
        return;
      }

      // Si la web quita la barra una y otra vez, no se pelea con ella.
      const now = Date.now();
      recentPlacements = recentPlacements.filter((item) => item.target === target && now - item.time < 20000);
      if (recentPlacements.length >= 3) {
        if (mode !== 'float' || !host.isConnected) float();
        return;
      }
      recentPlacements.push({ target, time: now });
      if (!placeBelow(target)) {
        float();
        player = target;
      }
    }

    /** Portada y colores de la serie. Sin portada, el color sale de su nombre. */
    async function dress(name) {
      const image = findArtwork();
      const key = image || name;
      if (key === dressed) return;
      dressed = key;
      const paint = ({ light, dark }) => { skin.style.setProperty('--light', light); skin.style.setProperty('--dark', dark); };
      paint(toneFromName(name));
      cover.hidden = !image;
      skin.style.setProperty('--image', image ? `url("${image}")` : 'none');
      if (!image) return;
      cover.src = image;
      const reply = await chrome.runtime.sendMessage({ type: 'AURION_ART', url: image }).catch(() => null);
      if (reply?.tone && dressed === key) paint(reply.tone);
    }

    function restart(name) {
      bar.classList.remove('is-new', 'is-changed');
      void bar.offsetWidth;
      bar.classList.add(name);
    }

    send.addEventListener('click', (event) => { if (globalThis.AurionGuard?.isReal(event) ?? event.isTrusted) onSend(); });
    close.addEventListener('click', (event) => { if (globalThis.AurionGuard?.isReal(event) ?? event.isTrusted) onClose(); });
    select.addEventListener('change', () => onChoose(Number(select.value)));

    loadFonts();

    return {
      host,
      place,

      isListOpen: () => Boolean(episodes) && !episodes.sheet.hidden,
      openEpisodes() { if (episodes?.sheet.hidden) openSheet(true); },

      /** `seasons`, `marked` y { isBusy, problems, own, language }: lo que explica createSheet. */
      renderEpisodes(seasons, marked, more = {}) {
        const count = more.problems?.size || 0;
        problemCount.hidden = !count;
        problemCount.textContent = count;
        listButton.setAttribute('aria-label', count ? `Elegir episodios. ${count} no se pueden bajar` : 'Elegir episodios');
        episodes?.render(seasons, marked, more);
      },

      /** `choices`: idiomas en vez de fuentes. `facts`, `action`, `wait` y `progress` van con ellos. */
      render({ title: text, media, list = [], choices = null, facts = null, action = '', wait = '', progress = 0, isBlocked = false, state = 'idle', message = '' }) {
        dress(text.replace(/\s+-\s+Ep\s*\d+\s*$/i, ''));
        title.textContent = text;
        title.title = text;
        // Con varias fuentes, el selector ya dice los datos de la elegida.
        let parts = facts || (list.length > 1 ? [] : describeMedia(media));
        if (message) parts = [message];

        const isWorking = state === 'sending' || state === 'looking';
        const names = choices
          ? choices.map(({ label: name, isChosen }) => [name, isChosen])
          : list.map((item, index) => [`${index + 1}. ${describeMedia(item).join(', ') || 'Vídeo'}`, item.url === media.url]);
        // Abierto, rehacer la lista la cerraría
        if (names.join() !== shownNames) {
          shownNames = names.join();
          select.replaceChildren(...names.map(([name, isChosen], index) => {
            const option = el('option', '', name);
            option.value = index;
            option.selected = isChosen;
            return option;
          }));
        }
        select.setAttribute('aria-label', choices ? 'Idioma' : 'Vídeo que se envía');
        select.disabled = Boolean(choices) && isWorking;
        select.hidden = names.length < (choices ? 1 : 2);
        // Qué episodios faltan tiene que poder leerse entero
        const labels = parts.map((part) => el('span', choices && message ? 'note' : '', part));
        if (message && labels[0]) labels[0].title = message;
        meta.replaceChildren(...(choices ? [select, ...labels] : [...labels, select]));
        bar.style.setProperty('--done', choices ? Math.max(0.04, progress) : 0.6);

        const labelNow = (state === 'idle' && action) || (state === 'sending' && wait) || LABELS[state];
        if (shown !== state || shownLabel !== labelNow || status.dataset.said !== message) {
          bar.dataset.state = state;
          if (shown !== state) send.replaceChild(icon(state), send.firstElementChild);
          const [first, ...rest] = labelNow.split(' ');
          label.replaceChildren(first, el('span', action ? 'long keep' : 'long', rest.length ? ` ${rest.join(' ')}` : ''));
          // Mientras busca, el número cambia muchas veces: solo se anuncia el principio y el final
          if (shown !== state) status.textContent = state === 'idle' ? '' : (message || LABELS[state]);
          status.dataset.said = message;
          shown = state;
          shownLabel = labelNow;
        }
        send.disabled = isWorking || (isBlocked && state === 'idle');
        send.toggleAttribute('data-busy', isWorking);
        if (shownUrl && shownUrl !== media.url) restart('is-changed');
        shownUrl = media.url;
      },

      show() {
        if (host.hidden) {
          host.hidden = false;
          restart('is-new');
        }
        place();
        if (host.isConnected) host.style.setProperty('display', 'block', 'important');
      },

      hide() {
        host.hidden = true;
        host.style.setProperty('display', 'none', 'important');
      }
    };
  }

  globalThis.AurionPlayerBar = { create: createPlayerBar, describeMedia, findArtwork, findPlayer };
})();
