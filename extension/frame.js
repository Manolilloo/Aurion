/*
 * Va en la página y en cada marco de una web de anime: avisa de los vídeos que ve.
 */
(() => {
  if (globalThis.__aurionFrame) return;
  globalThis.__aurionFrame = true;

  // Al recargar la extensión, lo que quedó en las páginas abiertas ya no puede hablar con ella.
  const isAlive = () => Boolean(globalThis.chrome?.runtime?.id);

  function tell(message) {
    if (!isAlive()) return;
    try { chrome.runtime.sendMessage(message)?.catch?.(() => {}); } catch (_) {}
  }

  function observeManifestResources() {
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

        tell({ type: 'MANIFEST_RESOURCE_FOUND', url: normalizedUrl, contentType: mime });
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
  }

  observeManifestResources();

  // Todos los marcos responden: así se sabe qué reproductor sigue en la página y se ve.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'AURION_FRAME_STATE') {
      sendResponse({ visible: window.innerWidth > 1 && window.innerHeight > 1 });
    }
    return false;
  });

  if (window.top === window) return;

  // ---------------------------------------------------------------- reproductores
  let reportedSource = '';
  let reportedMega = '';

  // El vídeo de MEGA solo vale si se puede ver: la página existe aunque el archivo no.
  function reportMega(video) {
    const href = window.location.href;
    if (!/^https:\/\/([\w-]+\.)?mega\.nz\/embed\/.*#/.test(href) || href === reportedMega) return;
    const text = (document.body?.innerText || '').toLowerCase();
    if (/preview is not available|vista previa no (está )?disponible/.test(text)) return;
    if (video.readyState < 1 && !video.src && !video.currentSrc) return;
    reportedMega = href;
    tell({ type: 'MEGA_EMBED_FOUND', url: href, resolution: video.videoHeight > 0 ? `${video.videoHeight}p` : 'Auto' });
  }

  function reportVideo() {
    const video = document.querySelector('video');
    if (!video) return false;
    reportMega(video);

    const source = video.currentSrc || video.src || '';
    if (video.videoHeight > 0) {
      window.top.postMessage({
        aurionType: 'NATIVE_RES_DETECTED',
        resolution: `${video.videoHeight}p`,
        src: source,
        frameUrl: window.location.href
      }, '*');
    }
    // Se repite al saber cuánto dura: un anuncio de medio minuto no es un episodio.
    const seconds = Number.isFinite(video.duration) ? video.duration : 0;
    const report = `${source} ${seconds > 0}`;
    if (/^https?:/i.test(source) && report !== reportedSource) {
      reportedSource = report;
      tell({ type: 'DOM_VIDEO_SRC_FOUND', url: source, frameUrl: window.location.href, seconds });
    }
    return video.videoHeight > 0;
  }

  for (const type of ['loadedmetadata', 'resize', 'playing']) {
    document.addEventListener(type, (event) => { if (event.target?.tagName === 'VIDEO') reportVideo(); }, true);
  }

  // Hay reproductores que rehacen su página entera y se llevan los avisos por delante:
  // se mira también cada poco, solo hasta dar con el vídeo.
  if (!reportVideo()) {
    const timer = setInterval(() => { if (!isAlive() || reportVideo()) clearInterval(timer); }, 1500);
  }
})();
