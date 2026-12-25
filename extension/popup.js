/*
 * Panel del botón de Aurion: enciende o apaga la web que se está viendo y enseña sus vídeos.
 * En las webs de anime no hace falta abrirlo.
 */
document.addEventListener('DOMContentLoaded', async () => {
  const $ = (id) => document.getElementById(id);
  const SITE_NAMES = { animeflv: 'AnimeFLV', jkanime: 'JKAnime', monoschinos: 'Monoschinos', tioanime: 'TioAnime', veranime: 'VerAnime' };

  const [[tab], settings] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.storage.local.get(['disabledHosts', 'customHosts', 'youtubeCookieSyncEnabled', 'youtubeEnabled'])
  ]);
  const host = AurionSites.readHost(tab?.url);
  const isOn = AurionSites.isSiteUrl(tab?.url, settings);
  const isYoutube = AurionSites.isHostIn(host, ['youtube.com']);

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // ---------------------------------------------------------------- esta web
  async function setSite(siteHost, isNowOn, tabId) {
    const reply = await chrome.runtime.sendMessage({ type: 'AURION_SET_SITE', host: siteHost, isOn: isNowOn, tabId });
    if (reply?.ok) window.close();
  }

  function showSite() {
    $('site-domain').textContent = host || 'Esta página';
    $('site-state').textContent = isOn ? 'Aurion está atento' : isYoutube ? 'Elige un vídeo y ábrelo en Aurion' : host ? 'Aurion no actúa aquí' : 'Aquí no hay nada que descargar';
    const known = AurionSites.isAnimeHost(host) || isOn;
    $('btn-toggle-site').hidden = !host || !known;
    $('btn-toggle-site').setAttribute('aria-checked', String(isOn));
    $('btn-toggle-site').addEventListener('click', () => setSite(host, !isOn, tab.id));
    $('btn-use-site').hidden = !host || known || isYoutube;
    $('btn-use-site').addEventListener('click', () => setSite(host, true, tab.id));
    $('site-note').hidden = $('btn-use-site').hidden;
    $('site-note').textContent = 'Para una web de anime que no esté en la lista. Se recarga la página y ya queda puesta.';
  }

  function showSites() {
    const items = AurionSites.ANIME_SITES.map((name) => {
      const isOff = (settings.disabledHosts || []).some((known) => AurionSites.isAnimeHost(known) && AurionSites.readHost(`https://${known}`).includes(name));
      const item = make('li', isOff ? 'is-off' : '', SITE_NAMES[name] || name);
      if (isOff) item.title = 'Apagada: enciéndela desde la propia web';
      return item;
    });
    for (const custom of settings.customHosts || []) {
      const item = make('li', '', custom);
      const remove = make('button', '', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Quitar ${custom}`);
      remove.addEventListener('click', () => setSite(custom, false));
      item.append(remove);
      items.push(item);
    }
    $('sites-list').replaceChildren(...items);
  }

  // ---------------------------------------------------------------- vídeos
  // El mismo título limpio, con su episodio, que usa la barra.
  async function getPageTitle() {
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type: 'AURION_CLEAN_TITLE' }, { frameId: 0 });
      return reply?.title || tab.title;
    } catch (_) {
      return tab.title;
    }
  }

  /** Lo envía el servicio de la extensión: así llega aunque este panel se cierre mientras Aurion se abre. */
  async function ask(message, onOpening) {
    const listen = (msg) => { if (msg?.type === 'AURION_OPENING') onOpening(); };
    chrome.runtime.onMessage.addListener(listen);
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (_) {
      return { ok: false };
    } finally {
      chrome.runtime.onMessage.removeListener(listen);
    }
  }

  async function send(media, button) {
    button.disabled = true;
    button.textContent = 'Enviando';
    const result = await ask({
      type: 'AURION_ENQUEUE',
      payload: {
        page_title: await getPageTitle(),
        page_url: media.pageUrl || tab.url,
        stream_url: media.url,
        protocol: media.protocol || 'http',
        resolution: media.resolution || 'Auto',
        bytes: media.bytes || 0
      }
    }, () => { button.textContent = 'Abriendo'; });
    button.textContent = result?.ok ? 'Enviado' : result?.offline ? 'Abre Aurion' : 'No vale';
    button.disabled = !result?.offline;
  }

  async function showVideos() {
    $('videos').hidden = !isOn;
    if (!isOn) return;
    const { mediaList = [] } = await chrome.runtime.sendMessage({ type: 'GET_MEDIA_INFO', tabId: tab.id }) || {};
    $('videos-empty').hidden = mediaList.length > 0;
    $('detected-streams-list').replaceChildren(...mediaList.map((media, index) => {
      const item = make('li');
      const button = make('button', 'send', 'Enviar');
      button.type = 'button';
      button.addEventListener('click', () => send(media, button));
      item.append(make('span', '', AurionPlayerBar.describeMedia(media).join(', ') || `Vídeo ${index + 1}`), button);
      return item;
    }));
  }

  // ---------------------------------------------------------------- YouTube
  function showYoutube() {
    const link = AurionSites.readYoutubeLink(tab?.url);
    const button = $('btn-open-youtube');
    button.hidden = !link;
    button.addEventListener('click', async () => {
      button.disabled = true;
      const result = await ask({ type: 'AURION_OPEN_YOUTUBE', url: link.url }, () => { button.textContent = 'Abriendo Aurion'; });
      button.disabled = false;
      if (result?.ok) window.close();
      else button.textContent = result?.offline ? 'Abre Aurion y prueba otra vez' : 'Reinicia Aurion y prueba otra vez';
    });
    if (link) $('site-state').textContent = link.kind === 'video' ? 'Un vídeo de YouTube' : 'Una lista de YouTube';

    const toggle = $('youtube-toggle');
    toggle.checked = settings.youtubeEnabled !== false;
    toggle.addEventListener('change', () => chrome.storage.local.set({ youtubeEnabled: toggle.checked }));
  }

  function showSession() {
    const toggle = $('cookie-sync-toggle');
    const describe = () => {
      $('cookie-sync-status').textContent = toggle.checked
        ? 'Aurion la usa para los vídeos que piden iniciar sesión.'
        : 'Apagado: Aurion no recibe tu sesión.';
    };
    toggle.checked = settings.youtubeCookieSyncEnabled === true;
    toggle.addEventListener('change', () => {
      chrome.storage.local.set({ youtubeCookieSyncEnabled: toggle.checked });
      describe();
    });
    describe();
  }

  showSite();
  showSites();
  showYoutube();
  showSession();
  await showVideos();
});
