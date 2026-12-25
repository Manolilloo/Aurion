(function observeManifestResources() {
  const seenManifestUrls = new Set();
  const MAIN_WORLD_SOURCE = 'aurion-main-world';
  const MAIN_WORLD_MESSAGE = 'AURION_MANIFEST_RESOURCE';

  function reportManifest(rawUrl, contentType = '') {
    try {
      const resourceUrl = new URL(String(rawUrl || ''), window.location.href);
      if (!['http:', 'https:'].includes(resourceUrl.protocol)) return;

      const mime = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
      const isManifestUrl = /\.(?:mpd|m3u8)$/i.test(resourceUrl.pathname);
      const isManifestMime = mime.includes('dash+xml') || mime.includes('mpegurl');
      if (!isManifestUrl && !isManifestMime) return;

      const normalizedUrl = resourceUrl.href;
      if (seenManifestUrls.has(normalizedUrl)) return;
      seenManifestUrls.add(normalizedUrl);

      const pending = chrome.runtime.sendMessage({
        type: 'MANIFEST_RESOURCE_FOUND',
        url: normalizedUrl,
        contentType: mime
      });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) {}
  }

  window.addEventListener('message', (event) => {
    if (
      event.source !== window
      || event.data?.source !== MAIN_WORLD_SOURCE
      || event.data?.type !== MAIN_WORLD_MESSAGE
    ) return;

    reportManifest(event.data.url, event.data.contentType);
  });

  try {
    performance.getEntriesByType('resource').forEach((entry) => reportManifest(entry.name));
    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => reportManifest(entry.name));
    });
    observer.observe({ type: 'resource', buffered: true });
  } catch (_) {}
})();

// Todos los marcos responden: así se sabe qué reproductor sigue en la página y se ve.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'AURION_FRAME_STATE') {
    sendResponse({ visible: window.innerWidth > 1 && window.innerHeight > 1 });
  }
  return false;
});

if (window.top !== window) {
  // EJECUCIÓN EN IFRAMES: Detectar resolución nativa y fuentes <video src="http..."> directas
  let lastReportedSrc = '';

  function checkNativeVideoAndSource() {
    // Si este iframe es un embed de MEGA, notificar SOLO si el vídeo tiene vista previa real reproducible
    const href = window.location.href || '';
    if (href.includes('mega.nz/embed/') && href.includes('#') && href !== lastReportedSrc) {
      const megaVideo = document.querySelector('video');
      const bodyTxt = (document.body?.innerText || '').toLowerCase();
      const isUnavailable = bodyTxt.includes('preview is not available') ||
                            bodyTxt.includes('vista previa no está disponible') ||
                            bodyTxt.includes('vista previa no disponible');

      if (megaVideo && !isUnavailable && (megaVideo.readyState >= 1 || megaVideo.src || megaVideo.currentSrc)) {
        lastReportedSrc = href;
        try {
          chrome.runtime.sendMessage({
            type: 'MEGA_EMBED_FOUND',
            url: href,
            resolution: megaVideo.videoHeight > 0 ? `${megaVideo.videoHeight}p` : 'Auto'
          });
        } catch (_) {}
      }
    }

    const v = document.querySelector('video');
    if (!v) return;

    if (v.videoHeight > 0) {
      window.top.postMessage({
        aurionType: 'NATIVE_RES_DETECTED',
        height: v.videoHeight,
        resolution: `${v.videoHeight}p`,
        src: v.currentSrc || v.src || '',
        frameUrl: window.location.href
      }, '*');
    }

    const src = v.currentSrc || v.src || '';
    if (src && src.startsWith('http') && !src.startsWith('blob:') && src !== lastReportedSrc) {
      lastReportedSrc = src;
      try {
        chrome.runtime.sendMessage({
          type: 'DOM_VIDEO_SRC_FOUND',
          url: src,
          frameUrl: window.location.href
        });
      } catch (_) {}
    }
  }

  document.addEventListener('loadedmetadata', checkNativeVideoAndSource, true);
  document.addEventListener('play', checkNativeVideoAndSource, true);
  document.addEventListener('playing', checkNativeVideoAndSource, true);
  setInterval(checkNativeVideoAndSource, 1200);

} else {
  // EJECUCIÓN EN LA VENTANA PRINCIPAL
  let activeMedia = null;
  let detectedStreams = [];
  let chosenUrl = '';
  let isHostMuted = false;
  let bar = null;
  let dismissed = false;
  let delivery = { url: '', state: 'idle', message: '' };

  const currentHostname = window.location.hostname;

  function syncMutedState(callback) {
    try {
      chrome.storage.local.get(['disabledHosts'], (res) => {
        const list = res?.disabledHosts || [];
        isHostMuted = list.includes(currentHostname);
        if (isHostMuted) bar?.hide();
        if (typeof callback === 'function') callback(isHostMuted);
      });
    } catch (_) {
      if (typeof callback === 'function') callback(false);
    }
  }

  syncMutedState();

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.disabledHosts) {
        const newList = changes.disabledHosts.newValue || [];
        isHostMuted = newList.includes(currentHostname);
        if (isHostMuted) bar?.hide();
        else if (activeMedia) showMedia(activeMedia, detectedStreams);
      }
    });
  } catch (_) {}

  // Los streams de VOE, Streamtape, MixDrop, etc. se capturan directamente por red (.m3u8 / .mp4)
  // y MEGA se notifica desde dentro de su iframe solo cuando el vídeo es reproducible.

  // Al cambiar de servidor se pregunta qué vídeos siguen vigentes. Solo se vigila la
  // página cuando ya hay algo detectado.
  let playerWatcher = null;
  let refreshTimer = 0;

  function scheduleRefresh(delay) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      try {
        chrome.runtime.sendMessage({ type: 'AURION_REFRESH_MEDIA' })?.catch?.(() => {});
      } catch (_) {}
    }, delay);
  }

  function watchPlayers() {
    if (playerWatcher) return;
    const hasFrame = (node) => node.nodeType === 1
      && (node.tagName === 'IFRAME' || Boolean(node.querySelector('iframe')));
    playerWatcher = new MutationObserver((changes) => {
      const playerChanged = changes.some((change) => change.type === 'attributes'
        ? change.target.tagName === 'IFRAME'
        : [...change.addedNodes, ...change.removedNodes].some(hasFrame));
      if (!playerChanged) return;
      bar?.place();
      scheduleRefresh(400);
    });
    playerWatcher.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['src']
    });
    document.addEventListener('click', () => scheduleRefresh(700), true);
  }

  // EXTRACTOR DE ALTA PRECISIÓN PARA NOMBRE DE ANIME, TEMPORADA, ARCO Y EPISODIO
  // El encabezado de la página es igual en todos los episodios de una serie. La dirección no:
  // a veces lleva otro nombre, una errata o un número repetido.
  function readEpisodeHeading() {
    const lastNumber = window.location.pathname.match(/(\d{1,4})\/?$/)?.[1];

    for (const heading of document.querySelectorAll('h1')) {
      const text = (heading.textContent || '').replace(/\s+/g, ' ').trim();
      let match = text.match(/^(.+?)\s*:\s*(\d{1,2})x(\d{1,4})$/i);
      if (match) return { series: match[1], season: Number(match[2]), episode: Number(match[3]) };

      match = text.match(/^(?:Episodio|Cap[ií]tulo)\s+(\d{1,4})\b[^-–—]*\s[-–—]\s+(.+)$/i);
      if (match) return { series: match[2], season: 0, episode: Number(match[1]) };

      match = text.match(/^Ver\s+(.+?)\s+[-–—]\s+(\d{1,4})$/i);
      if (match) return { series: match[1], season: 0, episode: Number(match[2]) };

      match = text.match(/^(.+?)\s+(\d{1,4})$/);
      if (match && Number(match[2]) === Number(lastNumber)) {
        return { series: match[1], season: 0, episode: Number(match[2]) };
      }
    }
    return null;
  }

  function getCleanMediaTitle() {
    const heading = readEpisodeHeading();
    if (heading) {
      let name = heading.series.replace(/[([{](?:Sub|Lat|Cast|1080|720|HD|TV)[^)\]}]*[)\]}]/gi, ' ')
        .replace(/\s+/g, ' ').trim();
      const saysSeason = /\b(?:season|temporada)\s*\d|\d(?:st|nd|rd|th)\s+season\b/i.test(name);
      if (heading.season > 1 && !saysSeason) name += ` Season ${heading.season}`;
      return `${name} - Ep ${heading.episode}`;
    }

    let rawSeriesName = '';
    let detectedEp = null;
    let detectedSeason = null;

    // 1. Leer el nombre oficial de la serie desde el DOM / Breadcrumbs del portal
    const seriesSelectors = [
      'nav.Brdcrmb a[href*="/anime/"]',
      '.breadcrumb a[href*="/anime/"]',
      '.epi-nav a[href*="/anime/"]',
      'h1.Title',
      '.anime-title',
      '.ep-title',
      '.info-content h1'
    ];

    const forbiddenGeneric = ['inicio', 'home', 'animes', 'anime', 'ver anime', 'episodios', 'lista de episodios', 'online'];

    for (const sel of seriesSelectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const txt = (el.innerText || el.textContent || '').trim();
        if (txt.length > 2 && !forbiddenGeneric.includes(txt.toLowerCase())) {
          rawSeriesName = txt;
          break;
        }
      }
      if (rawSeriesName) break;
    }

    // 2. Extraer desde la URL canónica (Temporada, Arco y Episodio)
    try {
      let path = (window.top?.location?.pathname || window.location.pathname || '');
      while (path.endsWith('/')) path = path.slice(0, -1);
      const segments = path.split('/').filter(Boolean);

      // Direcciones del tipo /nombre-de-la-serie/11/
      const lastSegment = segments[segments.length - 1] || '';
      const seriesSegment = segments[segments.length - 2] || '';
      if (/^\d{1,4}$/.test(lastSegment) && /[a-z]{3}/i.test(seriesSegment)
        && !['episodio', 'ver', 'watch', 'anime', 'cap', 'capitulo'].includes(seriesSegment.toLowerCase())) {
        detectedEp = parseInt(lastSegment, 10);
      }

      let targetSlug = '';
      const validFolders = ['episodio', 'ver', 'watch', 'anime', 'cap', 'capitulo'];
      const epIndex = segments.findIndex(s => validFolders.includes(s.toLowerCase()));
      if (epIndex !== -1 && segments[epIndex + 1]) {
        targetSlug = segments[epIndex + 1];
      } else if (segments.length > 0) {
        targetSlug = segments[segments.length - 1];
      }

      if (targetSlug.toLowerCase().endsWith('.html')) {
        targetSlug = targetSlug.slice(0, -5);
      }

      if (targetSlug && targetSlug.length > 2) {
        const sMatch = targetSlug.match(/[-_](?:s|season[-_]?|temporada[-_]?)(\d{1,2})/i);
        if (sMatch) detectedSeason = parseInt(sMatch[1], 10);

        const xMatch = targetSlug.match(/[-_](\d{1,2})x(\d{1,4})/i);
        if (xMatch) {
          detectedSeason = parseInt(xMatch[1], 10);
          detectedEp = parseInt(xMatch[2], 10);
        } else {
          const cMatch = targetSlug.match(/[-_](?:cap|capitulo|ep|episodio)?[-_]?(\d{1,4})(?!.)/i);
          if (cMatch && detectedEp === null) detectedEp = parseInt(cMatch[1], 10);
        }

        if (!rawSeriesName) {
          let baseName = targetSlug
            .replace(/^ver[-_]/i, '')
            .replace(/[-_]\d{1,2}x\d{1,4}.*/gi, '')
            .replace(/[-_](?:cap|capitulo|ep|episodio)?[-_]?\d{1,4}(?!.)/gi, '')
            .replace(/[-_]+/g, ' ')
            .trim();

          baseName = baseName.replace(/\b\w/g, c => c.toUpperCase());
          if (baseName.length > 2 && !forbiddenGeneric.includes(baseName.toLowerCase())) {
            rawSeriesName = baseName;
          }
        }
      }
    } catch (_) {}

    // 3. Fallback a document.title
    const pageTitle = document.title || '';
    if (!rawSeriesName) {
      rawSeriesName = pageTitle;
    }

    const combinedText = rawSeriesName + ' ' + pageTitle;
    if (detectedEp === null) {
      let epInTitle = combinedText.match(/(?:Episodio|Capitulo|Capítulo|Episode|Cap|Ep)\s*(\d{1,4})/i);
      if (!epInTitle) epInTitle = combinedText.match(/\b(\d{1,2})[xX](\d{1,4})\b/);

      if (epInTitle) {
        if (epInTitle[2]) {
          detectedSeason = detectedSeason || parseInt(epInTitle[1], 10);
          detectedEp = parseInt(epInTitle[2], 10);
        } else {
          detectedEp = parseInt(epInTitle[1], 10);
        }
      } else {
        let endNum = rawSeriesName.match(/\s+-\s*(\d{1,4})(?!.)/);
        if (!endNum) endNum = rawSeriesName.match(/\s+(\d{1,3})(?!.)/);
        if (endNum) detectedEp = parseInt(endNum[1], 10);
      }
    }

    // Detectar temporada explícita en el texto
    if (!detectedSeason) {
      // "2nd Season 12" es la temporada 2, episodio 12.
      let seaInTxt = combinedText.match(/(\d{1,2})(?:st|nd|rd|th)\s*season/i);
      if (!seaInTxt) seaInTxt = combinedText.match(/(?:temporada|season)\s*(\d{1,2})/i);
      if (seaInTxt) detectedSeason = parseInt(seaInTxt[1], 10);
    }

    // Limpiar coletillas de webs de streaming conservando Arcos y Temporadas
    let cleanTitle = rawSeriesName
      .replace(/^(Ver\s*Anime|Ver\s*Pelicula|Ver\s*Película|Ver|Watch|Descargar|Download)\s*[:\-–—]*\s*/i, '')
      .replace(/\s+(Sub\s*Español|Español\s*Latino|Castellano|Latino|HD|FHD|Online|Gratis|en\s*AnimeFLV|en\s*JKAnime|AnimeFLV|JKAnime|AnimeOnlineNinja|Anime\s*Online\s*Ninja|TioAnime|Monoschinos|Ver\s*Anime).*/i, '')
      .replace(/(?:[\s\-_:]+(?:Episodio|Capitulo|Capítulo|Episode|Cap|Ep)[\s\-_]*\d{1,4}).*/i, '')
      .replace(/\b\d{1,2}[xX]\d{1,4}\b.*/i, '')
      .replace(/\s+-\s*\d{1,4}(?!.)/, '')
      .replace(/[\(\[\{](?:Sub|Lat|Cast|1080|720|HD|TV).*?[\)\]\}]/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/[:\-_•·]+(?!.)/, '')
      .trim();

    if (detectedEp !== null) {
      const trailingEpRegex = new RegExp('\\s+' + detectedEp + '(?!.)');
      if (trailingEpRegex.test(cleanTitle)) {
        cleanTitle = cleanTitle.replace(trailingEpRegex, '').trim();
      }
    }

    if (detectedSeason && detectedSeason > 1) {
      cleanTitle = cleanTitle.replace(new RegExp('\\bS0?' + detectedSeason + '\\b', 'i'), 'Season ' + detectedSeason);
      const sRegex = new RegExp('(?:season|temporada)\\s*' + detectedSeason + '|\\b' + detectedSeason + '(?:st|nd|rd|th)?\\s*season', 'i');
      if (!sRegex.test(cleanTitle)) {
        cleanTitle = cleanTitle + ' Season ' + detectedSeason;
      }
    }

    if (cleanTitle.length > 1 && detectedEp !== null) {
      return cleanTitle + ' - Ep ' + detectedEp;
    }
    return cleanTitle || 'Episodio';
  }

  function renderBar() {
    if (!bar || !activeMedia) return;
    const current = delivery.url === activeMedia.url ? delivery : { state: 'idle', message: '' };
    bar.render({
      title: getCleanMediaTitle(),
      media: activeMedia,
      list: detectedStreams,
      state: current.state,
      message: current.message
    });
  }

  async function sendActiveMedia() {
    const media = activeMedia;
    if (!media) return;
    delivery = { url: media.url, state: 'sending', message: '' };
    renderBar();

    let result = null;
    try {
      result = await chrome.runtime.sendMessage({
        type: 'AURION_ENQUEUE',
        payload: {
          page_title: getCleanMediaTitle(),
          page_url: media.pageUrl || window.location.href,
          stream_url: media.url,
          protocol: media.protocol || 'http',
          resolution: media.resolution || 'Auto',
          bytes: media.bytes || 0
        }
      });
    } catch (_) {
      // La extensión se recargó con esta pestaña abierta.
      result = { ok: false, reload: true };
    }

    if (result?.ok) {
      delivery = { url: media.url, state: 'sent', message: '' };
    } else {
      let message = 'Aurion no ha aceptado este vídeo';
      if (result?.reload) message = 'Recarga la página y prueba otra vez';
      else if (result?.offline) message = 'Abre Aurion y prueba otra vez';
      delivery = { url: media.url, state: 'error', message };
    }
    renderBar();
  }

  function clearMedia() {
    activeMedia = null;
    detectedStreams = [];
    chosenUrl = '';
    bar?.hide();
  }

  function showMedia(media, list = []) {
    if (!media || !media.url) return;
    watchPlayers();
    detectedStreams = list.length > 0 ? list : [media];
    activeMedia = detectedStreams.find(x => x.url === chosenUrl) || media;

    syncMutedState((muted) => {
      if (muted || dismissed || !activeMedia || !document.body) return;
      bar ||= AurionPlayerBar.create({
        onSend: sendActiveMedia,
        onChoose: (index) => {
          if (!detectedStreams[index]) return;
          activeMedia = detectedStreams[index];
          chosenUrl = activeMedia.url;
          renderBar();
        },
        onClose: () => {
          dismissed = true;
          bar.hide();
        }
      });
      renderBar();
      bar.show();
    });
  }

  // La página puede recolocar el reproductor sin avisar.
  setInterval(() => bar?.place(), 2000);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'AURION_MEDIA_DETECTED') {
      if (msg.media) showMedia(msg.media, msg.mediaList || []);
      else clearMedia();
    } else if (msg.type === 'AURION_CLEAN_TITLE') {
      sendResponse({ title: getCleanMediaTitle() });
    }
    return false;
  });

  window.addEventListener('message', (event) => {
    // Ignorar postMessage del propio sitio: solo aceptamos señales de iframes reales.
    if (event.source === window || !/^https?:\/\//i.test(event.origin)) return;

    if (event.data?.aurionType === 'NATIVE_RES_DETECTED') {
      try {
        const frameUrl = new URL(String(event.data.frameUrl || ''));
        const newRes = String(event.data.resolution || '');
        if (
          frameUrl.origin !== event.origin
          || !/^\d{3,4}p$/.test(newRes)
        ) return;

        // Lo que se está viendo no siempre es la mejor calidad: no sustituye a la anunciada.
        // Pero si lo que se ve es el propio archivo, su calidad es esa y no la que sugiera la dirección.
        const isThisFile = activeMedia?.protocol === 'http' && event.data.src === activeMedia.url;
        if (activeMedia && activeMedia.resolution !== newRes
          && (isThisFile || !activeMedia.resolution || activeMedia.resolution === 'Auto')) {
          activeMedia.resolution = newRes;
          renderBar();
        }
      } catch (_) {
        return;
      }
    }
  });
}