/*
 * Cómo está hecha cada web de anime: qué episodios tiene una serie y qué servidores tiene cada uno.
 * Solo se lee lo que la propia web enseña; no se abre ningún reproductor. Lo usa series_page.js.
 *
 * Cada web tiene:
 *   name                        cómo se llama, para los avisos
 *   readPage(web, address)      { kind, title, series, seasons } como en series.js, o null si no hay nada
 *   askServers(web, address)    [{ name, players, byHand }], un idioma por fila
 *   seriesLink(web, address)    en un episodio, la dirección de su serie, o ''
 *   pace                        milisegundos entre peticiones, si la web corta al que pide muchas seguidas
 * `web` es { ask(url, opciones), html(url), page(url) }: siempre de la misma web.
 */
(() => {
  const Series = globalThis.AurionSeries;
  const SUBBED = 'Subtitulado';
  const MAX_PAGES = 100;
  const MAX_EPISODES = 3000;

  const NAMED = { hash: '#', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  const plain = (text) => String(text || '')
    .replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(\w{2,6}));/gi, (all, number, hex, name) => (
      number || hex ? String.fromCodePoint(Number(number || `0x${hex}`)) : NAMED[name.toLowerCase()] ?? all))
    .replace(/\s+/g, ' ').trim();

  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  };

  /** El título que la web da para compartir: no cambia aunque la página se mueva. */
  function sharedTitle(html) {
    const tag = html.match(/<meta\b[^>]*\bproperty="og:title"[^>]*>/i)?.[0] || '';
    return plain(tag.match(/\bcontent="([^"]*)"/i)?.[1]);
  }

  const pathOf = (address) => new URL(address).pathname;
  const isFilmTitle = (title) => /\b(?:movie|film|pel[ií]cula)\b/i.test(title);

  // Los resúmenes a medias (14.5) no son de ninguna temporada: esos van por la barra de siempre
  const wholeNumbers = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number))]
    .filter((number) => Number.isInteger(number) && number >= 0 && number <= 9999).sort((a, b) => a - b).slice(0, MAX_EPISODES);

  // «Dragon Ball Super Latino» es la misma serie: el idioma ya se elige aparte
  const withoutLanguage = (title) => String(title || '').replace(/\s+[([]?(?:audio\s+)?(?:latino|castellano)[)\]]?$/i, '');

  /** La serie entera. Aquí cada página es una sola tanda: a qué temporada corresponde lo dice su título. */
  function wholeSeries(said, numbers, urlOf, isFilm) {
    const title = withoutLanguage(said);
    const list = wholeNumbers(numbers);
    if (!title || !list.length) return null;
    if (isFilm && list.length === 1) {
      return { kind: 'series', title, series: '', seasons: [{ number: 1, label: 'Película', episodes: [{ number: 1, name: title, url: urlOf(list[0]) }] }] };
    }
    const episodes = list.map((number) => ({ number, name: `${title} - Ep ${number}`, url: urlOf(number) }));
    return { kind: 'series', title, series: title, seasons: [{ number: 1, label: 'Episodios', episodes }] };
  }

  function oneEpisode(said, number, address, isFilm) {
    const title = withoutLanguage(said);
    if (!title || !Number.isInteger(number)) return null;
    const name = isFilm ? title : `${title} - Ep ${number}`;
    return { kind: 'one', title: name, series: isFilm ? '' : title, seasons: [{ number: 1, episodes: [{ number: isFilm ? 1 : number, name, url: address }] }] };
  }

  /** Los servidores de la página, juntos por idioma. `nameOf` traduce el idioma de la web. */
  function serversIn(site, html, nameOf) {
    const found = new Map();
    for (const { url, language } of globalThis.AurionPlayers.list(site, html)) {
      const name = nameOf(language);
      if (!found.has(name)) found.set(name, []);
      found.get(name).push(url);
    }
    return [...found].map(([name, urls]) => ({ name, ...Series.sortPlayers(urls) })).filter(({ players, byHand }) => players.length || byHand.length);
  }

  /** Estas webs no dicen el idioma: si no es subtitulado va en el nombre de la serie. */
  const languageIn = (title) => (/\blatino\b/i.test(title) ? 'Latino' : /\bcastellano\b/i.test(title) ? 'Castellano' : SUBBED);

  // ---------------------------------------------------------------- VerAnime
  const veranime = {
    name: 'VerAnime',
    readPage: async (web, address) => Series.readPage(await web.page(address), address),
    seriesLink: async (web, address) => Series.seriesLinkOf(await web.page(address), address),
    /** Los mismos pasos que da la página para enseñar su reproductor. */
    async askServers(web, address) {
      for (const option of Series.readOptions(await web.page(address))) {
        const answer = await web.ask('/wp-admin/admin-ajax.php', {
          method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams({ action: 'doo_player_ajax', ...option })
        });
        const frame = JSON.parse(answer)?.embed_url;
        if (typeof frame !== 'string' || !/^https:\/\//i.test(frame)) continue;
        const reply = await chrome.runtime.sendMessage({ type: 'AURION_SERVERS', url: frame });
        if (!reply?.ok) throw new Error('Sin respuesta');
        if (reply.languages.length) return reply.languages;
      }
      return [];
    }
  };

  // ---------------------------------------------------------------- JKAnime
  /** Los episodios llegan de 16 en 16. Si van seguidos basta con la primera tanda y la última. */
  async function readJkNumbers(web, id, token) {
    const read = async (page) => {
      const answer = parse(await web.ask(`/ajax/episodes/${id}/${page}`, {
        method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ _token: token })
      }));
      return { total: Number(answer?.total) || 0, pages: Number(answer?.last_page) || 1, numbers: wholeNumbers(answer?.data?.map((each) => each?.number)) };
    };
    const first = await read(1);
    const pages = Math.min(first.pages, MAX_PAGES);
    if (pages === 1 || !first.numbers.length) return first.numbers;
    const last = await read(pages);
    const all = [...first.numbers, ...last.numbers];
    const low = Math.min(...all);
    if (last.numbers.length && Math.max(...all) - low + 1 === first.total) return Array.from({ length: first.total }, (_, index) => low + index);
    for (let page = 2; page < pages; page++) all.push(...(await read(page)).numbers);
    return all;
  }

  const JK_EPISODE = /^\/([a-z0-9-]+)\/(\d{1,4}|pelicula)\/?$/i;
  const jkanime = {
    name: 'JKAnime',
    pace: 1200,     // corta con unas 70 seguidas y tarda un cuarto de hora en perdonar
    async readPage(web, address) {
      const path = pathOf(address);
      const [, , number] = path.match(JK_EPISODE) || [];
      const slug = path.match(/^\/([a-z0-9-]+)\/?$/i)?.[1];
      if (!number && !slug) return null;
      const html = await web.html(address);
      const shared = sharedTitle(html);
      if (number) {
        const [, title, said] = shared.match(/^(.+?)\s+(\d{1,4})\s+Sub Español\b/i) || [];
        return html.includes('var servers = ') ? oneEpisode(title, Number(said), address, number === 'pelicula') : null;
      }
      const id = html.match(/\/ajax\/episodes\/(\d{1,8})\//)?.[1];
      const token = html.match(/<meta\b[^>]*\bname="csrf-token"[^>]*\bcontent="([\w-]{10,100})"/i)?.[1];
      const title = shared.match(/^(.+?) - anime \1 online\b/i)?.[1];
      if (!id || !token || !title) return null;
      const isFilm = /<span>Tipo:<\/span>\s*Pel[ií]cula/i.test(html);
      return wholeSeries(title, await readJkNumbers(web, id, token), (each) => new URL(`/${slug}/${isFilm ? 'pelicula' : each}/`, address).href, isFilm);
    },
    async askServers(web, address) {
      const html = await web.html(address);
      const names = new Map([...(html.match(/<select\b[^>]*\bid="deflang"[\s\S]*?<\/select>/i)?.[0] || '').matchAll(/<option\b[^>]*\bvalue="(\d+)"[^>]*>([^<]*)/gi)]
        .map(([, id, text]) => [id, plain(text)]));
      return serversIn('jkanime', html, (id) => {
        const text = names.get(id) || '';
        if (/latino/i.test(text)) return 'Latino';
        if (/castellano|españa/i.test(text)) return 'Castellano';
        return !text || /\bsub/i.test(text) ? SUBBED : text.slice(0, 30);
      });
    },
    seriesLink: async (_web, address) => new URL(`/${pathOf(address).match(JK_EPISODE)?.[1]}/`, address).href
  };

  // ---------------------------------------------------------------- TioAnime y AnimeFLV: la misma familia
  const FLV_EPISODE = /^\/ver\/([\w-]+)-(\d{1,4})\/?$/;
  function likeFlv({ name, site, slugAt, typeOf, titleOf, nameOf }) {
    return {
      name,
      async readPage(web, address) {
        const path = pathOf(address);
        const [, , number] = path.match(FLV_EPISODE) || [];
        if (!number && !/^\/anime\/[\w-]+\/?$/.test(path)) return null;
        const html = await web.html(address);
        if (number) {
          const title = titleOf(sharedTitle(html), number);
          return /\bvar videos = [[{]/.test(html) ? oneEpisode(title, Number(number), address, isFilmTitle(title)) : null;
        }
        const about = parse(html.match(/\bvar anime_info = (\[.*?\]);/s)?.[1]);
        const numbers = parse(html.match(/\bvar episodes = (\[[\d,[\]\s."]*\]);/)?.[1]);
        const slug = about?.[slugAt];
        if (!/^[\w-]+$/.test(slug || '') || !numbers) return null;
        const isFilm = /^pel[ií]cula$/i.test(plain(html.match(typeOf)?.[1]));
        return wholeSeries(plain(about[3 - slugAt]), numbers.map((each) => (Array.isArray(each) ? each[0] : each)),
          (each) => new URL(`/ver/${slug}-${each}`, address).href, isFilm);
      },
      async askServers(web, address) {
        const html = await web.html(address);
        return serversIn(site, html, (language) => nameOf(language, sharedTitle(html)));
      },
      seriesLink: async (_web, address) => new URL(`/anime/${pathOf(address).match(FLV_EPISODE)?.[1]}`, address).href
    };
  }

  const tioanime = likeFlv({
    name: 'TioAnime', site: 'tioanime', slugAt: 1, typeOf: /<span class="anime-type-peli">([^<]*)</,
    titleOf: (shared, number) => shared.match(new RegExp(`^(.+?)\\s+${number}\\s+-\\s+TioAnime$`, 'i'))?.[1],
    nameOf: (_language, title) => languageIn(title)
  });

  const FLV_LANGUAGES = { SUB: SUBBED, LAT: 'Latino', ESP: 'Castellano', CAST: 'Castellano', DUB: 'Doblado' };
  const animeflv = likeFlv({
    name: 'AnimeFLV', site: 'animeflv', slugAt: 2, typeOf: /<span class="Type \w+">([^<]*)</,
    titleOf: (shared, number) => shared.match(new RegExp(`^(?:Ver\\s+)?(.+?)\\s+Episodio\\s+${number}\\b`, 'i'))?.[1],
    nameOf: (language) => FLV_LANGUAGES[language] || language
  });

  // ---------------------------------------------------------------- animeflv.or.at: otra web con el mismo nombre
  const OR_EPISODE = /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+-episodio-(\d{1,4})\/?$/;
  const OR_LANGUAGES = { Sub: SUBBED, Dub: 'Doblado' };
  const animeflvor = {
    name: 'AnimeFLV',
    async readPage(web, address) {
      const path = pathOf(address);
      const [, number] = path.match(OR_EPISODE) || [];
      if (!number && !/^\/anime\/[^/]+\/?$/.test(path)) return null;
      const html = await web.html(address);
      const shared = sharedTitle(html);
      if (number) {
        const title = shared.match(new RegExp(`^(.+?)\\s+Episodio\\s+${number}\\b`, 'i'))?.[1];
        return html.includes('server_btn') ? oneEpisode(title, Number(number), address, isFilmTitle(title)) : null;
      }
      const title = shared.match(/^(?:Ver\s+)?(.+?)\s+Online\b/i)?.[1];
      // La fecha va en cada dirección: hay que usar las que da la web
      const list = parse(html.match(/class="animeflv-episodes-data">(\[.*?\])<\/script>/s)?.[1]) || [];
      const { origin } = new URL(address);
      const links = new Map(list.filter((each) => URL.canParse(each?.permalink) && new URL(each.permalink).origin === origin && OR_EPISODE.test(pathOf(each.permalink)))
        .map((each) => [Number(each.number), each.permalink]));
      return wholeSeries(title, [...links.keys()], (each) => links.get(each), isFilmTitle(title));
    },
    askServers: async (web, address) => serversIn('animeflvor', await web.html(address), (language) => OR_LANGUAGES[language] || language || SUBBED),
    async seriesLink(web, address) {
      const slug = pathOf(address).match(/([^/]+)-episodio-\d+\/?$/)?.[1];
      return slug ? new URL(`/anime/${slug}/`, address).href : '';
    }
  };

  // ---------------------------------------------------------------- MonosChinos
  const MONOS_EPISODE = /^\/ver\/([\w-]+)-episodio-(\d{1,4})\/?$/;
  const monoschinos = {
    name: 'MonosChinos',
    async readPage(web, address) {
      const path = pathOf(address);
      const [, , number] = path.match(MONOS_EPISODE) || [];
      if (!number && !/^\/anime\/[\w-]+\/?$/.test(path)) return null;
      const html = await web.html(address);
      const shared = sharedTitle(html);
      if (number) {
        const title = shared.match(/^(.+?)\s+Episodio\s+\d{1,4}\b/i)?.[1];
        return html.includes('data-player="') ? oneEpisode(title, Number(number), address, isFilmTitle(title)) : null;
      }
      const title = shared.match(/^(.+?)\s+Sub Español\b/i)?.[1];
      const id = html.match(/\/ajax\/ajax_pagination\/(\d{1,8})"/)?.[1];
      if (!title || !id) return null;
      const options = { headers: { 'X-Requested-With': 'XMLHttpRequest' } };
      // La lista solo trae números; la primera tanda enseña cómo son las direcciones
      const [list, sample] = await Promise.all([web.ask(`/ajax/ajax_pagination/${id}`, options), web.ask(`/ajax/caplist/${id}?p=1`, options)]);
      const known = new URL(parse(sample)?.caps?.[0]?.url || '/', address);
      const slug = known.origin === new URL(address).origin && known.pathname.match(MONOS_EPISODE)?.[1];
      const numbers = parse(list)?.eps?.map((each) => each?.num);
      return slug ? wholeSeries(title, numbers, (each) => new URL(`/ver/${slug}-episodio-${each}`, address).href, isFilmTitle(title)) : null;
    },
    async askServers(web, address) {
      const html = await web.html(address);
      return serversIn('monoschinos', html, () => languageIn(sharedTitle(html)));
    },
    async seriesLink(web, address) {
      const path = (await web.html(address)).match(/href="(?:https?:\/\/[^"/]+)?(\/anime\/[\w-]+)"/)?.[1];
      return path ? new URL(path, address).href : '';
    }
  };

  // ---------------------------------------------------------------- AnimeAV1
  const AV_EPISODE = /^\/media\/([\w-]+)\/(\d{1,4}(?:\.\d)?)\/?$/;
  const AV_LANGUAGES = { SUB: SUBBED, DUB: 'Doblado' };
  /** Los datos van escritos en la página: media:{id:1,…,title:"…",…,episodes:[{id:2000,number:1},…]} */
  function readAvMedia(html) {
    const title = plain(parse(html.match(/\bmedia:\{id:\d+,(?:categoryId:\d+,)?title:("(?:[^"\\]|\\.)*")/)?.[1]));
    const list = html.match(/\bepisodes:\[((?:\{id:\d+,number:[\d.]+\},?)+)\]/)?.[1] || '';
    return {
      title, numbers: [...list.matchAll(/number:([\d.]+)/g)].map((found) => Number(found[1])),
      isFilm: /\bcategory:\{id:\d+,name:"Pel[ií]cula"/.test(html)
    };
  }
  const animeav = {
    name: 'AnimeAV1',
    async readPage(web, address) {
      const path = pathOf(address);
      const [, , number] = path.match(AV_EPISODE) || [];
      const slug = path.match(/^\/media\/([\w-]+)\/?$/)?.[1];
      if (!number && !slug) return null;
      const html = await web.html(address);
      const { title, numbers, isFilm } = readAvMedia(html);
      if (number) return /\bembeds:\{/.test(html) ? oneEpisode(title, Number(number), address, isFilm) : null;
      return wholeSeries(title, numbers, (each) => new URL(`/media/${slug}/${each}`, address).href, isFilm);
    },
    askServers: async (web, address) => serversIn('animeav', await web.html(address), (language) => AV_LANGUAGES[language] || language),
    seriesLink: async (_web, address) => new URL(`/media/${pathOf(address).match(AV_EPISODE)?.[1]}`, address).href
  };

  globalThis.AurionSeriesSites = { veranime, jkanime, tioanime, animeflv, animeflvor, monoschinos, animeav };
})();
