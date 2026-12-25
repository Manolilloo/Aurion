/*
 * El botón de Aurion en YouTube, junto a «Compartir». Solo lee la dirección de la página, y solo al
 * pulsarlo: aquí la extensión no mira ninguna petición. Aurion abre el vídeo; no descarga nada.
 */
(() => {
  // En un vídeo, la fila de «Me gusta» y «Compartir». En una lista, la de «Reproducir todo».
  const PLACES = {
    video: ['ytd-watch-metadata #menu #top-level-buttons-computed'],
    playlist: [
      'ytd-browse[page-subtype="playlist"]:not([hidden]) yt-flexible-actions-view-model',
      'ytd-browse[page-subtype="playlist"]:not([hidden]) ytd-playlist-header-renderer .play-menu'
    ]
  };
  // La fila tarda en aparecer: al principio se mira seguido y luego de vez en cuando.
  const EAGER_MS = 250;
  const EAGER_CHECKS = 60;
  const CALM_MS = 2000;
  const NOTICE_MS = 4200;
  const DOWNLOAD = 'M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14';
  const DONE = 'm5 12.5 4.5 4.5L19 7.5';

  const CSS = `
    :host {
      --paper: oklch(.87 .105 90); --ink: oklch(.21 .05 28); --seal: oklch(.34 .115 25); --seal-edge: oklch(.2 .08 25);
      --out: cubic-bezier(.23, 1, .32, 1);
      display: inline-block; flex: none; align-self: flex-start; color-scheme: light;
    }
    button {
      display: flex; align-items: center; gap: 7px; height: 40px; margin: 0; padding: 0 15px 0 11px; border: 0; border-radius: 20px;
      background: var(--seal); color: var(--paper); cursor: pointer;
      font: 400 14px/1 "Aurion Display", "Roboto", "Segoe UI", sans-serif;
      transition: background .16s var(--out), transform .16s var(--out);
    }
    button:active { transform: scale(.97); }
    button:focus-visible { outline: 2px solid var(--paper); outline-offset: 2px; box-shadow: 0 0 0 2px var(--seal-edge); }
    button[aria-busy="true"] svg { opacity: .55; }
    svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
    p {
      position: fixed; left: 24px; bottom: 24px; z-index: 2147483000; max-width: 340px; margin: 0; padding: 13px 18px; border-radius: 12px;
      background: var(--paper); color: var(--ink); font: 500 15px/1.35 "Roboto", "Segoe UI", sans-serif;
      box-shadow: 0 8px 28px oklch(0 0 0 / .35); animation: enter .24s var(--out);
    }
    @keyframes enter { from { opacity: 0; transform: translateY(12px); } }
    /* En una ventana estrecha no cabe el nombre sin empujar los botones de YouTube. */
    @media (max-width: 800px) { button { padding: 0 10px; } span { display: none; } }
    @media (hover: hover) { button:hover { background: oklch(.41 .13 25); } }
    @media (prefers-reduced-motion: reduce) { button, p { transition: none; animation: none; } }
  `;

  let isOn = true;
  let timer = 0;
  let button = null;
  let hasFont = false;

  // Lo que dejó una versión anterior de la extensión ya no funciona.
  document.querySelectorAll('aurion-youtube, aurion-notice').forEach((old) => old.remove());

  const isAlive = () => Boolean(globalThis.chrome?.runtime?.id);

  function build(tag, html) {
    const host = document.createElement(tag);
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style, html);
    return host;
  }

  function drawIcon(shape) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', shape);
    svg.append(path);
    return svg;
  }

  // ---------------------------------------------------------------- avisos
  let notice = null;
  let noticeTimer = 0;

  const hush = () => { clearTimeout(noticeTimer); notice?.remove(); };

  function say(text, stays = false) {
    hush();
    const line = document.createElement('p');
    line.setAttribute('role', 'status');
    line.textContent = text;
    notice = build('aurion-notice', line);
    (document.fullscreenElement || document.body).append(notice);
    if (!stays) noticeTimer = setTimeout(hush, NOTICE_MS);
  }

  function explain(result) {
    if (!result) return 'La extensión de Aurion no ha terminado de actualizarse. Recárgala en la página de extensiones.';
    if (result.reload) return 'La extensión de Aurion se ha actualizado. Recarga la página y prueba otra vez.';
    if (result.offline) return 'Aurion está cerrado. Ábrelo y prueba otra vez.';
    if (result.isOld) return 'Reinicia Aurion para que pueda abrir vídeos de YouTube.';
    return 'Aurion no ha podido abrir este vídeo.';
  }

  // ---------------------------------------------------------------- botón
  async function send() {
    const pressed = button;
    const node = pressed.shadowRoot.querySelector('button');
    if (node.getAttribute('aria-busy') === 'true') return;
    node.setAttribute('aria-busy', 'true');
    let result = { reload: true };
    try {
      if (isAlive()) result = await chrome.runtime.sendMessage({ type: 'AURION_OPEN_YOUTUBE', url: location.href });
    } catch (_) {}
    node.setAttribute('aria-busy', 'false');
    if (!result?.ok) return say(explain(result));
    hush();
    node.querySelector('svg').replaceWith(drawIcon(DONE));
    setTimeout(() => node.querySelector('svg').replaceWith(drawIcon(DOWNLOAD)), 2000);
  }

  function createButton() {
    const node = document.createElement('button');
    node.type = 'button';
    const name = document.createElement('span');
    name.textContent = 'Aurion';
    node.append(drawIcon(DOWNLOAD), name);
    node.title = 'Abrir en Aurion';
    node.setAttribute('aria-label', 'Abrir en Aurion');
    node.addEventListener('click', (event) => { event.stopPropagation(); send(); });
    return build('aurion-youtube', node);
  }

  async function loadFont() {
    if (hasFont) return;
    hasFont = true;
    try {
      const { fonts } = await chrome.runtime.sendMessage({ type: 'AURION_FONTS', files: ['dela-gothic-one-latin-400-normal'] });
      if (!fonts[0]) return;
      const bytes = Uint8Array.from(atob(fonts[0]), (char) => char.charCodeAt(0));
      document.fonts.add(new FontFace('Aurion Display', bytes, { weight: '400' }));
    } catch (_) {}
  }

  function findPlace(kind) {
    for (const selector of PLACES[kind]) {
      const found = [...document.querySelectorAll(selector)].find((node) => node.offsetWidth > 0);
      if (found) return found;
    }
    return null;
  }

  function put(kind) {
    const place = findPlace(kind);
    if (!place) return;
    button ||= createButton();
    if (kind === 'video') place.before(button);
    else place.append(button);
    button.style.margin = kind === 'video' ? '0 8px 0 0' : '8px 0 0';
    loadFont();
  }

  /** YouTube rehace estas filas cuando quiere: si se lleva el botón, se vuelve a poner. */
  function keep(kind, checks = 0) {
    if (!isAlive()) return button?.remove();
    if (!button?.isConnected || !button.offsetWidth) put(kind);
    timer = setTimeout(keep, checks < EAGER_CHECKS ? EAGER_MS : CALM_MS, kind, checks + 1);
  }

  /** YouTube cambia de página sin recargar. Donde no hay vídeo ni lista no se comprueba nada. */
  function follow() {
    clearTimeout(timer);
    button?.remove();
    const link = isOn && AurionSites.readYoutubeLink(location.href);
    if (link) keep(link.kind);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'AURION_OPENING') say('Abriendo Aurion…', true);
    if (msg?.type === 'AURION_YOUTUBE_RESULT') msg.result?.ok ? hush() : say(explain(msg.result));
    return false;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.youtubeEnabled) return;
    isOn = changes.youtubeEnabled.newValue !== false;
    follow();
  });
  document.addEventListener('yt-navigate-finish', follow);
  chrome.storage.local.get(['youtubeEnabled']).then((prefs) => {
    isOn = prefs?.youtubeEnabled !== false;
    follow();
  });
})();
