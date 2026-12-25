/**
 * Aurion - Biblioteca de Anime
 * Agrupa los archivos de la carpeta de anime en series con episodios y busca sus portadas.
 * Las funciones puras no tocan el DOM, así que también se prueban con Node.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AnimeLibrary = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  const CACHE_KEY = 'aurion_anime_covers_v1';
  const PALETTE_KEY = 'aurion_anime_palettes_v1';
  const CACHE_LIMIT = 300;
  const LOOKUP_GAP_MS = 750; // AniList limita las peticiones por minuto

  const STATUS_LABELS = {
    'EN EMISIÓN': 'En emisión',
    'TERMINADO': 'Terminado',
    'NOT_YET_RELEASED': 'Próximamente',
    'CANCELLED': 'Cancelado',
    'HIATUS': 'En pausa'
  };

  function normalizeTitle(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  /** "DEATH NOTE - Ep 17" -> { series: "DEATH NOTE", episode: 17 } */
  function parseTaskTitle(title) {
    const text = String(title || '').trim();
    const match = text.match(/^(.*?)\s+-\s+Ep\s+(\d+)\b/i);
    if (!match || !match[1]) return { series: text || 'Sin título', episode: null };
    return { series: match[1].trim(), episode: parseInt(match[2], 10) };
  }

  /** "TERMINADO • ★ 8.4" -> { airing: "Terminado", score: 8.4 } */
  function parseMeta(meta) {
    const text = String(meta || '');
    const [rawStatus] = text.split('•');
    const status = STATUS_LABELS[rawStatus.trim().toUpperCase()] || '';
    const scoreMatch = text.match(/★\s*(\d+(?:\.\d+)?)/);
    return { airing: status, score: scoreMatch ? parseFloat(scoreMatch[1]) : null };
  }

  /**
   * Nombres con los que buscar una serie en un sitio: el suyo, el inglés y el suyo sin el
   * último subtítulo. Cada sitio la registra con uno u otro.
   */
  function searchNames(title, alt) {
    const text = String(title || '').trim();
    const short = text.match(/^(.{2,})(?::| -| –)\s.+$/)?.[1].trim();
    const seen = new Set();
    return [['Original', text], ['Inglés', String(alt || '').trim()], ['Corto', short || '']].filter(([, name]) => {
      const key = normalizeTitle(name) || name;
      return key && !seen.has(key) && seen.add(key);
    }).map(([label, name]) => ({ label, name }));
  }

  function portalSearchUrl(portal, name) {
    const clean = [...String(name || '')].map(char => (portal.drop || '').includes(char) ? ' ' : char)
      .join('').replace(/\s+/g, ' ').trim();
    return portal.search && clean ? portal.search.replace('{q}', () => encodeURIComponent(clean)) : portal.url;
  }

  /** El título ya dice la temporada: "Overlord Season 2", "Koori no Jouheki 2nd Season". */
  const NAMES_SEASON = /\b(?:season|temporada)\b|\bS\d{1,2}\b/i;

  /** Identifica una serie y su temporada, la diga el título o solo la carpeta. */
  function seriesKey(title, season) {
    const key = normalizeTitle(title) || String(title || '');
    return key && season > 1 && !NAMES_SEASON.test(title) ? `${key}|${season}` : key;
  }

  /** Agrupa los archivos de la carpeta de anime por serie, temporada y episodio. */
  function groupFiles(files) {
    const series = new Map();

    (Array.isArray(files) ? files : []).forEach(file => {
      const season = file.season || 1;
      const key = seriesKey(file.series, season);
      if (!series.has(key)) {
        const label = key.includes('|') ? `${file.series}, temporada ${season}` : file.series;
        series.set(key, { key, title: file.series, label, season, latest: 0, episodes: new Map() });
      }
      const group = series.get(key);
      group.latest = Math.max(group.latest, file.modified || 0);

      const number = file.episode ?? null;
      const epKey = number === null ? `t:${file.title}` : `e:${number}`;
      const entry = {
        key: epKey,
        number,
        title: file.title,
        path: file.file_path,
        resolution: file.resolution || '',
        bytes: file.size_bytes || 0,
        modified: file.modified || 0,
        copies: 1
      };
      // El mismo episodio en varios archivos ocupa un solo lomo, el del más reciente
      const same = group.episodes.get(epKey);
      if (!same) { group.episodes.set(epKey, entry); return; }
      const newest = entry.modified > same.modified ? entry : same;
      group.episodes.set(epKey, { ...newest, extraBytes: (same.extraBytes || 0) + same.bytes + entry.bytes - newest.bytes, copies: same.copies + 1 });
    });

    return [...series.values()].map(group => {
      const episodes = [...group.episodes.values()].sort((a, b) =>
        (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title));
      return { ...group, episodes, bytes: episodes.reduce((sum, ep) => sum + ep.bytes + (ep.extraBytes || 0), 0) };
    });
  }

  function arrangeShelf(groups, { sort = 'recent', activeKey = '' } = {}) {
    const byTitle = (a, b) => a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }) || a.season - b.season;
    const order = {
      recent: (a, b) => b.latest - a.latest || byTitle(a, b),
      title: byTitle,
      size: (a, b) => b.bytes - a.bytes || byTitle(a, b)
    }[sort];
    return [...groups].sort((a, b) => (b.key === activeKey) - (a.key === activeKey) || order(a, b));
  }

  /** AniList sirve la misma portada en tres tamaños; la mediana basta para miniaturas. */
  function thumbUrl(url) {
    const text = String(url || '');
    return /^https:\/\/s4\.anilist\.co\/.*\/cover\/large\//.test(text)
      ? text.replace('/cover/large/', '/cover/medium/')
      : text;
  }

  // ---------- Portadas: caché local + búsqueda pausada en AniList ----------
  let cache = null;
  let pending = [];
  let isWorking = false;
  const missing = new Set();

  function readCache() {
    if (cache) return cache;
    try {
      const parsed = JSON.parse(root.localStorage.getItem(CACHE_KEY) || '{}');
      cache = parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      cache = {};
    }
    return cache;
  }

  function remember(title, item) {
    const key = normalizeTitle(title);
    if (!key || !item || !/^https:\/\//.test(item.image || '')) return;
    const store = readCache();
    const next = { title: item.title || title, image: item.image, color: item.color || store[key]?.color || '', meta: item.meta || store[key]?.meta || '', alt: item.alt_title ?? store[key]?.alt, banner: item.banner ?? store[key]?.banner, id: item.id ?? store[key]?.id };
    if (JSON.stringify(store[key]) === JSON.stringify(next)) return;
    delete store[key];
    store[key] = next;
    const keys = Object.keys(store);
    if (keys.length > CACHE_LIMIT) keys.slice(0, keys.length - CACHE_LIMIT).forEach(k => delete store[k]);
    try {
      root.localStorage.setItem(CACHE_KEY, JSON.stringify(store));
    } catch (_) { /* sin espacio: la caché sigue en memoria */ }
  }

  function coverFor(title) {
    return readCache()[normalizeTitle(title)] || null;
  }

  function pickMatch(title, results) {
    const wanted = normalizeTitle(title);
    return (Array.isArray(results) ? results : []).find(item =>
      [item.title, item.alt_title, ...(item.synonyms || [])].some(name => normalizeTitle(name) === wanted)) || null;
  }

  /** Título inglés, arte e identificador de la serie; solo pregunta a AniList si aún no se conocen. */
  const lookups = new Map();
  function detailsFor(title) {
    const key = normalizeTitle(title);
    const known = coverFor(title);
    if (typeof known?.alt === 'string' && typeof known.banner === 'string' && known.id) return Promise.resolve(known);
    if (!lookups.has(key)) {
      lookups.set(key, (async () => {
        try {
          const match = pickMatch(title, await root.pyCall('search_media', 'anime', title));
          if (match) remember(title, { ...match, title: known?.title || title, image: known?.image || match.image });
          else lookups.delete(key); // sin respuesta útil: se podrá volver a intentar
          return { ...known, image: known?.image || match?.image || '', alt: match?.alt_title || '', banner: match?.banner || '', id: match?.id };
        } catch (_) {
          lookups.delete(key);
          return { ...known, alt: '', banner: '' };
        }
      })());
    }
    return lookups.get(key);
  }

  /** Ilustración para fondos y lomos: la panorámica si existe; si no, la portada. */
  function artOf(entry) {
    const isWeb = value => /^https:\/\/[^"'()\\\s]+$/.test(value || '');
    if (isWeb(entry?.banner)) return { url: entry.banner, ratio: 4.75 };
    return isWeb(entry?.image) ? { url: entry.image, ratio: 0.707 } : null;
  }

  /** Los dos colores principales de una portada; se guardan para no volver a calcularlos. */
  async function paletteFor(image) {
    const url = thumbUrl(image);
    if (!/^https:\/\//.test(url)) return null;
    let store = {};
    try { store = JSON.parse(root.localStorage.getItem(PALETTE_KEY)) || {}; } catch (_) { /* se rehace */ }
    if (store[url]) return store[url];
    let palette = null;
    try { palette = await root.pyCall('get_cover_palette', url); } catch (_) { /* sin red: color de siempre */ }
    if (!palette?.light || !palette.dark) return null;
    const entries = [...Object.entries(store), [url, palette]].slice(-CACHE_LIMIT);
    try { root.localStorage.setItem(PALETTE_KEY, JSON.stringify(Object.fromEntries(entries))); } catch (_) { /* sin espacio */ }
    return palette;
  }

  function requestCover(title, onFound) {
    const key = normalizeTitle(title);
    const known = coverFor(title);
    if (!key || (known?.color && typeof known.banner === 'string') || missing.has(key) || pending.some(job => job.key === key)) return;
    pending.push({ key, title, onFound });
    if (!isWorking) work();
  }

  async function work() {
    isWorking = true;
    while (pending.length) {
      const job = pending[0];
      let match = null;
      try {
        match = pickMatch(job.title, await root.pyCall('search_media', 'anime', job.title));
      } catch (_) { /* sin red: se reintenta en el próximo arranque */ }
      pending.shift();
      missing.add(job.key); // una consulta por serie y sesión, tenga o no color en AniList
      if (match) {
        remember(job.title, { ...match, image: coverFor(job.title)?.image || match.image });
        job.onFound?.(job.key);
      }
      if (pending.length) await new Promise(resolve => setTimeout(resolve, LOOKUP_GAP_MS));
    }
    isWorking = false;
  }

  return {
    normalizeTitle, parseTaskTitle, parseMeta, seriesKey, groupFiles, arrangeShelf, thumbUrl, pickMatch,
    searchNames, portalSearchUrl, remember, coverFor, detailsFor, artOf, paletteFor, requestCover
  };
});
