importScripts("sites.js", "manifest_parser.js", "response_limits.js", "stream_classifier.js");

// La misma que en manifest.json: así se nota si el navegador sigue usando el código de antes.
const CODE_VERSION = '4.2.0';

const tabMediaData = {};
const processedTabUrls = {};
// Direcciones que son parte de otro vídeo ya listado: variantes, pistas y redirecciones.
const hiddenTabUrls = {};
const redirectedFrom = {};
const MAX_PROCESSED_URLS_PER_TAB = 500;

const VIDEO_STREAM_REGEX = /\.(m3u8|mpd)(\?|$)|[\/=](playlist|master|manifest|chunklist|index-f\d+)[^\/]*\.(m3u8|txt|mpd|urlset)/i;
const DIRECT_VIDEO_REGEX = /\.(mp4|webm|mkv)(\?|$)|\/get_video\?|\/dl\?.*mime=video|\/videoplayback\?/i;

// Páginas, no vídeos: un reproductor puede llamarse /e/abc/episodio.mp4 y ser HTML.
const DOCUMENT_REQUEST_TYPES = new Set(['main_frame', 'sub_frame']);

// Chrome duerme la extensión a los pocos segundos de no usarla y borra sus variables.
// Lo detectado se guarda en la sesión del navegador, que se vacía al cerrarlo.
const MEDIA_STATE_PREFIX = 'media:';

const mediaStateReady = (async () => {
  try {
    const stored = await chrome.storage.session.get(null);
    for (const [key, state] of Object.entries(stored || {})) {
      if (!key.startsWith(MEDIA_STATE_PREFIX) || !Array.isArray(state?.media)) continue;
      const tabId = key.slice(MEDIA_STATE_PREFIX.length);
      tabMediaData[tabId] = state.media;
      hiddenTabUrls[tabId] = new Set(state.hidden || []);
      processedTabUrls[tabId] = new Map(state.media.map((entry) => [entry.url, entry.bytes || 0]));
    }
  } catch (_) {}
})();

function saveTabMedia(tabId) {
  chrome.storage.session.set({
    [MEDIA_STATE_PREFIX + tabId]: {
      media: tabMediaData[tabId] || [],
      hidden: [...(hiddenTabUrls[tabId] || [])]
    }
  }).catch(() => {});
}

async function forgetTab(tabId) {
  await mediaStateReady;
  delete tabMediaData[tabId];
  delete processedTabUrls[tabId];
  delete hiddenTabUrls[tabId];
  delete redirectedFrom[tabId];
  chrome.storage.session.remove(MEDIA_STATE_PREFIX + tabId).catch(() => {});
}

function extractResolutionFromUrl(url) {
  const u = url.toLowerCase();
  if (/(?:[\/\._\-=])(2160|4k)(?:[\/\._\-=p]|$)/i.test(u)) return '4K';
  if (/(?:[\/\._\-=])(1440|2k)(?:[\/\._\-=p]|$)/i.test(u)) return '2K';
  if (/(?:[\/\._\-=])(1080)(?:[\/\._\-=p]|$)/i.test(u)) return '1080p';
  if (/(?:[\/\._\-=])(720)(?:[\/\._\-=p]|$)/i.test(u)) return '720p';
  if (/(?:[\/\._\-=])(480)(?:[\/\._\-=p]|$)/i.test(u)) return '480p';
  if (/(?:[\/\._\-=])(360)(?:[\/\._\-=p]|$)/i.test(u)) return '360p';
  return null;
}

function resolveServerName(url, protocol = 'http', contentType = '') {
  const u = url.toLowerCase();
  if (u.includes('streamwish') || u.includes('wishembed') || u.includes('wish')) return 'STREAMWISH';
  if (u.includes('filelions') || u.includes('lion')) return 'FILELIONS';
  if (u.includes('vidhide') || u.includes('peytone') || u.includes('ryderjet')) return 'VIDHIDE';
  if (u.includes('voe.sx') || u.includes('voe') || u.includes('launchrelay')) return 'VOE';
  if (u.includes('mp4upload')) return 'MP4UPLOAD';
  if (u.includes('streamtape') || u.includes('tapecontent')) return 'STREAMTAPE';
  if (u.includes('dood') || u.includes('d000d') || u.includes('ds2play')) return 'DOODSTREAM';
  if (u.includes('yourupload') || u.includes('vidcache')) return 'YOURUPLOAD';
  if (u.includes('ok.ru') || u.includes('okcdn') || u.includes('odnoklassniki')) return 'OKRU';
  if (u.includes('filemoon') || u.includes('moon') || u.includes('kerapoxy')) return 'FILEMOON';
  if (u.includes('lulustream') || u.includes('luluvdo')) return 'LULUSTREAM';
  if (u.includes('vidguard') || u.includes('vgfplay') || u.includes('listeamed')) return 'VIDGUARD';
  if (u.includes('mixdrop') || u.includes('mixdrp')) return 'MIXDROP';
  if (u.includes('fastream')) return 'FASTREAM';
  if (u.includes('uqload')) return 'UQLOAD';
  if (u.includes('upstream')) return 'UPSTREAM';
  if (u.includes('fembed') || u.includes('femax')) return 'FEMBED';
  if (u.includes('burstcloud')) return 'BURSTCLOUD';
  if (u.includes('pixeldrain')) return 'PIXELDRAIN';
  if (u.includes('gofile')) return 'GOFILE';
  if (u.includes('earnvids') || u.includes('sprintcdn') || u.includes('hglamioz')) return 'EARNVIDS';
  if (u.includes('playmate')) return 'PLAYMATE';
  if (u.includes('vixeo')) return 'VIXEO';
  const classification = classifyStreamUrl(url, contentType);
  if (protocol === 'dash' || classification.protocol === 'dash') return 'DASH STREAM';
  if (protocol === 'hls' || classification.protocol === 'hls') return 'HLS STREAM';
  return classification.sourceLabel;
}

// fetch() no permite fijar Referer ni Origin: Chrome los descarta sin avisar. Se añaden con
// una regla temporal que solo afecta a esta dirección y a las peticiones de la extensión.
let nextRefererRuleId = 1;

async function addRefererRule(url, refererUrl) {
  try {
    const target = new URL(url);
    const referer = new URL(refererUrl);
    if (!['http:', 'https:'].includes(referer.protocol)) return 0;

    const requestHeaders = [{ header: 'referer', operation: 'set', value: referer.origin + '/' }];
    if (referer.origin !== target.origin) {
      requestHeaders.push({ header: 'origin', operation: 'set', value: referer.origin });
    }

    target.hash = '';
    const id = nextRefererRuleId++;
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [{
        id,
        action: { type: 'modifyHeaders', requestHeaders },
        condition: {
          urlFilter: '|' + target.href,
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ['xmlhttprequest'],
          tabIds: [chrome.tabs.TAB_ID_NONE]
        }
      }]
    });
    return id;
  } catch (_) {
    return 0;
  }
}

async function fetchWithReferer(url, refererUrl, options) {
  const ruleId = await addRefererRule(url, refererUrl);
  try {
    return await fetch(url, options);
  } finally {
    if (ruleId) {
      chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
    }
  }
}

async function inspectManifest(url, refererUrl = '') {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return { res: 'Auto', bytes: 0 };
    }

    const resp = await fetchWithReferer(url, refererUrl, {
      method: 'GET',
      headers: { 'Accept': '*/*' },
      signal: controller.signal,
      redirect: 'follow'
    });

    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch (_) {}
      return { res: 'Auto', bytes: 0 };
    }

    const finalUrl = new URL(resp.url || url);
    if (!['http:', 'https:'].includes(finalUrl.protocol)) {
      try { await resp.body?.cancel(); } catch (_) {}
      return { res: 'Auto', bytes: 0 };
    }

    // El timeout permanece activo durante toda la lectura y el cuerpo tiene un límite estricto.
    const text = await readBoundedResponseText(resp, 2 * 1024 * 1024);

    return { ...parseMediaManifest(url, text), variants: parseHlsVariants(text, finalUrl.href) };
  } catch (_) {
    return { res: 'Auto', bytes: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

// El tamaño llega con las cabeceras, cuando la dirección ya se ha visto.
function updateKnownBytes(tabId, url, bytes) {
  const sizes = processedTabUrls[tabId];
  if (!(bytes > 0) || sizes.get(url) === bytes) return;
  sizes.set(url, bytes);

  const entry = (tabMediaData[tabId] || []).find((item) => item.url === url);
  if (!entry || entry.bytes === bytes) return;
  entry.bytes = bytes;
  saveTabMedia(tabId);
  notifyTab(tabId, entry.frameId);
}

function notifyTab(tabId, frameId = 0) {
  const mediaList = tabMediaData[tabId] || [];
  chrome.tabs.sendMessage(tabId, {
    type: 'AURION_MEDIA_DETECTED',
    media: mediaList[0] || null,
    mediaList,
    frameId
  }, { frameId: 0 }).catch(() => {});
}

// Marca las direcciones ocultas que valen con cualquier parámetro.
const ANY_QUERY = '*';

function withoutQuery(url) {
  return url.split(/[?#]/, 1)[0];
}

function isHiddenUrl(tabId, url) {
  const hidden = hiddenTabUrls[tabId];
  return Boolean(hidden) && (hidden.has(url) || hidden.has(ANY_QUERY + withoutQuery(url)));
}

function hideUrls(tabId, urls) {
  const hidden = hiddenTabUrls[tabId] ||= new Set();
  for (const url of urls) {
    if (hidden.size >= MAX_PROCESSED_URLS_PER_TAB) hidden.delete(hidden.values().next().value);
    hidden.add(url);
  }
}

// Las variantes se piden con otro token: se comparan sin parámetros, salvo que solo
// se distingan del manifiesto maestro precisamente por ellos.
function hideVariants(tabId, masterUrl, variants) {
  const master = withoutQuery(masterUrl);
  hideUrls(tabId, variants
    .filter((url) => url !== masterUrl)
    .map((url) => (withoutQuery(url) === master ? url : ANY_QUERY + withoutQuery(url))));
}

// Pregunta al documento que pidió el vídeo si sigue en la página y si se ve.
async function getDocumentState(tabId, documentId) {
  if (!documentId) return 'visible';
  let timer;
  try {
    const reply = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: 'AURION_FRAME_STATE' }, { documentId }),
      new Promise((resolve) => { timer = setTimeout(resolve, 500); })
    ]);
    return reply?.visible === false ? 'hidden' : 'visible';
  } catch (_) {
    // Nadie responde: o ya no existe, o se abrió antes de recargar la extensión.
    try {
      await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        func: () => true
      });
      return 'visible';
    } catch (_) {
      return 'gone';
    }
  } finally {
    clearTimeout(timer);
  }
}

function compareMedia(states) {
  const protocolRank = { dash: 3, hls: 2 };
  const rank = (entry) => [
    states.get(entry.documentId) === 'hidden' ? 0 : 1,
    protocolRank[entry.protocol] || 1,
    entry.resolution !== 'Auto' ? 1 : 0,
    entry.timestamp
  ];
  return (a, b) => {
    const left = rank(a);
    const right = rank(b);
    const index = left.findIndex((value, i) => value !== right[i]);
    return index < 0 ? 0 : right[index] - left[index];
  };
}

/*
 * Al cambiar de servidor, la web quita un reproductor y pone otro. Se olvida lo que
 * pidió el que ya no está y se deja primero lo que se está viendo.
 */
async function refreshTabMedia(tabId) {
  await mediaStateReady;
  const known = tabMediaData[tabId];
  if (!known || known.length === 0) return false;

  const documents = [...new Set(known.map((entry) => entry.documentId))];
  const states = new Map(await Promise.all(
    documents.map(async (id) => [id, await getDocumentState(tabId, id)])
  ));

  const current = tabMediaData[tabId];
  if (!current) return false;
  const before = current.map((entry) => entry.url).join('\n');
  const next = current.filter((entry) => {
    if (states.get(entry.documentId) !== 'gone') return !isHiddenUrl(tabId, entry.url);
    // Si se vuelve a ese servidor, su vídeo debe poder detectarse otra vez.
    processedTabUrls[tabId]?.delete(entry.url);
    return false;
  });
  tabMediaData[tabId] = next.sort(compareMedia(states)).slice(0, 12);
  if (tabMediaData[tabId].map((entry) => entry.url).join('\n') === before) return false;
  saveTabMedia(tabId);
  return true;
}

async function addMediaEntry(tabId, entry) {
  const others = (tabMediaData[tabId] || []).filter((item) => item.url !== entry.url);
  tabMediaData[tabId] = [entry, ...others];
  await refreshTabMedia(tabId);
  saveTabMedia(tabId);
  notifyTab(tabId, entry.frameId);
}

async function registerDetectedStream(tabId, frameId, rawUrl, initiator = '', knownBytes = 0, isManifestHint = false, contentType = '', documentId = undefined) {
  if (tabId < 0 || shouldIgnoreMediaUrl(rawUrl, contentType)) return;
  await sitesReady;
  if (!siteTabs.has(tabId)) return;

  // Forzar master.m3u8 para desbloquear siempre la pista 1080p de máxima velocidad
  let effectiveUrl = rawUrl;
  if (/index-f\d+-[^\.]+\.m3u8/i.test(effectiveUrl)) {
    effectiveUrl = effectiveUrl.replace(/index-f\d+-[^\.]+\.m3u8/i, 'master.m3u8');
  }

  const classification = classifyStreamUrl(effectiveUrl, contentType);
  if (classification.isAudioOnly || isHiddenUrl(tabId, effectiveUrl)) return;

  const isManifest = isManifestHint || classification.isManifest || VIDEO_STREAM_REGEX.test(effectiveUrl);
  // En un manifiesto, la cabecera da el tamaño de la lista y no el del vídeo.
  const videoBytes = isManifest ? 0 : knownBytes;

  if (!processedTabUrls[tabId]) processedTabUrls[tabId] = new Map();
  const seenUrls = processedTabUrls[tabId];
  if (seenUrls.has(effectiveUrl)) {
    updateKnownBytes(tabId, effectiveUrl, videoBytes);
    return;
  }
  if (seenUrls.size >= MAX_PROCESSED_URLS_PER_TAB) {
    const oldestUrl = seenUrls.keys().next().value;
    if (oldestUrl !== undefined) seenUrls.delete(oldestUrl);
  }
  seenUrls.set(effectiveUrl, videoBytes);

  // Un iframe aislado se identifica como "null", que no sirve como página de origen.
  if (!/^https?:/i.test(initiator || '')) initiator = '';
  let pageUrl = initiator;
  try {
    const currentTab = await chrome.tabs.get(tabId);
    if (!pageUrl && currentTab && currentTab.url) pageUrl = currentTab.url;
  } catch (_) {}

  // Hay listas HLS que se llaman .txt; si no se pueden leer, siguen siendo HLS.
  let streamProtocol = isManifest && classification.protocol === 'http' ? 'hls' : classification.protocol;
  let probe = { res: 'Auto', bytes: videoBytes };

  if (isManifest) {
    const mProbe = await inspectManifest(effectiveUrl, initiator || pageUrl);
    if (mProbe.protocol === 'hls' || mProbe.protocol === 'dash') {
      streamProtocol = mProbe.protocol;
    }
    if (mProbe.res !== 'Auto') probe.res = mProbe.res;
    if (mProbe.bytes > 0) probe.bytes = mProbe.bytes;
    if (mProbe.variants?.length) hideVariants(tabId, effectiveUrl, mProbe.variants);
  } else if (probe.bytes === 0) {
      const headController = new AbortController();
      const headTimeout = setTimeout(() => headController.abort(), 3000);
      try {
        const headResp = await fetchWithReferer(effectiveUrl, pageUrl, {
          method: 'HEAD',
          signal: headController.signal,
          redirect: 'follow'
        });
        const cl = headResp.headers.get('content-length');
        if (cl && parseInt(cl, 10) > 0) probe.bytes = parseInt(cl, 10);
      } catch (_) {
      } finally {
        clearTimeout(headTimeout);
      }
      probe.bytes = seenUrls.get(effectiveUrl) || probe.bytes;
  }

  if (probe.res === 'Auto') {
    const urlRes = extractResolutionFromUrl(effectiveUrl);
    if (urlRes) probe.res = urlRes;
  }

  // Mientras se consultaba, el maestro pudo revelar que esto era una de sus partes.
  if (isHiddenUrl(tabId, effectiveUrl)) return;
  hideUrls(tabId, redirectedFrom[tabId]?.get(effectiveUrl) || []);

  await addMediaEntry(tabId, {
    url: effectiveUrl,
    source: resolveServerName(effectiveUrl, streamProtocol, contentType),
    protocol: streamProtocol,
    kind: classification.kind,
    resolution: probe.res,
    bytes: probe.bytes,
    pageUrl: initiator || pageUrl,
    frameId: frameId,
    documentId,
    timestamp: Date.now()
  });
}

// El vídeo de MEGA va cifrado y no pasa por la red como tal: se envía su reproductor.
async function registerMegaEmbed(sender, rawUrl, resolution) {
  await sitesReady;
  if (!siteTabs.has(sender.tab.id)) return;
  const embed = new URL(String(rawUrl || ''));
  const page = new URL(sender.url);
  const isMegaHost = page.hostname === 'mega.nz' || page.hostname.endsWith('.mega.nz');
  if (!isMegaHost || page.protocol !== 'https:' || embed.origin !== page.origin) return;

  await addMediaEntry(sender.tab.id, {
    url: embed.href,
    source: 'MEGA',
    protocol: 'http',
    kind: 'unknown',
    resolution: /^\d{3,4}p$/.test(resolution) ? resolution : 'Auto',
    bytes: 0,
    pageUrl: sender.tab.url || embed.href,
    frameId: sender.frameId || 0,
    documentId: sender.documentId,
    timestamp: Date.now()
  });
}

// CAPA 1: Patrones directos en URL
function onRequest(details) {
  const { url, tabId, frameId, initiator, type, documentId } = details;
  if (isOtherTab(tabId) || DOCUMENT_REQUEST_TYPES.has(type) || shouldIgnoreMediaUrl(url)) return;

  const classification = classifyStreamUrl(url);
  const isManifest = classification.isManifest || VIDEO_STREAM_REGEX.test(url);
  if (isManifest || classification.isVideoCandidate) {
    registerDetectedStream(tabId, frameId, url, initiator, 0, isManifest, '', documentId);
  }
}

// Una redirección es el mismo vídeo con otra dirección: se queda la definitiva.
function onRedirect(details) {
  const { url, redirectUrl, tabId, type } = details;
  if (isOtherTab(tabId) || DOCUMENT_REQUEST_TYPES.has(type) || url === redirectUrl) return;

  const aliases = redirectedFrom[tabId];
  // Un vídeo puede empezar en una dirección que no lo parece: con "media" basta.
  if (type !== 'media' && !processedTabUrls[tabId]?.has(url) && !aliases?.has(url)) return;
  const origins = [url, ...(aliases?.get(url) || [])];
  const map = redirectedFrom[tabId] ||= new Map();
  if (map.size >= MAX_PROCESSED_URLS_PER_TAB) map.delete(map.keys().next().value);
  map.set(redirectUrl, origins);
}

// CAPA 2: Inspección de cabeceras MIME
function onHeaders(details) {
  const { url, tabId, frameId, initiator, responseHeaders, documentId } = details;
  if (isOtherTab(tabId) || !responseHeaders) return;

  let contentType = '';
  let contentLength = 0;

  for (const h of responseHeaders) {
    const name = (h.name || '').toLowerCase();
    if (name === 'content-type') contentType = (h.value || '').toLowerCase();
    else if (name === 'content-length') contentLength = parseInt(h.value || '0', 10) || 0;
    else if (name === 'content-range' && h.value && h.value.includes('/')) {
      const total = parseInt(h.value.split('/').pop(), 10);
      if (total > contentLength) contentLength = total;
    }
  }

  if (shouldIgnoreMediaUrl(url, contentType)) return;

  const classification = classifyStreamUrl(url, contentType);
  const isVideoMime = contentType.startsWith('video/');
  const isLargeBinaryVideo = (contentType === 'application/octet-stream' && contentLength > 10 * 1024 * 1024);

  if (classification.isAudioOnly) return;
  if (
    classification.isManifest
    || (classification.isVideoCandidate && isVideoMime && contentLength > 1500 * 1024)
    || isLargeBinaryVideo
  ) {
    registerDetectedStream(
      tabId,
      frameId,
      url,
      initiator,
      contentLength,
      classification.isManifest,
      contentType,
      documentId
    );
  }
}

async function readFont(name) {
  if (!/^[a-z0-9-]+$/.test(String(name))) return '';
  try {
    const response = await fetch(chrome.runtime.getURL(`fonts/${name}.woff2`));
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  } catch (_) {
    return '';
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'MANIFEST_RESOURCE_FOUND' && sender.tab) {
    try {
      const parsed = new URL(String(msg.url || ''));
      const contentType = typeof msg.contentType === 'string'
        ? msg.contentType.slice(0, 256)
        : '';
      const classification = classifyStreamUrl(parsed.href, contentType);
      if (
        !['http:', 'https:'].includes(parsed.protocol)
        || !classification.isManifest
      ) return false;

      registerDetectedStream(
        sender.tab.id,
        sender.frameId || 0,
        parsed.href,
        sender.url || sender.tab.url || '',
        0,
        true,
        contentType,
        sender.documentId
      );
    } catch (_) {}
    return false;
  }

  if (msg.type === 'AURION_ENQUEUE') {
    const payload = msg.payload;
    const isOurs = sender.tab || sender.url?.startsWith(chrome.runtime.getURL(''));
    if (!isOurs || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      sendResponse({ ok: false, error: 'Datos de descarga no válidos' });
      return false;
    }

    deliverToAurion('/api/enqueue', payload, sender.tab?.id).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({
        ok: false,
        offline: !error?.status,
        error: error instanceof Error ? error.message : 'No se pudo enviar a Aurion'
      })
    );
    return true;
  }

  if (msg.type === 'GET_MEDIA_INFO') {
    refreshTabMedia(msg.tabId).then(() => sendResponse({ mediaList: tabMediaData[msg.tabId] || [] }));
    return true;
  }

  if (msg.type === 'AURION_FONTS' && Array.isArray(msg.files)) {
    Promise.all(msg.files.slice(0, 4).map(readFont)).then((fonts) => sendResponse({ fonts }));
    return true;
  }

  // El panel de la barra del navegador enciende o apaga la web que se está viendo.
  if (msg.type === 'AURION_SET_SITE' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    setSite(msg.tabId, msg.host, msg.isOn === true).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'AURION_OPEN_YOUTUBE') {
    openInAurion(msg.url, sender.tab?.id).then(sendResponse);
    return true;
  }

  if (msg.type === 'AURION_REFRESH_MEDIA' && sender.tab) {
    refreshTabMedia(sender.tab.id).then((changed) => {
      if (changed) notifyTab(sender.tab.id);
    });
    return false;
  }

  if (msg.type === 'MEGA_EMBED_FOUND' && sender.tab) {
    registerMegaEmbed(sender, msg.url, String(msg.resolution || '')).catch(() => {});
    return false;
  }

  if (msg.type === 'DOM_VIDEO_SRC_FOUND' && sender.tab) {
    if (typeof msg.url === 'string' && /^https?:\/\//i.test(msg.url) && msg.url.length <= 8192) {
      registerDetectedStream(sender.tab.id, sender.frameId || 0, msg.url, msg.frameUrl, 0, msg.url.includes('.m3u8'), '', sender.documentId);
    }
    return false;
  }

  if (msg.type === 'AURION_SYNC_YOUTUBE_COOKIES') {
    syncYoutubeCookiesToAurion().then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  return false;
});

// ========================================================
// YOUTUBE: ABRIR EN AURION
// ========================================================
const YOUTUBE_PAGES = 'https://www.youtube.com/*';
const YOUTUBE_LINKS = ['watch*', 'shorts/*', 'live/*', 'playlist*'].map((path) => `https://www.youtube.com/${path}`);

async function openInAurion(rawUrl, tabId) {
  const link = AurionSites.readYoutubeLink(rawUrl);
  if (!link) return { ok: false };
  try {
    await deliverToAurion('/api/open_youtube', { url: link.url }, tabId);
    return { ok: true };
  } catch (error) {
    // Un Aurion abierto desde antes de actualizarse aún no conoce esta petición.
    return { ok: false, offline: !error?.status, isOld: error?.status === 404 };
  }
}

async function setYoutubeMenu() {
  const { youtubeEnabled } = await chrome.storage.local.get(['youtubeEnabled']) || {};
  await chrome.contextMenus.removeAll();
  if (youtubeEnabled === false) return;
  const title = 'Abrir en Aurion';
  chrome.contextMenus.create({ id: 'youtube-link', title, contexts: ['link'], documentUrlPatterns: [YOUTUBE_PAGES], targetUrlPatterns: YOUTUBE_LINKS });
  chrome.contextMenus.create({ id: 'youtube-page', title, contexts: ['page', 'video'], documentUrlPatterns: YOUTUBE_LINKS });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const result = await openInAurion(info.linkUrl || info.pageUrl, tab?.id);
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'AURION_YOUTUBE_RESULT', result }, { frameId: 0 }).catch(() => {});
});

chrome.runtime.onInstalled.addListener(async () => {
  setYoutubeMenu();
  // Las pestañas de YouTube que ya estaban abiertas no vuelven a cargar los scripts solas.
  const tabs = await chrome.tabs.query({ url: YOUTUBE_PAGES });
  for (const tab of tabs) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['sites.js', 'youtube.js'] }).catch(() => {});
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.youtubeEnabled) setYoutubeMenu();
});

// ========================================================
// SOLO EN LAS WEBS DE ANIME
// ========================================================
// Mientras no hay ninguna abierta, la extensión no escucha nada y Chrome la deja dormida.
// Al despertar hay que apuntarse a los avisos enseguida, antes de saber qué pestañas hay:
// si no, se perdería el que la ha despertado. Si luego no hace falta, se quitan.
const siteTabs = new Set();
let siteSettings = {};
let areSitesKnown = false;
let isWatching = false;

const isOtherTab = (tabId) => tabId < 0 || (areSitesKnown && !siteTabs.has(tabId));

const VIDEO_REQUESTS = { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'object', 'other'] };
const WATCHED_EVENTS = [
  [chrome.webRequest.onBeforeRequest, onRequest, VIDEO_REQUESTS],
  [chrome.webRequest.onBeforeRedirect, onRedirect, VIDEO_REQUESTS],
  [chrome.webRequest.onHeadersReceived, onHeaders,
    { ...VIDEO_REQUESTS, types: [...VIDEO_REQUESTS.types, 'sub_frame'] }, ['responseHeaders']],
  [chrome.webNavigation.onCommitted, onDocument],
  [chrome.tabs.onUpdated, onTabUpdated],
  [chrome.tabs.onRemoved, leaveTab]
];

function setWatching(isNeeded) {
  if (isNeeded === isWatching) return;
  isWatching = isNeeded;
  for (const [event, listener, ...options] of WATCHED_EVENTS) {
    if (isNeeded) event.addListener(listener, ...options);
    else event.removeListener(listener);
  }
}

function enterTab(tabId) {
  siteTabs.add(tabId);
  if (areSitesKnown) setWatching(true);
}

function leaveTab(tabId) {
  if (areSitesKnown && !siteTabs.has(tabId)) return;
  siteTabs.delete(tabId);
  forgetTab(tabId);
  if (areSitesKnown && !siteTabs.size) setWatching(false);
}

const isPage = (details) => details.frameId === 0 || details.frameType === 'outermost_frame';

async function onSiteNavigation(details) {
  if (!isPage(details)) return;
  await sitesReady;
  if (!AurionSites.isSiteUrl(details.url, siteSettings)) return;
  enterTab(details.tabId);
  sayHello();
}

// Los reproductores son de otras webs: se entra en los marcos de la pestaña, no en los de su dominio.
async function onDocument(details) {
  await sitesReady;
  const { tabId, documentId, frameId, url } = details;
  if (!isPage(details)) {
    if (siteTabs.has(tabId)) injectInto(tabId, documentId, false);
  } else if (AurionSites.isSiteUrl(url, siteSettings)) {
    enterTab(tabId);
    injectInto(tabId, documentId, true);
  } else if (frameId === 0) {
    leaveTab(tabId);
  }
}

async function onTabUpdated(tabId, changeInfo) {
  if (isOtherTab(tabId)) return;
  if (changeInfo.status === 'loading') forgetTab(tabId);
  if (changeInfo.status !== 'complete') return;
  await sitesReady;
  if (siteTabs.has(tabId)) fillMissingFrames(tabId);
}

async function injectInto(tabId, documentId, isTop) {
  const target = { tabId, documentIds: [documentId] };
  const files = isTop ? ['frame.js', 'player_bar.js', 'content.js'] : ['frame.js'];
  await Promise.allSettled([
    chrome.scripting.executeScript({ target, files: ['page_network_observer.js'], world: 'MAIN', injectImmediately: true }),
    chrome.scripting.executeScript({ target, files, injectImmediately: true })
  ]);
}

// Pestañas que ya estaban abiertas al instalarla, y marcos que llegaron mientras despertaba.
async function fillMissingFrames(tabId) {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => globalThis.__aurionFrame === true,
      injectImmediately: true
    });
    await Promise.all(frames.filter((frame) => !frame.result)
      .map((frame) => injectInto(tabId, frame.documentId, frame.frameId === 0)));
  } catch (_) {
    // La pestaña se ha cerrado o está descargada: entrará al navegar.
  }
}

async function findSiteTabs() {
  siteSettings = await chrome.storage.local.get(['disabledHosts', 'customHosts']) || {};
  const tabs = await chrome.tabs.query({});
  const found = tabs.filter((tab) => AurionSites.isSiteUrl(tab.pendingUrl || tab.url, siteSettings));
  return new Set(found.map((tab) => tab.id));
}

const onCustomSiteNavigation = (details) => onSiteNavigation(details);

function listenToCustomSites() {
  chrome.webNavigation.onBeforeNavigate.removeListener(onCustomSiteNavigation);
  const url = (siteSettings.customHosts || []).map((host) => ({ hostSuffix: host }));
  if (url.length) chrome.webNavigation.onBeforeNavigate.addListener(onCustomSiteNavigation, { url });
}

const sitesReady = (async () => {
  try {
    const [tabs] = await Promise.all([findSiteTabs(), mediaStateReady]);
    tabs.forEach((tabId) => siteTabs.add(tabId));
    listenToCustomSites();
  } finally {
    areSitesKnown = true;
    setWatching(siteTabs.size > 0);
  }
  siteTabs.forEach(fillMissingFrames);
})().catch(() => {});

setWatching(true);
chrome.webNavigation.onBeforeNavigate.addListener(onSiteNavigation, {
  url: AurionSites.ANIME_SITES.map((name) => ({ hostContains: name }))
});

async function setSite(tabId, rawHost, isOn) {
  await sitesReady;
  const host = AurionSites.readHost(`https://${rawHost}`);
  if (!host) throw new Error('Dirección no válida');
  const without = (list) => (list || []).filter((known) => (
    !AurionSites.isHostIn(host, [known]) && !AurionSites.isHostIn(AurionSites.readHost(`https://${known}`), [host])
  ));
  const next = { disabledHosts: without(siteSettings.disabledHosts), customHosts: without(siteSettings.customHosts) };
  if (isOn && !AurionSites.isAnimeHost(host)) next.customHosts.push(host);
  if (!isOn && AurionSites.isAnimeHost(host)) next.disabledHosts.push(host);
  await chrome.storage.local.set(next);

  const tabs = await findSiteTabs();
  listenToCustomSites();
  for (const id of [...siteTabs].filter((known) => !tabs.has(known))) {
    leaveTab(id);
    chrome.tabs.sendMessage(id, { type: 'AURION_MEDIA_DETECTED', media: null }, { frameId: 0 }).catch(() => {});
  }
  tabs.forEach(enterTab);
  // Lo que ya ha pedido la página no se vio pasar: se empieza de nuevo.
  if (isOn && Number.isInteger(tabId)) await chrome.tabs.reload(tabId);
}

// ========================================================
// ABRIR AURION SI ESTÁ CERRADO
// ========================================================
// Solo cuando alguien pulsa para enviarle algo. El navegador arranca el programa que Aurion
// dejó apuntado, y el envío se repite hasta que la ventana puede recibirlo.
const APP_HOST = 'com.manolilloo.aurion';
const OPENING_LIMIT_MS = 25 * 1000;
const OPENING_RETRY_MS = 400;
let openedAt = 0;

const isClosed = (error) => !error?.status && error?.name !== 'AbortError';
const isStarting = (error) => error?.status === 503;

async function startAurion() {
  if (Date.now() - openedAt < OPENING_LIMIT_MS) return true;
  openedAt = Date.now();
  try {
    const reply = await chrome.runtime.sendNativeMessage(APP_HOST, { open: true });
    if (reply?.ok) return true;
  } catch (_) {
    // Ese Aurion aún no se ha apuntado: hay que abrirlo a mano una vez.
  }
  openedAt = 0;
  return false;
}

function tellOpening(tabId) {
  const message = { type: 'AURION_OPENING' };
  const told = Number.isInteger(tabId) ? chrome.tabs.sendMessage(tabId, message, { frameId: 0 }) : chrome.runtime.sendMessage(message);
  told.catch(() => {});
}

async function deliverToAurion(path, payload, tabId) {
  try {
    return await postToAurion(path, payload);
  } catch (error) {
    if (!isClosed(error) && !isStarting(error)) throw error;
    tellOpening(tabId);
    if (isClosed(error) && !await startAurion()) throw error;
  }

  const deadline = Date.now() + OPENING_LIMIT_MS;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, OPENING_RETRY_MS));
    try {
      const response = await postToAurion(path, payload);
      openedAt = 0;
      return response;
    } catch (error) {
      if ((isClosed(error) || isStarting(error)) && Date.now() < deadline) continue;
      openedAt = 0;
      throw error;
    }
  }
}

// ========================================================
// SALUDO A AURION
// ========================================================
// Aurion sabe así que la extensión está puesta, y ella si hay una versión nueva en su carpeta.
const HELLO_PERIOD_MS = 60 * 1000;
const HELLO_KEY = 'aurionHelloAt';
const RELOADED_KEY = 'aurionReloadedFor';
const REFRESHED_KEY = 'aurionRefreshedFor';

function readBrowserKey() {
  const agent = navigator.userAgent || '';
  const brands = (navigator.userAgentData?.brands || []).map((entry) => entry.brand).join(' ');
  if (navigator.brave || /Brave/.test(brands)) return 'brave';
  if (/Edg\//.test(agent)) return 'edge';
  if (/Opera GX/.test(brands)) return 'operagx';
  if (/OPR\//.test(agent)) return 'opera';
  if (/Vivaldi/.test(agent + brands)) return 'vivaldi';
  if (/Google Chrome/.test(brands)) return 'chrome';
  return 'chromium';
}

// Si la carpeta cambia con el navegador cerrado, al abrirlo lee el manifiesto y las páginas nuevas,
// pero sigue ejecutando este archivo tal como lo guardó. Recargarse lo arregla; una vez por versión.
async function leaveOldCode(version) {
  if (version === CODE_VERSION) return false;
  const { [REFRESHED_KEY]: tried } = await chrome.storage.local.get([REFRESHED_KEY]) || {};
  if (tried === version) return false;
  await chrome.storage.local.set({ [REFRESHED_KEY]: version });
  chrome.runtime.reload();
  return true;
}

async function sayHello({ isNew = false } = {}) {
  try {
    const { version } = chrome.runtime.getManifest();
    if (await leaveOldCode(version)) return;
    const { [HELLO_KEY]: last = 0 } = await chrome.storage.session.get(HELLO_KEY) || {};
    if (!isNew && Date.now() - last < HELLO_PERIOD_MS) return;
    await chrome.storage.session.set({ [HELLO_KEY]: Date.now() });

    const response = await postToAurion('/api/hello', { browser: readBrowserKey(), version, is_new: isNew });
    retryCookieClear();
    const { extension_version: latest } = await response.json();
    if (typeof latest !== 'string' || !latest || latest === version) return;

    // Recargarse relee la carpeta. Una sola vez por versión: si se cargó desde otra copia, no cambiaría nada.
    const { [RELOADED_KEY]: tried } = await chrome.storage.local.get([RELOADED_KEY]) || {};
    await mediaStateReady;
    if (tried === latest || Object.values(tabMediaData).some((list) => list.length)) return;
    await chrome.storage.local.set({ [RELOADED_KEY]: latest });
    chrome.runtime.reload();
  } catch (_) {
    // Aurion puede estar cerrado: se vuelve a intentar más adelante.
  }
}

chrome.runtime.onInstalled.addListener((details) => sayHello({ isNew: details?.reason === 'install' }));
sayHello();

// ========================================================
// SINCRONIZACIÓN OPCIONAL DE SESIÓN DE YOUTUBE
// ========================================================
const COOKIE_SYNC_ALARM = "aurion-youtube-cookie-sync";
const COOKIE_SYNC_PERIOD_MINUTES = 3;
const COOKIE_CLEAR_KEY = 'youtubeCookieClearPending';
let cookieSyncInProgress = false;

async function postToAurion(path, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`http://127.0.0.1:6800${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Aurion respondió con HTTP ${response.status}`), { status: response.status });
    }
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function syncYoutubeCookiesToAurion() {
  if (cookieSyncInProgress) return;
  cookieSyncInProgress = true;

  try {
    const prefs = await chrome.storage.local.get(["youtubeCookieSyncEnabled"]);
    if (prefs.youtubeCookieSyncEnabled !== true || !chrome.cookies) return;

    const ytCookies = await chrome.cookies.getAll({ domain: 'youtube.com' });
    const googleCookies = await chrome.cookies.getAll({ domain: 'google.com' });
    const allCookies = [...ytCookies, ...googleCookies];

    if (allCookies.length === 0) {
      await clearYoutubeCookiesFromAurion();
      return;
    }

    const netscapeLines = [
      '# Netscape HTTP Cookie File',
      '# Auto-synced by Aurion Extension',
      ''
    ];
    for (const cookie of allCookies) {
      const domain = cookie.domain.startsWith('.') ? cookie.domain : `.${cookie.domain}`;
      const path = cookie.path || '/';
      const secure = cookie.secure ? 'TRUE' : 'FALSE';
      const expiry = cookie.expirationDate
        ? Math.floor(cookie.expirationDate)
        : Math.floor(Date.now() / 1000) + 86400 * 30;
      netscapeLines.push(
        `${domain}\tTRUE\t${path}\t${secure}\t${expiry}\t${cookie.name}\t${cookie.value}`
      );
    }

    await postToAurion('/api/sync_cookies', {
      cookies_netscape: netscapeLines.join('\n') + '\n'
    });
  } catch (_) {
    // Aurion puede estar cerrado; nunca registrar valores de cookies.
  } finally {
    cookieSyncInProgress = false;
  }
}

async function clearYoutubeCookiesFromAurion() {
  try {
    await postToAurion('/api/clear_cookies', { clear: true });
    await chrome.storage.local.set({ [COOKIE_CLEAR_KEY]: false });
  } catch (_) {
    // Aurion está cerrado: se borra la próxima vez que conteste.
    chrome.storage.local.set({ [COOKIE_CLEAR_KEY]: true }).catch(() => {});
  }
}

async function retryCookieClear() {
  const prefs = await chrome.storage.local.get([COOKIE_CLEAR_KEY, 'youtubeCookieSyncEnabled']);
  if (prefs[COOKIE_CLEAR_KEY] && prefs.youtubeCookieSyncEnabled !== true) clearYoutubeCookiesFromAurion();
}

function configureCookieSyncAlarm(enabled) {
  if (enabled) {
    chrome.alarms.create(COOKIE_SYNC_ALARM, {
      periodInMinutes: COOKIE_SYNC_PERIOD_MINUTES
    });
  } else {
    chrome.alarms.clear(COOKIE_SYNC_ALARM);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === COOKIE_SYNC_ALARM) {
    syncYoutubeCookiesToAurion();
  }
});

chrome.runtime.onStartup.addListener(async () => {
  const prefs = await chrome.storage.local.get(["youtubeCookieSyncEnabled"]);
  configureCookieSyncAlarm(prefs.youtubeCookieSyncEnabled === true);
});

chrome.runtime.onInstalled.addListener(async () => {
  const prefs = await chrome.storage.local.get(["youtubeCookieSyncEnabled"]);
  configureCookieSyncAlarm(prefs.youtubeCookieSyncEnabled === true);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes.youtubeCookieSyncEnabled) return;
  const enabled = changes.youtubeCookieSyncEnabled.newValue === true;
  configureCookieSyncAlarm(enabled);
  if (enabled) {
    syncYoutubeCookiesToAurion();
  } else {
    clearYoutubeCookiesFromAurion();
  }
});

// Al cargar el service worker, recuperar la preferencia y restaurar la alarma.
chrome.storage.local.get(["youtubeCookieSyncEnabled"], (prefs) => {
  if (prefs.youtubeCookieSyncEnabled !== true) return;
  configureCookieSyncAlarm(true);
  syncYoutubeCookiesToAurion();
});