/*
 * Webs donde actúa Aurion. En las demás la extensión no carga nada ni mira sus peticiones;
 * en YouTube solo pone un botón (youtube.js).
 */

// Las burbujas de la app. Se comparan por nombre porque cambian de dominio: animeflv.net,
// www3.animeflv.net, monoschinos2.com, monoschinos.st… El número final no cuenta: animeav es AnimeAV1.
const ANIME_SITES = ['animeflv', 'jkanime', 'monoschinos', 'tioanime', 'veranime', 'animeav'];

function readHost(rawUrl) {
  try {
    const { protocol, hostname } = new URL(String(rawUrl || ''));
    return ['http:', 'https:'].includes(protocol) ? cleanHost(hostname) : '';
  } catch (_) {
    return '';
  }
}

function cleanHost(host) {
  return String(host || '').toLowerCase().replace(/\.$/, '').replace(/^www\d*\./, '');
}

// Otra web que se llama igual que AnimeFLV y está hecha de otra forma
const LOOKALIKES = ['animeflv.or.at'];

function isAnimeHost(host) {
  if (LOOKALIKES.includes(host)) return true;
  const name = host.split('.').at(-2) || '';
  return ANIME_SITES.includes(name.replace(/\d+$/, ''));
}

function isHostIn(host, list) {
  return (list || []).map(cleanHost).some((known) => known && (host === known || host.endsWith('.' + known)));
}

function isSiteUrl(rawUrl, { disabledHosts, customHosts } = {}) {
  const host = readHost(rawUrl);
  if (!host || isHostIn(host, ['youtube.com']) || isHostIn(host, disabledHosts)) return false;
  return isAnimeHost(host) || isHostIn(host, customHosts);
}

/** El vídeo o la lista de una dirección de YouTube: { kind, url }. Un vídeo dentro de una lista es el vídeo. */
function readYoutubeLink(rawUrl) {
  const host = readHost(rawUrl);
  if (!['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) return null;
  const { pathname, searchParams } = new URL(rawUrl);
  const parts = pathname.split('/').filter(Boolean);
  let id = '';
  if (host === 'youtu.be') id = parts[0];
  else if (parts[0] === 'watch') id = searchParams.get('v');
  else if (['shorts', 'live', 'embed'].includes(parts[0])) id = parts[1];
  if (/^[\w-]{11}$/.test(id || '')) return { kind: 'video', url: `https://www.youtube.com/watch?v=${id}`, image: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` };
  // «Ver más tarde» y «Me gusta» (WL y LL) son privadas: Aurion no puede abrirlas.
  const list = parts[0] === 'playlist' ? searchParams.get('list') || '' : '';
  return /^[\w-]{10,60}$/.test(list) ? { kind: 'playlist', url: `https://www.youtube.com/playlist?list=${list}` } : null;
}

globalThis.AurionSites = { ANIME_SITES, readHost, isAnimeHost, isHostIn, isSiteUrl, readYoutubeLink };
