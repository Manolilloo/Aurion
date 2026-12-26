/*
 * Va solo en la página principal de una web de anime: pone nombre al episodio y enseña la barra.
 */
(() => {
  if (globalThis.__aurionPage) return;
  globalThis.__aurionPage = true;

  let activeMedia = null;
  let detectedStreams = [];
  let chosenUrl = '';
  let bar = null;
  let dismissed = false;
  let delivery = { url: '', state: 'idle', message: '' };
  let watching = null;           // lo que se ve ahora mismo: { src, resolution, origin }
  const watchedQuality = new Map(); // dirección → calidad que se vio de verdad
  let placeTimer = 0;

  // La barra de antes de recargar la extensión ya no funciona.
  document.querySelectorAll('aurion-bar').forEach((old) => old.remove());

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
      if (match && Number(match[2]) === Number(lastNumber) && !/^(?:episodio|cap[ií]tulo)$/i.test(match[1])) {
        return { series: match[1], season: 0, episode: Number(match[2]) };
      }
    }
    // AnimeAV1 solo pone «Episodio 9» en su encabezado: el nombre está en el título de la pestaña
    const tab = (document.title || '').match(/^(.+?)\s+Episodio\s+(\d{1,4})\b.*\bAnimeAV1$/i);
    return tab ? { series: tab[1], season: 0, episode: Number(tab[2]) } : null;
  }

  // La portada, el buscador o el directorio también mueven vídeos, pero ninguno es un episodio.
  function isWatchPage() {
    const { pathname = '', search = '', hash = '' } = window.location;
    const path = pathname.toLowerCase().replace(/\/+$/, '');
    if (!path) return /^#!?\//.test(hash) || /[?&](?!(?:s|q|p|page|utm_\w+)=)\w+=/.test(search);
    return !/^\/(?:(?:home|inicio|directorio|animes?|browse|calendario|horario|emision|en-emision|populares?|peliculas?|movies|series|login|registro|perfil)(?:\/page\/\d+)?|(?:buscar|search|generos?|genres?)(?:\/.*)?)$/.test(path);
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

  // En las webs conocidas la barra es la de series_page.js mientras entienda la página
  const isTaken = () => Boolean(globalThis.AurionSeriesPage?.isActive());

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
          web_url: window.location.href,
          stream_url: media.url,
          protocol: media.protocol || 'http',
          resolution: media.resolution || 'Auto',
          bytes: media.bytes || 0,
          player_url: media.playerUrl || '',
          accept_language: media.language || '',
          players: await AurionPlayers.read(media)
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
      else if (result?.isEmpty) message = 'Vídeo vacío: prueba otro servidor';
      else if (result?.offline) message = 'Abre Aurion y prueba otra vez';
      delivery = { url: media.url, state: 'error', message };
    }
    renderBar();
  }

  function clearMedia() {
    activeMedia = null;
    detectedStreams = [];
    chosenUrl = '';
    watching = null;
    globalThis.AurionSeriesPage?.onMedia?.(null);
    hideBar();
  }

  function showMedia(media, list = []) {
    if (!media || !media.url) return;
    if (!isWatchPage()) return clearMedia();
    watchPlayers();
    detectedStreams = list.length > 0 ? list : [media];
    activeMedia = detectedStreams.find(x => x.url === chosenUrl) || media;

    applyWatchedQuality();
    if (isTaken()) globalThis.AurionSeriesPage.onMedia?.(activeMedia);
    if (dismissed || !document.body || isTaken()) return;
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
        hideBar();
      }
    });
    renderBar();
    bar.show();
    // La página puede recolocar el reproductor sin avisar.
    placeTimer ||= setInterval(keepInPlace, 2000);
  }

  // Aunque la barra sea la otra, lo que se está viendo se envía igual
  async function sendWatched() {
    await sendActiveMedia();
    return delivery;
  }

  globalThis.AurionPage = { sendWatched, hide: hideBar, refresh: () => { if (activeMedia) showMedia(activeMedia, detectedStreams); } };

  function hideBar() {
    clearInterval(placeTimer);
    placeTimer = 0;
    bar?.hide();
  }

  function keepInPlace() {
    if (!globalThis.chrome?.runtime?.id) hideBar();
    else if (!document.hidden) bar.place();
  }

  // Lo que se está viendo no siempre es la mejor calidad: no sustituye a la anunciada.
  // Pero si lo que se ve es el propio archivo, su calidad es esa y no la que sugiera la dirección.
  function applyWatchedQuality(isNew = false) {
    if (!activeMedia) return false;
    const { url, protocol, resolution, pageUrl } = activeMedia;
    const isThisFile = protocol === 'http' && watching?.src === url;
    // Lo visto antes de este aviso solo vale si es del mismo reproductor, no del servidor anterior.
    const isThisPlayer = Boolean(watching) && (isNew || `${pageUrl || ''}/`.startsWith(`${watching.origin}/`));
    if (isThisFile || (isThisPlayer && (!resolution || resolution === 'Auto'))) {
      watchedQuality.set(url, watching.resolution);
    }
    const seen = watchedQuality.get(url);
    if (!seen || seen === resolution) return false;
    activeMedia.resolution = seen;
    return true;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'AURION_MEDIA_DETECTED') {
      if (msg.media) showMedia(msg.media, msg.mediaList || []);
      else clearMedia();
    } else if (msg.type === 'AURION_OPENING') {
      if (delivery.state === 'sending') {
        delivery = { ...delivery, message: 'Abriendo Aurion' };
        renderBar();
      }
    } else if (msg.type === 'AURION_CLEAN_TITLE') {
      sendResponse({ title: getCleanMediaTitle(), isWatchPage: isWatchPage(), artwork: globalThis.AurionPlayerBar?.findArtwork() || '' });
    } else if (msg.type === 'AURION_PLAYERS') {
      AurionPlayers.read(msg.media).then((players) => sendResponse({ players }));
      return true;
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

        // Puede llegar antes que el aviso del vídeo: se guarda para entonces.
        watching = { src: String(event.data.src || ''), resolution: newRes, origin: event.origin };
        if (applyWatchedQuality(true)) renderBar();
      } catch (_) {
        return;
      }
    }
  });
})();
