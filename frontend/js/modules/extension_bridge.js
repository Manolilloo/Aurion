/**
 * Aurion - Módulo Extension Bridge v2.0
 * Recepción de transmisiones desde la extensión Chromium (puerto 6800),
 * algoritmo de coincidencia léxica multi-título (Romaji, Inglés y Sinónimos) y rescate automático de carátulas.
 */

window.ExtensionBridgeModule = (function () {
  const ENOUGH_PICKS = 4;
  const SURE_SCORE = 0.75;      // por debajo, dos películas de la misma saga pasarían por la misma
  const STORE_KEY = 'aurion_unconfirmed';

  /**
   * Lo que ha llegado y falta por confirmar: un grupo por serie, con todos sus episodios.
   * { name, season, item, list, noAnswer, isSure, at, links: [{ episode, data }] }
   */
  let waiting = [];
  let line = Promise.resolve(); // los enlaces se atienden de uno en uno

  function normalizeTokens(str) {
    const stopWords = new Set([
      'season', 'temporada', 'part', 'parte', 'cour', 'the', 'animation', 'tv',
      'sub', 'espanol', 'latino', 'castellano', 'online', 'hd', 'ver', 'episodio', 'capitulo', 'ep'
    ]);
    return (str || '')
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 1 && !stopWords.has(w));
  }

  const SEASON_PATTERNS = [
    /\b(\d{1,2})(?:st|nd|rd|th|ª|a)\s+(?:season|temporada)\b/i,
    /\b(?:season|temporada)\s*(\d{1,2})\b/i,
    /\bS(\d{1,2})\b/i
  ];

  // "Jian Wangchao 2" es la segunda temporada; "Movie 2" no lo es
  const TRAILING_NUMBER = /(?<!\b(?:movie|film|pel[ií]cula))\s([2-9])$/i;

  // Temporada y parte que dice un título, o null si no menciona ninguna.
  function readSeason(title) {
    let text = String(title || '');
    let part = 1;
    text = text.replace(/\b(?:part|parte|cour)\s*(\d{1,2})\b/i, (_all, number) => {
      part = Number(number);
      return '';
    }).trim();

    let season = 0;
    if (/final\s*season|temporada\s*final/i.test(text)) season = 'final';
    for (const pattern of SEASON_PATTERNS) season ||= Number(text.match(pattern)?.[1] || 0);
    season ||= { II: 2, III: 3, IV: 4 }[text.match(/\s(II|III|IV)(?=$|[\s:])/)?.[1]] || 0;
    season ||= Number(text.match(TRAILING_NUMBER)?.[1] || 0);

    if (!season && part === 1) return null;
    return { season: season || null, part };
  }

  function withoutSeason(title) {
    let text = String(title || '').replace(/\b(?:part|parte|cour)\s*\d{1,2}\b/i, '')
      .replace(/(?:the\s+)?final\s*season|temporada\s*final/i, '');
    for (const pattern of SEASON_PATTERNS) text = text.replace(pattern, '');
    return text.trim().replace(/\s(?:II|III|IV)(?=$|[\s:])/, '').replace(TRAILING_NUMBER, '').trim() || String(title || '');
  }

  function sameSeason(a, b) {
    return (a?.season || 1) === (b?.season || 1) && (a?.part || 1) === (b?.part || 1);
  }

  const seasonNumber = (value) => (typeof value?.season === 'number' ? value.season : 0);

  // Ventaja del resultado que es justo la temporada recibida, según cualquiera de sus nombres.
  function seasonBonus(item, incoming) {
    if (!incoming) return 0;
    const names = [item.title, item.alt_title, ...(Array.isArray(item.synonyms) ? item.synonyms : [])];
    return Math.max(...names.map(name => {
      const found = readSeason(name);
      if (!found) return 0;
      if (sameSeason(found, incoming)) return 0.45;
      // Algunas webs llaman "Season 2" a lo que AniList llama "Part 2"
      return !found.season && incoming.part === 1 && found.part === incoming.season ? 0.2 : 0;
    }));
  }

  const comparable = (title) => normalizeTokens(title).join(' ');

  // Un nombre normal de una sola palabra ("Naruto") no es un código de la web.
  function looksLikeHash(name, pageTitle = '') {
    const text = String(name || '').trim();
    if (!/^[a-zA-Z0-9_\-]{6,30}$/.test(text)) return false;
    return /[\d_]/.test(text) || !/\s-\s(?:Ep|Cap)\s*\d+\s*$/i.test(pageTitle);
  }

  function calculateSinglePairScore(queryStr, candidateStr) {
    if (!queryStr || !candidateStr) return 0;
    const qClean = queryStr.toLowerCase().replace(/[^a-z0-9]/g, '');
    const cClean = candidateStr.toLowerCase().replace(/[^a-z0-9]/g, '');

    if (!qClean || !cClean) return 0;
    if (qClean === cClean) return 1.0;
    if (cClean.includes(qClean) || qClean.includes(cClean)) {
      const ratio = Math.min(qClean.length, cClean.length) / Math.max(qClean.length, cClean.length);
      if (ratio >= 0.65) return 0.88;
    }

    const qWords = normalizeTokens(queryStr);
    const cWords = normalizeTokens(candidateStr);
    if (qWords.length === 0 || cWords.length === 0) return 0;

    let matches = 0;
    qWords.forEach(qw => {
      if (cWords.some(cw => cw === qw || (cw.length > 3 && qw.length > 3 && (cw.startsWith(qw) || qw.startsWith(cw))))) {
        matches++;
      }
    });

    return matches / Math.max(qWords.length, cWords.length);
  }

  function calculateBestItemScore(query, item) {
    if (!item) return 0;
    const candidates = [
      item.title,
      item.alt_title,
      ...(Array.isArray(item.synonyms) ? item.synonyms : [])
    ].filter(Boolean);

    let best = 0;
    for (const cand of candidates) {
      const sc = calculateSinglePairScore(query, cand);
      if (sc > best) best = sc;
    }
    return best;
  }

  function extractSearchQuery(rawTitle, rawUrl = '') {
    let text = rawTitle || '';

    let seasonTag = '';
    // Solo la ruta: un servidor llamado s2.ejemplo.com no es una temporada 2
    let urlPath = '';
    try { urlPath = new URL(rawUrl).pathname; } catch (e) {}
    const fullSource = `${text} ${urlPath}`;
    const sMatch = fullSource.match(/(?:(?:temporada|season)\s*(\d+))|(?:\b(\d{1,2})[xX]\d+)|(?:\bS(\d{1,2})\b)/i);
    const isFinalSeason = /final\s*season|temporada\s*final/i.test(fullSource);

    if (isFinalSeason) {
      seasonTag = 'FINAL SEASON';
    } else if (sMatch) {
      const sNum = parseInt(sMatch[1] || sMatch[2] || sMatch[3], 10);
      if (sNum > 1) {
        seasonTag = `Season ${sNum}`;
      }
    }

    const isHash = /^[a-zA-Z0-9_\-]{6,30}$/.test(text.trim());
    const isGeneric = !text || text.trim().length < 3 || text.trim().toLowerCase() === 'episodio';

    if ((isGeneric || isHash) && rawUrl && typeof rawUrl === 'string') {
      try {
        const urlObj = new URL(rawUrl);
        const match = urlObj.pathname.match(/(?:episodio|ver|watch|anime)\/([a-zA-Z0-9\-]+)/i);
        if (match) {
          text = match[1].replace(/-(?:cap|ep|episodio)?-?\d+.*$/i, '').replace(/[-_]+/g, ' ');
        } else {
          const segments = urlObj.pathname.split('/').filter(Boolean);
          let slug = segments[segments.length - 1] || segments[0] || '';
          slug = slug.replace(/^ver[-_]/i, '').replace(/[-_](cap|episodio|episode)[-_]?\d+.*$/i, '').replace(/[-_]\d+$/, '');
          if (slug && slug.length > 3 && !slug.includes('.') && !/^[a-zA-Z0-9_\-]{6,30}$/.test(slug)) {
            text = slug.replace(/[-_]+/g, ' ');
          }
        }
      } catch (e) {}
    }

    let cleaned = text
      .replace(/^(Ver\s+Anime|Ver|Watch|Descargar|Download)\s+/i, '')
      .replace(/\b(sub\s*español|castellano|latino|dual|audio|hd|fhd|1080p|720p|online|gratis)\b.*/gi, '')
      .replace(/\s*-\s*(?:Ep|Cap|Episodio|Capitulo)\s*\d+.*$/i, '')
      .replace(/\b(capitulo|capítulo|episodio|episode|cap)\b[\s\-_]*\d*.*/gi, '')
      .replace(/[\(\[\{].*?[\)\]\}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (seasonTag && !new RegExp(seasonTag.replace(' ', '\\s*'), 'i').test(cleaned)) {
      cleaned = `${cleaned} ${seasonTag}`.trim();
    }

    return cleaned;
  }

  function extractEpisodeNumber(rawText) {
    if (!rawText) return 1;

    const capMatch = rawText.match(/(?:episodio|episode|capitulo|capítulo|cap|ep)[\s\.\-_]*(\d{1,4})/i);
    if (capMatch) return parseInt(capMatch[1], 10);

    const seMatch = rawText.match(/\d{1,2}[xX](\d{1,4})/i);
    if (seMatch) return parseInt(seMatch[1], 10);

    const endMatch = rawText.match(/[-_\/](\d{1,4})(?:\/|\?|$|\.html)/i);
    if (endMatch) return parseInt(endMatch[1], 10);

    return 1;
  }

  function siteOf(url) {
    try {
      const { protocol, hostname } = new URL(url);
      return /^https?:$/.test(protocol) ? hostname.replace(/^www\./, '') : '';
    } catch (e) {
      return '';
    }
  }

  const seasonNamedBy = (item) => readSeason(item.title) || readSeason(item.alt_title);
  /** Los nombres que no usan letras latinas se comparan tal cual. */
  const nameKey = (name) => comparable(withoutSeason(name)) || withoutSeason(name).toLowerCase();

  /**
   * Temporada de la serie elegida. Si su título no la dice vale la que decía la web, salvo que
   * entre las conocidas haya otra que sí sea esa: entonces la elegida es la primera.
   */
  function seasonOf(group) {
    const { item, season: incoming } = group;
    const named = seasonNamedBy(item);
    if (named) return { ...named, season: named.season || incoming?.season || null }; // «Part 2» no dice de cuál
    const base = comparable(item.title);
    const isTaken = incoming && [...group.list, ...(group.known || [])].some(other =>
      comparable(withoutSeason(other.title)) === base && sameSeason(seasonNamedBy(other), incoming));
    return isTaken ? null : incoming;
  }

  /** La que va en el sello: si nadie la dice, la que toca por el número de episodio. */
  const sealOf = (group, link = group.links[group.at] || group.links[0]) =>
    seasonNumber(seasonOf(group)) || window.AnimeQueue.volumeOf(group.item.volumes, link.episode) || 1;

  /** La serie, de la caja o de la cola, a la que pertenece lo que llega. */
  function findSeries(cleanName, incoming) {
    const Queue = window.AnimeQueue;
    const state = window.modeStates.anime;
    const candidates = Queue.all(state);
    const key = nameKey(cleanName);

    // Como la llama la web desde la que ya se confirmó
    const confirmed = candidates.filter(series => series.names.some(known => known.name === key));
    const same = confirmed.find(series => series.names.some(known => known.name === key && sameSeason(known.season, incoming)));
    if (same) return same;

    const baseName = withoutSeason(cleanName);
    let best = null, bestScore = SURE_SCORE;
    candidates.filter(series => !confirmed.includes(series)).forEach(series => {
      if (!sameSeason(incoming, readSeason(series.title) || readSeason(series.altTitle) || series.own)) return;
      const score = Math.max(
        calculateSinglePairScore(baseName, withoutSeason(series.title)),
        calculateSinglePairScore(baseName, withoutSeason(series.altTitle))
      );
      if (score > bestScore || (score === bestScore && !best)) { best = series; bestScore = score; }
    });
    return best;
  }

  function addEpisode(series, link) {
    const { episode, data } = link;
    const state = window.modeStates.anime;
    if (data.best_quality && replaceEpisode(state.queue, series, link)) return;
    const failed = window.AnimeFailures.replaceable(state.queue, series, episode, title => window.AnimeQueue.episodeOf(title));
    const number = failed ? episode : window.AnimeQueue.freeEpisode(window.AnimeQueue.episodesIn(state.queue, series), episode);
    const task = {
      id: 'task_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      title: `${series.title} - Ep ${number}`,
      series,
      ...sourceOf(data)
    };
    if (failed) { repair(failed, sourceOf(data)); return; }
    state.queue.push(task);
    window.renderQueueCard?.(task);
    window.updateTotalQueueSize?.();
    // De estos se manda la página del reproductor: la calidad se mira al empezar
    if (!task.best) window.pyCall('probe_stream_metadata', task.id, task.url, task.pageUrl);
  }

  /** De dónde se baja lo que ha llegado, sin haber empezado. */
  function sourceOf(data) {
    return {
      url: linkOf(data),
      pageUrl: data.page_url || '',
      webUrl: data.web_url || '',       // la página de la web, para abrirla si falla
      playerUrl: data.player_url || '', // para pedir otro enlace si este caduca
      language: data.accept_language || '',
      userAgent: data.user_agent || '', // hay servidores que solo sirven al navegador que pidió el enlace
      protocol: data.protocol || 'http',
      mirrors: data.mirrors || [],      // el mismo episodio en los demás reproductores de la web
      sources: data.sources || [],      // sus nombres, en el orden en que se prueban
      best: data.best_quality === true, // se comparan y se empieza por el de más calidad
      byHand: data.by_hand === true,    // también está en Filemoon, que solo puede abrir el usuario
      audio: data.audio || '',
      source: '',
      status: 'En cola',
      resolution: data.resolution && data.resolution !== 'Auto' ? data.resolution : 'N/D',
      bytes: data.bytes > 0 ? data.bytes : 0,
      progress: 0,
      speed: '0 KB/s'
    };
  }

  /** Lo que se vuelve a enviar ocupa el sitio del que falló y se baja sin pedir nada más. */
  function repair(failed, fresh) {
    Object.assign(failed, fresh, { reason: '', tried: [] });
    window.showAurionToast?.(`Episodio ${window.AnimeQueue.episodeOf(failed.title)} cambiado: se baja otra vez`, '', 'Ver', () => window.AnimeView.reveal(failed.id));
    window.AnimeView?.retry(failed.id);
  }

  /** El mismo episodio pedido otra vez, quizá en otro idioma: el que espera cambia y no se repite. */
  function replaceEpisode(queue, series, { episode, data }) {
    const task = queue.find(other => other.best && other.series === series && window.AnimeQueue.episodesIn([other], series)[0] === episode);
    if (!task || window.AnimeFailures.isFailed(task) || task.status === 'Cancelado') return false;
    if (task.status === 'En cola') {
      Object.assign(task, { url: linkOf(data), pageUrl: data.page_url || '', mirrors: data.mirrors || [], sources: data.sources || [], audio: data.audio || '', webUrl: data.web_url || '', byHand: data.by_hand === true });
      window.AnimeView?.notify('queue');
    }
    return true;
  }

  const linkOf = (data) => data.stream_url || data.streams?.[0] || data.page_url || '';

  // ---------------------------------------------------------------- lo que falta por confirmar
  /** Se guarda para que siga ahí si se cierra Aurion. */
  function changed() {
    try {
      const plain = waiting.map(({ known, ...group }) => group);
      window.localStorage?.setItem(STORE_KEY, JSON.stringify(plain));
    } catch (e) { /* sin espacio: siguen en memoria */ }
    window.AnimeView?.notify('unconfirmed');
  }

  function restore() {
    try {
      const saved = JSON.parse(window.localStorage?.getItem(STORE_KEY) || '[]');
      waiting = saved.filter(group => typeof group?.item?.title === 'string' && Array.isArray(group.list) && Array.isArray(group.links)
        && group.links.length && group.links.every(link => Number.isFinite(link?.episode) && linkOf(link.data || {})));
    } catch (e) { waiting = []; }
  }

  // ---------------------------------------------------------------- una serie entera de una web
  /** Lo que se enseña de un reparto: la primera entrega de la que han llegado episodios. */
  function usePlan(group, plan) {
    group.entries = plan.entries;
    if (plan.list.length) group.list = plan.list;
    group.links.forEach(link => {
      link.place = window.SeriesPlan.placeOf(plan, link.data.series.season, link.data.series.episode);
      link.episode = link.place.episode;
    });
    group.item = plan.entries[window.SeriesPlan.seasonsOf(group.links)[0].entry];
  }

  const enterPlace = (state, entries, place) => window.AnimeQueue.enter(state, entries[place.entry], place.season);

  /** Devuelve false si AniList no sabe repartirla: entonces va como un enlace cualquiera. */
  async function receivePlanned(link) {
    const Plan = window.SeriesPlan, state = window.modeStates.anime;
    const web = link.data.series, name = Plan.nameOf(web);
    const known = waiting.find(group => group.entries && group.name === name);
    const queued = window.AnimeQueue.all(state).flatMap(series => series.names).find(each => each.name === name);
    const plan = await Plan.ask({ title: web.title, layout: web.layout }, known?.animeId ?? queued?.animeId ?? null);
    if (!plan) return false;
    link.place = Plan.placeOf(plan, web.season, web.episode);
    link.episode = link.place.episode;

    if (known) {
      const same = known.links.find(other => other.data.series.season === web.season && other.data.series.episode === web.episode);
      if (same) Object.assign(same, link); else known.links.push(link);
      changed();
      window.ArrivalView.refresh(known);
      return true;
    }
    const isHere = queued || (plan.isSure && window.AnimeQueue.all(state).some(series => plan.entries.some(entry => entry.title === series.title)));
    if (isHere) {
      window.expandCenterWorkspace?.();
      addEpisode(enterPlace(state, plan.entries, link.place), link);
      window.playSynth?.('on');
      return true;
    }
    const group = { name, season: null, links: [link], at: 0, list: [], animeId: null, isSure: plan.isSure, noAnswer: false };
    usePlan(group, plan);
    waiting.push(group);
    changed();
    ask(group);
    return true;
  }

  function confirmPlan(group, isShown) {
    const state = window.modeStates.anime, Queue = window.AnimeQueue;
    const seasons = window.SeriesPlan.seasonsOf(group.links.filter(link => !link.isOff));
    const entered = seasons.map(({ season, entry, links }) => {
      const series = enterPlace(state, group.entries, { season, entry });
      series.own ||= { season, part: 1 };
      series.names.push({ name: group.name, season: null, animeId: group.animeId });
      links.forEach(link => addEpisode(series, link));
      return series;
    });
    if (isShown && entered.length) { Queue.show(entered[0]); paint(entered[0]); }
    drop(group);
  }

  function drop(group) {
    waiting = waiting.filter(other => other !== group);
    changed();
  }

  /** Pasa un grupo a la cola. Las demás series que ya estén en ella se quedan. */
  function confirm(group, isShown = true) {
    if (group.entries) { confirmPlan(group, isShown); return; }
    const Queue = window.AnimeQueue;
    const state = window.modeStates.anime;
    const own = seasonOf(group);
    const series = Queue.enter(state, group.item, sealOf(group));
    series.own ||= own;
    // Cómo llama la web a esta serie: sus demás episodios entran sin volver a preguntar
    series.names.push({ name: group.name, season: group.season });
    if (isShown) Queue.show(series);
    [...group.links].sort((a, b) => a.episode - b.episode).forEach(link => {
      addEpisode(seasonNumber(own) ? series : Queue.placeIn(state, series, link.episode), link);
    });
    if (isShown) paint(series);
    drop(group);
  }

  function paint(series) {
    if (series.image && window.pywebview?.api?.get_dominant_colors) {
      window.pyCall('get_dominant_colors', series.image).then(palette => {
        if (palette?.accent1 && window.modeStates.anime.series === series) window.applyDynamicPalette?.(palette.accent1, palette.accent2);
      });
    } else if (series.color) {
      window.applyDynamicPalette?.(series.color, '#8a2be2');
    }
  }

  /** La serie elegida se ve en Anime, no detrás de otra pantalla. */
  function clearTheWay() {
    if (window.HistoryModule?.isOpen()) window.HistoryModule.closeModal();
    if (window.SettingsView?.isOpen()) window.SettingsView.close();
    if (window.currentMode !== 'anime') window.setAppMode?.('anime', true);
  }

  const next = () => waiting.at(-1) || null;

  const hooks = {
    groups: () => waiting,
    changed,
    seasonOf(group) {
      if (!group.entries) return sealOf(group);
      const seasons = window.SeriesPlan.seasonsOf(group.links).map(each => each.season);
      return seasons.length > 1 ? `${seasons[0]}-${seasons.at(-1)}` : seasons[0];
    },
    /** Otra serie elegida a mano: sus episodios se reparten de nuevo. false si no se ha podido. */
    async change(group, item) {
      if (!group.entries) return true;
      const { title, layout } = group.links[0].data.series;
      const plan = item.id ? await window.SeriesPlan.ask({ title, layout }, item.id) : null;
      if (!plan) return false;
      group.animeId = item.id;
      usePlan(group, plan);
      changed();
      return true;
    },
    loadVolumes: (item) => window.AnimeQueue.loadVolumes(item),
    factsOf: ({ data }) => ({
      resolution: data.best_quality ? data.audio || 'La mejor' : data.resolution && data.resolution !== 'Auto' ? data.resolution : '',
      bytes: data.bytes > 0 ? data.bytes : 0,
      note: data.best_quality ? 'En la mejor calidad' : '',
      site: siteOf(data.page_url)
    }),
    async search(text, group) {
      if (!group?.entries) return window.pyCall('search_media', 'anime', text);
      const found = await window.pyCall('search_anime', text);
      return found && found.map(({ entries }) => entries[0]);
    },
    /** Confirma un grupo y devuelve el siguiente. */
    add(group) {
      clearTheWay();
      confirm(group);
      return next();
    },
    /** Todos los que se reconocen bien y el que se está viendo, que queda puesto en la caja. */
    addAll(shown) {
      clearTheWay();
      waiting.filter(group => group !== shown && group.isSure).forEach(group => confirm(group, false));
      confirm(shown);
      return next();
    },
    discard(group) {
      drop(group);
      return next();
    }
  };

  // ---------------------------------------------------------------- llegada
  function handleLinkReceived(data) {
    line = line.then(() => receiveLink(data)).catch(error => console.error('[Extensión] No se pudo atender el enlace:', error));
    return line;
  }

  async function receiveLink(data) {
    const url = linkOf(data);
    if (!url) return;
    const state = window.modeStates.anime;
    if (window.currentMode === 'youtube') window.setAppMode?.('anime', true);
    if (state.queue.some(task => task.url === url && !window.AnimeFailures.isFailed(task))) return;
    if (waiting.some(group => group.links.some(link => linkOf(link.data) === url))) return;

    // Enviado desde la página de uno que falló: es ese, aunque la web lo numere de otra forma
    const failed = window.AnimeFailures.fromPage(state.queue, data.web_url);
    if (failed) {
      window.expandCenterWorkspace?.();
      repair(failed, sourceOf(data));
      return;
    }

    const link = { episode: extractEpisodeNumber(`${data.page_title || ''} ${data.page_url || ''}`) ?? 1, data };
    if (data.series && await receivePlanned(link)) return;
    const cleanName = extractSearchQuery(data.page_title, data.page_url);
    const season = readSeason(cleanName);
    const hasNoName = !cleanName || /^episod(io|e)$/i.test(cleanName) || looksLikeHash(cleanName, data.page_title);

    // De una serie que ya está puesta o en la cola: entra sin preguntar ni quitar la web de delante
    const series = hasNoName ? window.AnimeQueue.active(state) : findSeries(cleanName, season);
    if (series) {
      window.expandCenterWorkspace?.();
      addEpisode(season ? series : window.AnimeQueue.placeIn(state, series, link.episode), link);
      window.playSynth?.('on');
      return;
    }

    // De una serie que ya espera respuesta: se junta con ella
    const name = nameKey(cleanName);
    const known = waiting.find(group => group.name === name && sameSeason(group.season, season));
    if (known) {
      const same = data.best_quality && known.links.find(other => other.data.best_quality && other.episode === link.episode);
      if (same) {
        same.data = data;
        changed();
        window.ArrivalView.refresh(known);
        return;
      }
      link.episode = window.AnimeQueue.freeEpisode(known.links.map(other => other.episode), link.episode);
      known.links.push(link);
      changed();
      window.ArrivalView.refresh(known);
      return;
    }

    const group = { name, season, links: [link], at: 0, ...await propose(cleanName, season) };
    if (group.list.length === 0 && looksLikeHash(cleanName, data.page_title)) return;
    if (!season) await window.AnimeQueue.loadVolumes(group.item);
    waiting.push(group);
    changed();
    ask(group);
    addSiblings(cleanName, group);
  }

  /** Lo último que llega sale delante, salvo que se esté escribiendo en la pregunta anterior. */
  function ask(group) {
    if (window.ArrivalView.isBusy()) { window.ArrivalView.refresh(group); return; }
    window.ArrivalView.show(group);
    window.pyCall('bring_forward');
  }

  /** La serie de AniList que más se parece y las demás. */
  async function propose(cleanName, season) {
    const unknown = { title: cleanName, image: '', meta: 'Sin carátula disponible' };
    let list = null;
    try {
      list = await window.pyCall('search_media', 'anime', cleanName);
      // Si no encontró con "Season X", probar con el nombre base limpio
      if (list?.length === 0 && /season\s*\d+/i.test(cleanName)) {
        list = await window.pyCall('search_media', 'anime', cleanName.replace(/season\s*\d+/gi, '').trim());
      }
    } catch (e) { /* como sin respuesta */ }
    if (!list?.length) return { item: unknown, list: [], noAnswer: !list, isSure: false };

    let item = list[0], best = -1;
    list.forEach((candidate, index) => {
      // Contra Romaji, Inglés y Sinónimos, con ligera ventaja al primer resultado de AniList
      let score = calculateBestItemScore(cleanName, candidate) + (index === 0 ? 0.08 : 0) + seasonBonus(candidate, season);
      if (/final\s*season/i.test(cleanName) && /final/i.test(`${candidate.title || ''} ${candidate.alt_title || ''}`)) score += 0.55;
      if (score > best) { best = score; item = candidate; }
    });
    // Es segura si el nombre se parece y la temporada no se contradice
    const fits = season ? seasonBonus(item, season) > 0 : !seasonNamedBy(item);
    const names = [item.title, item.alt_title, ...(item.synonyms || [])].filter(Boolean).map(withoutSeason);
    const likeness = Math.max(...names.map(name => calculateSinglePairScore(withoutSeason(cleanName), name)));
    return { item, list, noAnswer: false, isSure: fits && likeness >= SURE_SCORE };
  }

  /** Con «Season 2» AniList solo da esa temporada: las demás se buscan por el nombre a secas. */
  async function addSiblings(cleanName, group) {
    const baseName = withoutSeason(cleanName);
    if (group.list.length >= ENOUGH_PICKS || baseName === cleanName) return;
    try {
      const more = await window.pyCall('search_media', 'anime', baseName);
      const fresh = (more || []).filter(item => !group.list.some(other => other.id === item.id));
      if (!fresh.length || !waiting.includes(group)) return;
      group.list = [...group.list, ...fresh];
      changed();
      window.ArrivalView.refresh(group, true);
    } catch (e) {}
  }

  restore();
  window.ArrivalView.connect(hooks);

  return {
    handleLinkReceived,
    seasonIn: (title) => seasonNumber(readSeason(title)),
    unconfirmed: () => waiting,
    resume: () => { if (waiting.length) window.ArrivalView.show(next()); }
  };
})();
