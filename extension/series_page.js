/*
 * En una serie o un episodio: nada más entrar enseña la barra con los idiomas y los episodios, sin abrir
 * ningún reproductor. Cómo se lee cada web está en series_sites.js. Al abrir la lista o al descargar comprueba cada episodio: los que no se pueden bajar en
 * el idioma elegido se quedan tachados, con su motivo, y no se envían. Del resto elige Aurion.
 * Si la web cambia y no se entiende, calla: content.js sigue ofreciendo lo que se ponga a reproducir.
 */
(() => {
  if (globalThis.__aurionSeriesPage) return;
  globalThis.__aurionSeriesPage = true;
  const siteName = globalThis.AurionPlayers.siteName(location.hostname);
  if (!Object.hasOwn(globalThis.AurionSeriesSites, siteName)) return;
  const site = globalThis.AurionSeriesSites[siteName];

  const { layoutOf } = globalThis.AurionSeries;
  const LANGUAGE_KEY = 'seriesLanguage';
  const AT_ONCE = 2;            // consultas a la vez: la web no debe notarlo
  const MANY_EPISODES = 100;    // con más, no se marcan todos: solo la temporada que toque
  const GROUP = 50;             // una lista larga se enseña en tandas, para marcarlas de golpe
  const WAIT_MS = 15000;
  const FREE_REQUESTS = 8;
  const GUIDE_WAIT_MS = 6000;   // lo que se espera a que Aurion diga las temporadas antes de seguir sin ellas

  let page = null;
  let address = '';             // la página que se está enseñando
  let visit = 0;                // cambia con la página: lo que se estaba leyendo ya no interesa
  let groups = [];              // las temporadas como se enseñan
  let bar = null;
  let isActive = true;          // mientras lo sea, content.js no pone su barra
  let languages = [];
  let language = '';
  let isBusy = false;
  let isSending = false;
  let hasTouched = false;       // ya ha marcado algo a mano: no se le cambia
  let shown = { state: 'looking', message: 'Buscando idiomas', progress: 0 };
  const marked = new Set();     // lo que quiere el usuario, se pueda bajar o no
  const own = new Map();        // dirección → idioma, si no es el de los demás
  const lookups = new Map();    // dirección → promesa con [{ name, players }]
  const alive = new Map();      // reproductores → promesa: ¿funciona alguno?
  const checks = new Map();     // idioma y dirección → null si se puede bajar, o { text, others, byHand }
  let isLooking = false;        // comprobando con la lista abierta, sin bloquear nada
  let looked = [0, 0];
  let round = 0;                // cambia con el idioma: lo que se estaba mirando ya no interesa

  let watched = null;           // el vídeo que el usuario ha puesto a mano en esta página
  let isWatching = false;       // está elegido «Lo que estás viendo»
  const WATCHED = 'Lo que estás viendo';

  globalThis.AurionSeriesPage = { isActive: () => isActive, onMedia };

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const allEpisodes = () => page.seasons.flatMap((season) => season.episodes);
  const languageOf = (episode) => own.get(episode.url) || language;
  const keyOf = (episode) => `${languageOf(episode)} ${episode.url}`;
  const problemOf = (episode) => checks.get(keyOf(episode)) || null;
  const chosen = () => allEpisodes().filter((episode) => marked.has(episode.url) && !problemOf(episode));
  const problems = () => new Map(allEpisodes().filter(problemOf).map((episode) => [episode.url, problemOf(episode)]));

  /** Hace cola: nunca hay más de AT_ONCE tareas a la vez, las pida quien las pida. */
  const waiting = [];
  let running = 0;
  function inTurn(task) {
    return new Promise((resolve, reject) => {
      waiting.push(() => task().then(resolve, reject));
      if (running < AT_ONCE) work();
    });
  }
  async function work() {
    running += 1;
    while (waiting.length) await waiting.shift()();
    running -= 1;
  }

  /** Las primeras salen seguidas; después, a su ritmo. */
  let nextAt = 0;
  let closedUntil = 0;          // la web ha dicho basta: hasta entonces no se le pide nada
  const minutesClosed = () => Math.max(Math.ceil((closedUntil - Date.now()) / 60000), 0);
  async function takeTurn() {
    if (!site.pace) return;
    nextAt = Math.max(nextAt, Date.now() - FREE_REQUESTS * site.pace) + site.pace;
    if (nextAt > Date.now()) await pause(nextAt - Date.now());
  }

  async function getText(url, options = {}) {
    await takeTurn();
    if (minutesClosed()) throw new Error('HTTP 429');
    const answer = await fetch(url, { ...options, signal: AbortSignal.timeout(WAIT_MS) });
    if (answer.status === 429) closedUntil = Date.now() + (Number(answer.headers.get('Retry-After')) || 60) * 1000;
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    return answer.text();
  }

  const noAnswer = () => (minutesClosed()
    ? `${site.name} pide un descanso: vuelve en ${minutesClosed()} min` : `${site.name} no contesta. Prueba dentro de un rato`);

  // ---------------------------------------------------------------- servidores de un episodio
  /** Con qué se lee la web. La página que se está viendo no se vuelve a pedir. */
  const web = {
    ask: getText,
    html: (url) => (url === location.href ? globalThis.AurionPlayers.readPage() : getText(url)),
    page: async (url) => (url === location.href ? document : new DOMParser().parseFromString(await getText(url), 'text/html'))
  };
  const askServers = (url) => site.askServers(web, url);

  /** Se recuerda lo encontrado; lo que falla se puede volver a pedir. */
  function serversOf(url) {
    if (!lookups.has(url)) {
      const asking = askServers(url).catch(async (error) => {
        if (minutesClosed()) throw error;
        await pause(1500);
        return askServers(url);
      });
      asking.catch(() => lookups.delete(url));
      lookups.set(url, asking);
    }
    return lookups.get(url);
  }

  // ---------------------------------------------------------------- ¿se puede bajar?
  /** false solo si se sabe que ninguno funciona. En la duda decide Aurion, que prueba todos. */
  function isAnyAlive(players) {
    if (!players.length) return Promise.resolve(false);
    const key = players.join(' ');
    if (!alive.has(key)) {
      alive.set(key, chrome.runtime.sendMessage({ type: 'AURION_ALIVE', players }).then((reply) => reply?.isAlive !== false, () => true));
    }
    return alive.get(key);
  }

  /** null si se puede bajar; si no, por qué y en qué idiomas sí. */
  async function examine(episode, wanted) {
    const found = await serversOf(episode.url);
    const mine = found.find((each) => each.name === wanted);
    if (mine && await isAnyAlive(mine.players)) return null;
    const others = [];
    // Filemoon pide al usuario que lo abra él: es lo último, pero el episodio está
    const byHand = Boolean(mine) && await isAnyAlive(mine.byHand || []);
    for (const each of found) if (each !== mine && await isAnyAlive(each.players)) others.push(each.name);
    const name = page.kind === 'one' ? 'Este episodio' : `El ${numbers([episode])}`;
    if (!found.length) return { text: `${name} no tiene ningún reproductor que Aurion sepa abrir`, others };
    if (byHand) return { text: `${name} en ${wanted} solo queda en Filemoon`, others, byHand };
    return { text: mine ? `${name} en ${wanted} no funciona: sus reproductores están caídos` : `${name} no está en ${wanted}`, others };
  }

  /** Comprueba los que falten. Devuelve los que la web no ha contestado, que se pueden volver a pedir. */
  async function check(episodes, onStep) {
    const failed = [];
    const mine = round;
    let done = 0;
    await Promise.all(episodes.map((episode) => inTurn(async () => {
      const key = keyOf(episode);
      if (!isActive || mine !== round) return;
      try {
        if (!checks.has(key)) checks.set(key, await examine(episode, languageOf(episode)));
      } catch (_) {
        failed.push(episode);
      }
      done += 1;
      if (mine === round) onStep(done, episodes.length);
    })));
    return episodes.filter((episode) => failed.includes(episode));
  }

  /** Con la lista abierta se va comprobando lo marcado, para verlo antes de enviar nada. */
  async function look() {
    if (isLooking || isBusy || !language) return;
    const episodes = chosen().filter((episode) => !checks.has(keyOf(episode)));
    if (!episodes.length) return;
    const mine = round;
    isLooking = true;
    looked = [0, episodes.length];
    render();
    await check(episodes, (done, total) => { looked = [done, total]; if (!isBusy) render(); });
    if (mine !== round) return;
    isLooking = false;
    render();
  }

  /** En la página de un episodio se mira nada más entrar: es uno solo. */
  async function lookAtOne() {
    if (page.kind !== 'one') return;
    const [episode] = allEpisodes();
    await look();
    if (!isBusy && isActive && problemOf(episode)) showProblems([episode]);
  }

  // ---------------------------------------------------------------- barra
  function show(state, message = '', progress = 0) {
    shown = { state, message, progress };
    render();
  }

  /** Lo que se pone a reproducir se puede enviar tal cual. Es lo primero si no hay otra forma de bajarlo. */
  function onMedia(media) {
    if (page?.kind !== 'one' || isBusy) {
      watched = media;
      isWatching = isWatching && Boolean(media);
      return;
    }
    const isNew = media && media.url !== watched?.url;
    watched = media;
    if (!media) isWatching = false;
    else if (isNew && (media.isByHand || problemOf(allEpisodes()[0]))) isWatching = true;
    if (isNew || !media) show('idle');
    else render();
  }

  async function sendWatched() {
    isBusy = true;
    show('sending');
    const { state, message } = await globalThis.AurionPage.sendWatched().catch(() => ({ state: 'error', message: 'Recarga la página y prueba otra vez' }));
    isBusy = false;
    show(state, message);
  }

  function describe() {
    if (isWatching) return globalThis.AurionPlayerBar.describeMedia(watched);
    const count = chosen().length;
    if (page.kind === 'one') return ['Mejor calidad'];
    if (isLooking) return [`Comprobando ${looked[0]} de ${looked[1]}`];
    return [count === 1 ? '1 episodio' : `${count} episodios`, 'Mejor calidad'];
  }

  function render() {
    if (!bar) return;
    const count = chosen().length;
    bar.render({
      title: page.title,
      media: isWatching ? watched : { url: location.href },
      facts: describe(),
      choices: [...languages.map((name) => ({ label: name, isChosen: !isWatching && name === language })), ...(watched && page.kind === 'one' ? [{ label: WATCHED, isChosen: isWatching }] : [])],
      state: shown.state,
      message: shown.message,
      progress: shown.progress,
      action: isWatching ? 'Enviar a Aurion' : page.kind === 'one' ? 'Descargar' : `Descargar ${count}`,
      wait: shown.message.startsWith('Enviando') ? '' : 'Un momento',
      isBlocked: !isWatching && (!count || !language)
    });
    if (page.kind === 'series') bar.renderEpisodes(groups, new Set(chosen().map((episode) => episode.url)), { isBusy, problems: problems(), own, language });
  }

  function changed() {
    if (!isBusy) show('idle');
  }

  const numbers = (list) => {
    const several = page.seasons.length > 1;
    const names = list.slice(0, 6).map((episode) => {
      const season = page.seasons.find((each) => each.episodes.includes(episode));
      return several ? `${season.number}x${episode.number}` : String(episode.number);
    });
    return names.join(', ') + (list.length > names.length ? ` y ${list.length - names.length} más` : '');
  };

  // ---------------------------------------------------------------- descargar
  /** Cómo reparte la web la serie entera. Desde un episodio suelto hay que ir a mirarlo a su página. */
  let layout = null;
  async function readLayout() {
    if (layout) return layout;
    let seasons = page.seasons;
    try {
      const url = page.kind === 'one' && page.series && await site.seriesLink(web, address);
      if (url) seasons = (await site.readPage(web, url))?.seasons || seasons;
    } catch (_) { /* Aurion lo coloca con lo que haya */ }
    layout = layoutOf(seasons);
    return layout;
  }

  async function deliver(episode) {
    const { players, byHand = [] } = (await serversOf(episode.url)).find((each) => each.name === languageOf(episode));
    const season = page.seasons.find((each) => each.episodes.includes(episode)).number;
    return chrome.runtime.sendMessage({
      type: 'AURION_ENQUEUE',
      payload: {
        page_title: episode.name, page_url: episode.url, web_url: episode.url, stream_url: players[0], players,
        protocol: 'http', resolution: 'Auto', bytes: 0, best_quality: true, audio: languageOf(episode), by_hand: byHand.length > 0,
        series: page.series ? { title: page.series, season, episode: episode.number, layout: await readLayout() } : null
      }
    });
  }

  /** Lo que ha salido mal se enseña antes de enviar el resto: el botón queda listo para seguir sin ello. */
  function showProblems(found) {
    if (page.kind === 'one') {
      const { text, others, byHand } = problemOf(found[0]);
      // Quizá ya lo ha puesto mientras se comprobaba
      if (watched) { isWatching = true; show('idle'); return; }
      if (byHand) { show('error', 'Queda Filemoon: dale a sus dos plays'); return; }
      show('error', others.length ? `${text}. Prueba en ${others.join(' o ')}` : text);
      return;
    }
    show('idle', found.length === 1 ? `${problemOf(found[0]).text}` : `${found.length} no se pueden bajar en ${language}`);
    bar.openEpisodes();
  }

  async function download() {
    if (isBusy) return;
    if (isWatching) { await sendWatched(); return; }
    if (!languages.length) { findLanguages(); return; }
    // En la página de un episodio, repetir es volver a comprobarlo
    if (page.kind === 'one') { checks.clear(); alive.clear(); }
    const wanted = chosen();
    if (!wanted.length || !language) return;
    round += 1;
    const mine = visit;
    isLooking = false;
    isBusy = isSending = true;
    const progress = (done) => (wanted.length > 1
      ? show('sending', `Comprobando ${done} de ${wanted.length}`, done / wanted.length) : show('sending', 'Buscando servidores'));
    progress(0);
    try {
      const failed = await check(wanted, progress);
      if (!isActive || mine !== visit) return;
      const troubles = wanted.filter(problemOf);
      if (troubles.length) {
        isBusy = false;
        showProblems(troubles);
        return;
      }
      const ready = wanted.filter((episode) => !failed.includes(episode));
      if (!ready.length) {
        show('error', noAnswer());
        return;
      }
      show('sending', 'Enviando a Aurion', 1);
      for (const episode of ready) {
        const answer = await deliver(episode);
        if (mine !== visit) return;
        if (!answer?.ok) {
          show('error', answer?.offline ? 'Abre Aurion y prueba otra vez' : 'Aurion no ha aceptado los episodios');
          return;
        }
      }
      show('sent', failed.length ? `${ready.length} de ${wanted.length}. ${minutesClosed() ? `${noAnswer()} para el resto` : `Sin respuesta: ${numbers(failed)}`}` : '');
    } catch (_) {
      // La extensión se recargó con esta pestaña abierta
      if (mine === visit) show('error', 'Recarga la página y prueba otra vez');
    } finally {
      if (mine === visit) {
        isBusy = isSending = false;
        render();
      }
    }
  }

  // ---------------------------------------------------------------- al entrar
  /** Los idiomas salen del primer episodio y del último: los nuevos suelen tardar en doblarse. */
  async function findLanguages() {
    const mine = visit;
    isBusy = true;
    show('looking', 'Buscando idiomas');
    const episodes = allEpisodes();
    const ends = [...new Set([episodes[0].url, episodes.at(-1).url])];
    const [answers] = await Promise.all([
      Promise.allSettled(ends.map(serversOf)), Promise.race([readSeasons(), new Promise((resolve) => setTimeout(resolve, GUIDE_WAIT_MS))])
    ]);
    if (mine !== visit) return;
    isBusy = false;
    if (!isActive) return;
    const names = answers.flatMap((answer) => answer.value || []).map((each) => each.name);
    languages = [...new Set(names)];
    if (!languages.length) {
      const isDown = answers.some((answer) => answer.status === 'rejected');
      if (page.kind === 'series') show('error', isDown ? noAnswer() : 'No encuentro servidores que Aurion sepa abrir');
      else stop();
      return;
    }
    const saved = (await chrome.storage.local.get([LANGUAGE_KEY]).catch(() => null))?.[LANGUAGE_KEY];
    if (mine !== visit) return;
    language = pickLanguage(saved);
    isWatching = page.kind === 'one' && Boolean(watched?.isByHand);
    show('idle');
    lookAtOne();
  }

  /** El de la última vez. «Doblado» es latino o castellano, y la web no dice cuál. */
  function pickLanguage(saved) {
    if (languages.includes(saved)) return saved;
    const isDubbed = (name) => ['Latino', 'Castellano', 'Doblado'].includes(name);
    return (isDubbed(saved) && languages.includes('Doblado') && 'Doblado') || (saved === 'Doblado' && languages.find(isDubbed)) || languages[0];
  }

  /** Aurion sabe qué temporadas tiene la serie y cuál está puesta en su ventana. Cerrado, todo sigue como en la web. */
  let asking = null;
  function readSeasons() {
    if (page.kind !== 'series' || !page.series) return null;
    asking ??= askSeasons().catch(() => {});
    return asking;
  }

  async function askSeasons() {
    const mine = visit;
    const all = allEpisodes();
    const rows = page.seasons.flatMap(({ number, episodes }) => episodes.map((episode) => [number, episode.number]));
    const reply = await chrome.runtime.sendMessage({ type: 'AURION_SEASONS', title: page.series, layout: layoutOf(page.seasons), episodes: rows });
    const { groups: seasons, places, marked: wanted, isChosen } = reply?.guide || {};
    if (mine !== visit || !isActive || !reply?.ok || places?.length !== all.length || !Array.isArray(seasons) || !Array.isArray(wanted)) return;
    // Con una sola temporada larga se quedan las tandas, más cómodas
    if (seasons.length > 1) {
      groups = seasons.map(({ label, season }, at) => ({ number: season, label, episodes: all.filter((_, index) => places[index] === at) }));
    }
    if (!hasTouched && !isSending && (isChosen || all.length > MANY_EPISODES) && seasons.length > 1) mark(wanted.flatMap((at) => groups[at]?.episodes || []));
    render();
    if (bar.isListOpen()) look();
  }

  function mark(episodes) {
    marked.clear();
    episodes.forEach((episode) => marked.add(episode.url));
  }

  /** Una lista larga y sin temporadas se parte en tandas: 1-50, 51-100… */
  function groupsOf(seasons) {
    if (seasons.length > 1 || seasons[0].episodes.length <= MANY_EPISODES) return seasons;
    const { number, episodes } = seasons[0];
    return Array.from({ length: Math.ceil(episodes.length / GROUP) }, (_, index) => {
      const part = episodes.slice(index * GROUP, (index + 1) * GROUP);
      return { number, label: `${part[0].number}-${part.at(-1).number}`, episodes: part };
    });
  }

  /** Deja el sitio a la barra de siempre. */
  function stop() {
    isActive = false;
    bar?.hide();
    globalThis.AurionPage?.refresh();
  }

  /** AnimeAV1 cambia de página sin recargar: se empieza de nuevo con lo que haya ahora. */
  function forget() {
    bar?.hide();
    globalThis.AurionPage?.hide?.();
    visit += 1;
    round += 1;
    bar = page = watched = layout = asking = null;
    [marked, own, checks, alive].forEach((each) => each.clear());
    languages = [];
    language = '';
    isBusy = isLooking = isWatching = isSending = hasTouched = false;
    isActive = true;
    shown = { state: 'looking', message: 'Buscando idiomas', progress: 0 };
  }

  async function start() {
    const mine = visit;
    address = location.href;
    const found = await site.readPage(web, address).catch(() => null);
    if (mine !== visit) return;
    page = found;
    if (!page) { stop(); return; }
    groups = groupsOf(page.seasons);
    const all = allEpisodes();
    mark(all.length > MANY_EPISODES ? groups[0].episodes : all);

    bar = globalThis.AurionPlayerBar.create({
      isFloating: page.kind === 'series',
      needsPlayer: false,
      onSend: download,
      onChoose: (index) => {
        isWatching = index >= languages.length;
        if (isWatching) { changed(); return; }
        language = languages[index];
        own.clear();
        round += 1;
        isLooking = false;
        chrome.storage.local.set({ [LANGUAGE_KEY]: language }).catch(() => {});
        changed();
        if (page.kind === 'one') lookAtOne();
        else if (bar.isListOpen()) look();
      },
      onMark: (urls, isOn) => {
        hasTouched = true;
        urls.forEach((url) => (isOn ? marked.add(url) : marked.delete(url)));
        changed();
        look();
      },
      // Otro idioma, solo para estos episodios
      onPick: (urls, name) => {
        hasTouched = true;
        for (const url of urls) {
          own.set(url, name);
          marked.add(url);
          checks.set(`${name} ${url}`, null);
        }
        changed();
      },
      onOpen: (url) => window.open(url, '_blank', 'noopener'),
      onList: look,
      onClose: () => {
        isActive = false;
        bar.hide();
      }
    });
    render();
    bar.show();
    findLanguages();
  }

  function begin() {
    // El reproductor llega después que la página, y puede moverse
    const timer = setInterval(() => {
      if (!globalThis.chrome?.runtime?.id) {
        clearInterval(timer);
        bar?.hide();
      } else if (new URL(location.href).pathname !== new URL(address).pathname) {
        forget();
        start();
      } else if (isActive && !document.hidden) bar?.place();
    }, 1000);
    start();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin, { once: true });
  else begin();
})();
