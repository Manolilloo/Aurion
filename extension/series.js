/*
 * Lo que VerAnime dice de una serie: sus episodios y, en cada uno, los servidores de cada idioma.
 * Solo se lee; no se abre ningún reproductor. Lo usan series_sites.js, que tiene las demás webs, y worker.js.
 */
(() => {
  const MAX_PLAYERS = 16;
  // Los que Aurion sabe abrir por su cuenta. Los demás solo valen si se abren en el navegador.
  const KNOWN = [
    /^https:\/\/voe\.sx\/e\/\w{6,}/i,
    /^https:\/\/mega\.nz\/(?:embed|file)\/[\w-]{6,}#[\w-]{40,}/i,
    /^https:\/\/(?:www\.)?mp4upload\.com\/(?:embed-)?\w{8,}/i,
    /^https:\/\/(?:[\w-]+\.)?m[i1]?xdro?p\w*\.\w+\/(?:e|f)\/\w{6,}/i,
    /^https:\/\/(?:www\.)?yourupload\.com\/(?:embed|watch)\/\w{6,}/i,
    /^https:\/\/(?:lplaygo|luplaylu|luluvdo|lulustream)\.com\/e\/\w{6,}/i,
    /^https:\/\/ok\.ru\/videoembed\/\d{6,}/i,
    /^https:\/\/jkanime\.net\/jkplayer\/umv?\?e=[^\s&]{10,}/i
  ];
  // Filemoon (también llamado Byse) pregunta si eres un robot: solo puede abrirlo el usuario, con sus dos plays.
  const BY_HAND = /^https:\/\/(?:[\w-]+\.)?(?:filemoon|byse)\w*\.\w+\/e\/(\w{6,})/i;

  const isByHand = (url) => String(url).length <= 2048 && BY_HAND.test(url);
  const isKnownPlayer = (url) => url.length <= 2048 && KNOWN.some((pattern) => pattern.test(url));
  // OK.ru y Mega tienen varias formas de escribir lo mismo. Las antiguas de Mega: /embed/#!id!clave y /embed/!id!clave
  const tidy = (url) => url.replace(/^https?:\/\/(?:www\.|m\.)?ok\.ru\/video(?:embed)?\/(\d+).*$/i, 'https://ok.ru/videoembed/$1')
    .replace(/^(https:\/\/mega\.nz)\/(?:(?:embed\/?|file\/?)?#|embed\/)!([\w-]+)!([\w-]+)$/i, '$1/embed/$2#$3');
  const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const unescape = (text) => clean(text.replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));

  /** Los que Aurion abre solo y los que piden al usuario. */
  const sortPlayers = (urls) => ({
    players: [...new Set(urls.map(tidy).filter(isKnownPlayer))].slice(0, MAX_PLAYERS),
    byHand: [...new Set(urls.filter(isByHand))].slice(0, 3)
  });

  /** La página guarda las direcciones mezcladas con una clave que va en ella misma, o tal cual. */
  function readAddress(text, key) {
    if (/^https?:\/\//i.test(text)) return unescape(text);
    if (!key) return '';
    try {
      const mixed = atob(text);
      let url = '';
      for (let index = 0; index < mixed.length; index++) {
        url += String.fromCharCode(mixed.charCodeAt(index) ^ key.charCodeAt(index % key.length));
      }
      return url;
    } catch (_) {
      return '';
    }
  }

  /** [{ name: 'Latino', players: [url], byHand: [url] }]: los que Aurion sabe abrir y los que piden al usuario. */
  function readServers(html) {
    const text = String(html || '');
    const key = text.match(/"pk"\s*:\s*"([^"\\]{1,64})"/)?.[1] || '';
    const names = new Map();
    for (const [button] of text.matchAll(/<button\b[^>]*\bmsp-lang\b[^>]*>/g)) {
      const id = button.match(/data-lang="(\d+)"/)?.[1];
      const name = unescape(button.match(/title="([^"]{1,40})"/)?.[1] || '');
      if (id && name) names.set(id, name);
    }
    const found = [];
    for (const [, id, list] of text.matchAll(/<ul\b[^>]*\bmsp-list\b[^>]*data-lang="(\d+)"[^>]*>([\s\S]*?)<\/ul>/g)) {
      const urls = [...list.matchAll(/\bdata-url="([^"]{1,4096})"/g)].map((each) => readAddress(each[1], key));
      const { players, byHand } = sortPlayers(urls);
      if (names.has(id) && (players.length || byHand.length)) found.push({ name: names.get(id), players, byHand });
    }
    return found;
  }

  const numbersOf = (text) => clean(text).match(/^(\d{1,3})\s*[-x]\s*(\d{1,4})$/)?.slice(1).map(Number);

  /** Un enlace a un episodio de esta misma web, o ''. */
  function linkOf(node, base) {
    try {
      const url = new URL(node?.getAttribute('href') || '', base);
      return url.origin === new URL(base).origin && /^\/ver\/[^/]+/.test(url.pathname) ? url.href : '';
    } catch (_) {
      return '';
    }
  }

  const nameWith = (title, season) => season > 1 && !/\b(?:season|temporada)\s*\d/i.test(title) ? `${title} Season ${season}` : title;

  /**
   * Qué hay en la página: { kind: 'series' | 'one', title, series, seasons: [{ number, episodes: [{ number, name, url }] }] }.
   * Una película o un episodio suelto es una temporada con un solo episodio. null si no hay nada que bajar.
   */
  function readPage(page, address) {
    const { pathname } = new URL(address);
    const title = clean(page.querySelector('.sheader h1, h1')?.textContent);
    if (/^\/anime\/[^/]+/.test(pathname)) {
      const seasons = new Map();
      const seen = new Set();
      for (const item of page.querySelectorAll('ul.episodios li')) {
        const [season, number] = numbersOf(item.querySelector('.numerando')?.textContent) || [];
        const url = linkOf(item.querySelector('.episodiotitle a'), address);
        if (number === undefined || !url || seen.has(url)) continue;
        seen.add(url);
        if (!seasons.has(season)) seasons.set(season, []);
        seasons.get(season).push({ number, name: `${nameWith(title, season)} - Ep ${number}`, url });
      }
      const list = [...seasons].sort((a, b) => a[0] - b[0])
        .map(([number, episodes]) => ({ number, episodes: episodes.sort((a, b) => a.number - b.number) }));
      return title && list.length ? { kind: 'series', title, series: title, seasons: list } : null;
    }
    if (!/^\/(?:ver|pelicula)\/[^/]+/.test(pathname) || !page.querySelector('.dooplay_player_option')) return null;
    const heading = [...page.querySelectorAll('h1')].map((node) => clean(node.textContent))
      .map((text) => text.match(/^(.+?)\s*:\s*(\d{1,3})x(\d{1,4})$/)).find(Boolean);
    if (!heading) {
      return title && pathname.startsWith('/pelicula/')
        ? { kind: 'one', title, series: '', seasons: [{ number: 1, episodes: [{ number: 1, name: title, url: address }] }] } : null;
    }
    const [, series, season, number] = heading;
    const name = `${nameWith(series, Number(season))} - Ep ${Number(number)}`;
    return { kind: 'one', title: name, series, seasons: [{ number: Number(season), episodes: [{ number: Number(number), name, url: address }] }] };
  }

  /** Lo que la página pide para enseñar cada reproductor: [{ type, post, nume }] */
  const readOptions = (page) => [...page.querySelectorAll('.dooplay_player_option')]
    .map(({ dataset }) => ({ type: dataset.type, post: dataset.post, nume: dataset.nume }))
    .filter(({ type, post, nume }) => /^\w{1,12}$/.test(type) && /^\d+$/.test(post) && /^\d+$/.test(nume)).slice(0, 3);

  /** Lo que contesta un reproductor cuando el vídeo ya no está, aunque diga que todo va bien. */
  const saysGone = (html) => /<title>\s*(?:video removed|404\b|file not found|error\s*<)|can(?:'|&#0?39;|’)t find the video|file (?:was|has been) (?:deleted|removed)|file (?:is )?no longer available/i.test(String(html || ''));

  /** Cómo reparte la web los episodios: [{ season, first, last }], para que Aurion los ponga en su sitio. */
  const layoutOf = (seasons) => seasons.map(({ number, episodes }) => ({ season: number, first: episodes[0].number, last: episodes.at(-1).number }));

  /** En la página de un episodio, la de su serie, o ''. */
  function seriesLinkOf(page, address) {
    for (const link of page.querySelectorAll('.pag_episodes a[href*="/anime/"]')) {
      try {
        const url = new URL(link.getAttribute('href'), address);
        if (url.origin === new URL(address).origin && /^\/anime\/[^/]+/.test(url.pathname)) return url.href;
      } catch (_) {}
    }
    return '';
  }

  globalThis.AurionSeries = { layoutOf, saysGone, seriesLinkOf, readPage, readOptions, readServers, sortPlayers, isKnownPlayer, isByHand };
})();
