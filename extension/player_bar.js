/*
 * Barra de Aurion bajo el reproductor: la faja de papel (obi) de los tomos de la app.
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
    close: 'm7 7 10 10M17 7 7 17'
  };

  const LABELS = { idle: 'Enviar a Aurion', sending: 'Enviando', sent: 'Enviado', error: 'Reintentar' };

  const SERVER_NAMES = {
    STREAMWISH: 'Streamwish', FILELIONS: 'FileLions', VIDHIDE: 'VidHide', MP4UPLOAD: 'Mp4upload',
    STREAMTAPE: 'Streamtape', DOODSTREAM: 'Doodstream', YOURUPLOAD: 'YourUpload', OKRU: 'OK.ru',
    FILEMOON: 'Filemoon', LULUSTREAM: 'LuluStream', VIDGUARD: 'VidGuard', MIXDROP: 'Mixdrop',
    UQLOAD: 'Uqload', PIXELDRAIN: 'Pixeldrain', GOFILE: 'Gofile', EARNVIDS: 'EarnVids'
  };

  const CSS = `
    :host {
      --paper: oklch(.87 .105 90);
      --paper-fill: oklch(.78 .13 88);
      --paper-edge: oklch(.64 .1 84);
      --ink: oklch(.21 .05 28);
      --ink-soft: oklch(.33 .06 28);
      --seal: oklch(.34 .115 25);
      --seal-edge: oklch(.2 .08 25);
      --display: "Aurion Display", "Yu Gothic UI", "Segoe UI", sans-serif;
      --text: "Aurion Text", "Yu Gothic UI", "Segoe UI", sans-serif;
      --out: cubic-bezier(.23, 1, .32, 1);
    }
    * { box-sizing: border-box; margin: 0; font-family: var(--text); }
    .bar {
      position: relative; display: flex; align-items: center; gap: 16px;
      height: 58px; margin-bottom: 5px; padding: 0 8px 3px 0;
      border-radius: 14px; background: var(--paper); color: var(--ink);
      font-size: 14px; line-height: 1.3; text-align: left;
      box-shadow: inset 0 1.5px 0 oklch(1 0 0 / .7), 0 5px 0 var(--paper-edge);
    }
    .bar[data-state="error"] {
      --paper: oklch(.86 .085 28); --paper-edge: oklch(.62 .11 28);
      --ink: oklch(.24 .07 28); --ink-soft: oklch(.32 .09 28);
    }
    .fill { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; pointer-events: none; }
    .fill::before {
      content: ""; position: absolute; inset: 0; background: var(--paper-fill);
      transform: scaleX(0); transform-origin: 0 50%; transition: transform .5s var(--out);
    }
    .bar[data-state="sending"] .fill::before { transform: scaleX(.6); }
    .bar[data-state="sent"] .fill::before { transform: scaleX(1); }
    .bar > :not(.fill) { position: relative; }
    .mark {
      flex: none; align-self: stretch; display: grid; place-items: center;
      margin-bottom: -3px; padding: 0 18px 1px; border-radius: 14px 0 0 14px;
      background:
        radial-gradient(circle, oklch(1 0 0 / .09) 26%, transparent 31%) 0 0 / 6px 6px,
        var(--seal);
      color: oklch(.87 .105 90); font-family: var(--display); font-size: 15px;
    }
    .text { flex: 1 1 0; min-width: 0; }
    .title {
      overflow: hidden; font-family: var(--display); font-size: 16px; font-weight: 400;
      line-height: 1.35; text-overflow: ellipsis; white-space: nowrap;
    }
    .meta {
      display: flex; align-items: center; gap: 0 12px; color: var(--ink-soft);
      font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .meta:has(select:not([hidden])) span + select { margin-left: 0; }
    .meta span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    button, select { border: 0; font-size: 14px; font-weight: 700; cursor: pointer; }
    select {
      flex: 0 1 auto; min-width: 0; height: 24px; margin-left: -6px; padding: 0 2px; border-radius: 7px;
      background: oklch(from var(--ink) l c h / .1); color: var(--ink); font-weight: 500; text-overflow: ellipsis;
    }
    option { background: oklch(.95 .03 90); color: oklch(.21 .05 28); }
    button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; }
    svg { flex: none; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
    .send {
      flex: none; height: 38px; padding: 0 16px; border-radius: 11px;
      background: var(--seal); color: oklch(.93 .07 90); white-space: nowrap;
      box-shadow: inset 0 1px 0 oklch(1 0 0 / .18), 0 4px 0 var(--seal-edge);
      transform: translateY(-2px); transition: transform .16s var(--out), box-shadow .16s var(--out);
    }
    .send:active:not(:disabled) { transform: translateY(2px); box-shadow: inset 0 1px 0 oklch(1 0 0 / .18), 0 0 0 var(--seal-edge); }
    .send:disabled { cursor: default; }
    .close { flex: none; width: 34px; height: 34px; border-radius: 10px; background: none; color: var(--ink-soft); }
    :focus-visible { outline: 2.5px solid var(--ink); outline-offset: 2px; }
    [hidden] { display: none !important; }
    .sr { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

    @media (hover: hover) and (pointer: fine) {
      .send:hover:not(:disabled) { transform: translateY(-3px); box-shadow: inset 0 1px 0 oklch(1 0 0 / .18), 0 5px 0 var(--seal-edge); }
      .close:hover { background: oklch(from var(--ink) l c h / .1); }
    }
    @media (prefers-reduced-motion: no-preference) {
      .bar.is-new { animation: unroll .55s var(--out); }
      .bar.is-new .text, .bar.is-new .send { animation: settle .45s .14s var(--out) backwards; }
      .bar.is-changed .text { animation: settle .3s var(--out); }
      .bar[data-state="sending"] .send svg { animation: drop .7s infinite var(--out); }
      .bar[data-state="sent"] .send svg { animation: stamp .38s var(--out); }
    }
    @media (prefers-reduced-motion: reduce) { *, *::before { transition: none !important; } }
    @keyframes unroll { from { clip-path: inset(0 100% -8px 0 round 14px); } to { clip-path: inset(0 0 -8px 0 round 14px); } }
    @keyframes settle { from { opacity: 0; translate: -10px 0; } }
    @keyframes drop { 0% { translate: 0 -5px; opacity: 0; } 45% { opacity: 1; } 100% { translate: 0 4px; opacity: 0; } }
    @keyframes stamp { from { scale: 1.9; rotate: -14deg; opacity: 0; } }

    @container (max-width: 640px) { .mark { padding: 0 12px 1px; font-size: 13px; } .bar { gap: 12px; } }
    @container (max-width: 520px) { .mark { display: none; } .bar { padding-left: 14px; } .send .long { display: none; } }
    @container (max-width: 400px) { .title { font-size: 14px; } }
  `;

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

  function findPlayer(host) {
    let best = null;
    let bestArea = 0;
    for (const frame of document.querySelectorAll('iframe, video')) {
      const rect = frame.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (rect.width < 280 || rect.height < 150 || area <= bestArea || host.contains(frame)) continue;
      if (getComputedStyle(frame).visibility === 'hidden') continue;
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

  function createPlayerBar({ onSend, onChoose, onClose }) {
    const host = document.createElement('aurion-bar');
    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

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
    const bar = el('section', 'bar is-new', el('span', 'fill'), el('span', 'mark', 'Aurion'),
      el('div', 'text', title, meta), send, close, status);
    bar.setAttribute('aria-label', 'Aurion');
    root.append(bar);

    let mode = '';
    let player = null;
    let recentPlacements = [];
    let shown = null;
    let shownUrl = '';

    const resizer = new ResizeObserver(() => align());

    function style(values) {
      host.style.cssText = Object.entries({
        all: 'initial', display: 'block', 'box-sizing': 'border-box',
        'container-type': 'inline-size', 'color-scheme': 'light', ...values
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

    function float() {
      mode = 'float';
      player = null;
      resizer.disconnect();
      if (host.parentElement !== document.body) document.body.append(host);
      style({
        position: 'fixed', left: '50%', bottom: '14px', width: 'min(760px, calc(100vw - 28px))',
        translate: '-50% 0', 'z-index': '2147483647'
      });
    }

    function placeBelow(target) {
      mode = 'below';
      player = target;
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
      const target = findPlayer(host);
      const settled = host.isConnected && target === player
        && (mode === 'float' || (mode === 'below' && fitsBelow(host, target)));
      if (settled) return;
      // Sin reproductor a la vista no hay nada que ofrecer: portadas, listados, anuncios. Y entre
      // un servidor y el siguiente la página se queda un momento sin él: la barra espera donde está.
      if (!target) return;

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

    function restart(name) {
      bar.classList.remove('is-new', 'is-changed');
      void bar.offsetWidth;
      bar.classList.add(name);
    }

    send.addEventListener('click', (event) => { if (event.isTrusted) onSend(); });
    close.addEventListener('click', (event) => { if (event.isTrusted) onClose(); });
    select.addEventListener('change', () => onChoose(Number(select.value)));

    loadFonts();

    return {
      host,
      place,

      render({ title: text, media, list, state = 'idle', message = '' }) {
        title.textContent = text;
        title.title = text;
        // Con varias fuentes, el selector ya dice los datos de la elegida.
        let parts = list.length > 1 ? [] : describeMedia(media);
        if (message) parts = [message];

        const options = list.map((item, index) => {
          const option = el('option', '', `${index + 1}. ${describeMedia(item).join(', ') || 'Vídeo'}`);
          option.value = index;
          option.selected = item.url === media.url;
          return option;
        });
        select.replaceChildren(...options);
        select.hidden = list.length < 2;
        meta.replaceChildren(...parts.map((part) => el('span', '', part)), select);

        if (shown !== state) {
          bar.dataset.state = state;
          send.replaceChild(icon(state), send.firstElementChild);
          const [first, ...rest] = LABELS[state].split(' ');
          label.replaceChildren(first, el('span', 'long', rest.length ? ` ${rest.join(' ')}` : ''));
          send.disabled = state === 'sending';
          status.textContent = state === 'idle' ? '' : (message || LABELS[state]);
          shown = state;
        }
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

  globalThis.AurionPlayerBar = { create: createPlayerBar, describeMedia };
})();
