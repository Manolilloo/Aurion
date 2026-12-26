/*
 * Los demás reproductores que la web ofrece para el mismo episodio. Solo se leen de la página:
 * no se abre ninguno. Si la web mezcla idiomas, valen únicamente los del que se está viendo.
 */
(() => {
  const MAX_PLAYERS = 16;
  const isWeb = (url) => typeof url === 'string' && url.length <= 2048 && /^https?:\/\//i.test(url);

  function decode(text) {
    try {
      return atob(text).trim();
    } catch (_) {
      return '';
    }
  }

  function parseAny(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  function parse(text) {
    const list = parseAny(text);
    return Array.isArray(list) ? list : [];
  }

  // MixDrop cambia de dominio y los viejos dejan de existir: el vídeo sigue en el suyo
  const moveMixdrop = (url, server) => (/^mixdrop/i.test(server || '') ? url.replace(/^https?:\/\/[^/]+\/(?=[ef]\/)/i, 'https://mixdrop.ag/') : url);

  /** El reproductor propio de JKAnime («Desu» o «Magi», que son el mismo vídeo): uno por idioma, el primero. */
  function readOwnJk(html) {
    const languages = new Map([...html.matchAll(/<a\b[^>]*\bdata-id="(\d+)"[^>]*\bclass="[^"]*\blg_(\d+)\b/g)].map(([, id, language]) => [id, language]));
    const found = new Map();
    for (const [, id, url] of html.matchAll(/video\[(\d+)\] = '<iframe\b[^>]*\bsrc="(https:\/\/jkanime\.net\/jkplayer\/umv?\?e=[^"\s]{10,1500})"/g)) {
      const language = languages.get(id);
      if (language && !found.has(language)) found.set(language, url);
    }
    return [...found].map(([language, url]) => ({ url, language }));
  }

  /** De qué web es una dirección, para saber cómo leerla: «www3.animeflv.net» es animeflv. */
  function siteName(host) {
    if (/^(?:www\.)?animeflv\.or\.at$/i.test(host)) return 'animeflvor';
    return (host.split('.').at(-2) || '').replace(/\d+$/, '');
  }

  // Cada lector devuelve [{ url, language }]. El idioma solo sirve para comparar.
  const readers = {
    jkanime: (html) => [...readOwnJk(html), ...parse(html.match(/var servers = (\[.*?\]);/s)?.[1])
      .map((server) => ({ url: moveMixdrop(decode(server?.remote), server?.server), language: String(server?.lang) }))],

    tioanime: (html) => parse(html.match(/var videos = (\[\[.*?\]\]);/s)?.[1])
      .map((video) => ({ url: video?.[1], language: '' })),

    // {"SUB":[{"server":"mega","code":"https://…"}],"LAT":[…]}
    animeflv: (html) => Object.entries(parseAny(html.match(/var videos = (\{.*?\});/s)?.[1]) || {})
      .flatMap(([language, list]) => (Array.isArray(list) ? list : []).map((video) => ({ url: video?.code, language }))),

    // <button class="… server_btn …" data-src="aHR0…" app_type="Dub">
    animeflvor: (html) => [...html.matchAll(/<button\b[^>]*\bdata-src="([\w+/=]+)"[^>]*>/g)]
      .map((found) => ({ url: decode(found[1]), language: found[0].match(/\bapp_type="(\w+)"/)?.[1] || '' })),

    monoschinos: (html) => [...html.matchAll(/\bdata-player="([\w+/=]+)"/g)]
      .map((found) => ({ url: decode(found[1]), language: '' })),

    // embeds:{SUB:[{server:"Voe",url:"…"}],DUB:[…]},downloads:{SUB:[…]}
    animeav: (html) => ['embeds', 'downloads'].flatMap((part) => {
      const block = html.match(new RegExp(`\\b${part}:\\{((?:[A-Z]+:\\[[^\\]]*\\],?)*)\\}`))?.[1] || '';
      return [...block.matchAll(/([A-Z]+):\[([^\]]*)\]/g)].flatMap(([, language, list]) =>
        [...list.matchAll(/url:"([^"]+)"/g)].map((found) => ({ url: found[1], language })));
    })
  };

  /** Lo que distingue a un vídeo dentro de su web: /e/abc123, /embed-abc123.html, /play/abc123 */
  function idOf(url) {
    try {
      const { pathname, searchParams } = new URL(url);
      const parts = pathname.split('/').filter(Boolean);
      if (parts[0] === 'jkplayer') return searchParams.get('e') || '';
      const name = ['e', 'v', 'd', 'play', 'embed', 'file'].includes(parts[0]) ? parts[1] : parts[0];
      return (name || '').replace(/^embed-/, '').replace(/\.html$/, '');
    } catch (_) {
      return '';
    }
  }

  const isSame = (url, opened) => {
    const id = idOf(url);
    return id.length >= 6 && opened.some((other) => other.includes(id));
  };

  /** Todos los reproductores de la página con su idioma, sin mezclar: [{ url, language }] */
  function list(site, html) {
    const read = Object.hasOwn(readers, site) ? readers[site] : null;
    return (read?.(html) || []).filter((player) => isWeb(player.url));
  }

  /** Direcciones de los reproductores de `html` en el idioma de `opened`, que es lo que se está viendo. */
  function find(site, html, opened = []) {
    const players = list(site, html);
    let language = players[0]?.language;
    if (players.some((player) => player.language !== language)) {
      const seen = players.find((player) => isSame(player.url, opened));
      if (!seen) return []; // sin saber el idioma que se ve, ninguno es de fiar
      language = seen.language;
    }
    return [...new Set(players.filter((player) => player.language === language).map((player) => player.url))].slice(0, MAX_PLAYERS);
  }

  /** AnimeAV1 cambia de episodio sin recargar: entonces lo escrito en la página es del anterior. */
  async function readPage() {
    const loaded = performance.getEntriesByType('navigation')[0]?.name;
    if (!loaded || new URL(loaded).pathname === location.pathname) return document.documentElement.outerHTML;
    const answer = await fetch(location.href, { signal: AbortSignal.timeout(4000) });
    return answer.ok ? answer.text() : '';
  }

  async function read(media) {
    try {
      const site = siteName(location.hostname);
      if (!Object.hasOwn(readers, site)) return [];
      const frames = [...document.querySelectorAll('iframe')].map((frame) => frame.src);
      return find(site, await readPage(), [media?.playerUrl, media?.pageUrl, media?.url, ...frames].filter(Boolean));
    } catch (_) {
      return [];
    }
  }

  globalThis.AurionPlayers = { find, list, read, readPage, siteName };
})();
