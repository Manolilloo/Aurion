/**
 * Aurion - Vista de Anime
 *
 * Pinta la sección a partir de `modeStates.anime` y delega cada acción en los controles
 * que ya existían en la cabina (Cine sigue usándola). Así la lógica de descargas, el
 * guardado de config.json y los contratos con Python siguen en un único sitio.
 */
window.AnimeView = (function () {
  const NO_TITLE = 'Esperando consulta...';
  const FINISHED = new Set(['Completado', 'Cancelado', 'Error', 'Fallo al descargar', 'Stream inválido']);
  const FAILED = new Set(['Error', 'Fallo al descargar', 'Stream inválido']);
  const CONFIG_CHOICES = {
    fmt: [['mkv', 'MKV'], ['mp4', 'MP4']],
    simul: [['1', '1'], ['4', '4'], ['8', '8']],
    threads: [['4', '4'], ['8', '8'], ['16', '16']]
  };

  const Library = window.AnimeLibrary;
  const Motion = window.AnimeMotion;
  const Scenery = window.AnimeScenery;
  const Options = window.AnimeOptions;
  const Music = window.AnimeMusic;
  const Saga = window.AnimeSaga;
  const Discover = window.AnimeDiscover;
  const Calendar = window.AnimeCalendar;
  const $ = id => document.getElementById(id);
  const el = {};

  let isReady = false;
  let isBound = false;
  let frame = 0;
  const dirty = new Set();

  let shownSeries = null;      // clave de la serie pintada, para saber cuándo animar
  let chosenTitle = '';        // serie recién elegida por el usuario: su opening suena solo
  let flight = null;           // origen de la portada que viaja a la caja
  let batch = new Set();       // tareas del lote lanzado
  let notice = null;           // aviso breve en el obi
  let noticeTimer = 0;
  let disk = null;

  const rows = new Map();
  let groups = null;
  let shownKey = '';
  let library = { folder: '', available: true, complete: true, signature: '', request: 0 };
  let shelfSort = 'recent';
  let libraryTimer = 0;
  let popEpisode = null;
  let popAnchor = null;
  let activeArt = '';
  let tomeOpener = null;       // control que abrió el tomo; null si está cerrado
  let isTomeKeyed = false;     // se abrió con el teclado: al cerrar, sin animación y con el foco de vuelta
  let askedPortal = null;      // visita en espera mientras se avisa de que falta la extensión
  let skipExtension = false;   // el usuario prefirió seguir sin ella durante esta sesión
  let paintedCover = null;
  let siteStatus = {};
  let sitesCheckedAt = 0;
  const watchNames = new Map(); // nombre elegido para buscar cada serie en los sitios

  // groups: animes encontrados con sus temporadas; list: lo que toca enseñar; shown: la página a la vista
  const search = { query: '', groups: [], group: 0, list: [], shown: [], page: 0, focus: 0, kind: 'all', airing: 'all', sort: 'seasons', status: 'idle', request: 0, timer: 0, confirm: null };
  const CARDS_PER_PAGE = 8;

  // ---------------------------------------------------------------- utilidades
  const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const isActive = () => document.body.classList.contains('mode-anime');
  const click = target => (typeof target === 'string' ? $(target) : target)?.click();

  function sizeText(bytes) {
    if (!bytes || bytes <= 0) return '';
    const mb = bytes / 1048576;
    const [value, unit] = mb >= 1024 ? [mb / 1024, 'GB'] : [mb, 'MB'];
    return `${value.toLocaleString('es', { maximumFractionDigits: unit === 'GB' ? 2 : 0 })} ${unit}`;
  }

  // El peso de un vídeo por fragmentos es un cálculo hasta que termina de bajar
  const isEstimated = (task) => task.bytes > 0 && ['hls', 'dash'].includes(task.protocol);

  function taskSizeText(task, state) {
    const text = sizeText(task.bytes);
    return text && state !== 'done' && isEstimated(task) ? `unos ${text}` : text;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'an-ic');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#ic-${name}`);
    svg.append(use);
    return svg;
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function coverUrl(state) {
    const match = String(state.bg || '').match(/^url\(["']?(https:\/\/[^"')]+)["']?\)$/i);
    return match ? match[1] : '';
  }

  /** Estado real de la serie, con los datos de muestra del recorrido por encima si está activo. */
  function snapshot() {
    const state = window.modeStates.anime;
    const title = state.title && state.title !== NO_TITLE ? state.title : '';
    return {
      title,
      cover: coverUrl(state),
      tags: state.tags || '',
      dir: state.dir || '',
      season: state.season || 1,
      single: !!state.singleSeason,
      saveCover: state.saveCover !== false,
      openFolder: state.openFolder !== false,
      fmt: state.fmt, simul: String(state.simul), threads: String(state.threads),
      queue: state.queue || []
    };
  }

  function queueSummary(queue) {
    const pending = queue.filter(t => t.status !== 'Completado');
    const running = queue.some(t => batch.has(t.id) && !FINISHED.has(t.status));
    const done = queue.length - pending.length;
    const failed = queue.filter(t => FAILED.has(t.status)).length;
    const bytes = pending.reduce((sum, t) => sum + (t.bytes > 0 ? t.bytes : 0), 0);
    const estimated = pending.some(t => isEstimated(t) || !t.bytes);
    const progress = queue.length
      ? queue.reduce((sum, t) => sum + (t.status === 'Completado' ? 100 : Math.max(0, Math.min(100, Number(t.progress) || 0))), 0) / queue.length
      : 0;
    const speed = queue.reduce((sum, t) => {
      if (FINISHED.has(t.status)) return sum;
      const match = String(t.speed || '').match(/([\d.,]+)\s*([KMG])i?B\/s/i);
      if (!match) return sum;
      const factor = { K: 1 / 1024, M: 1, G: 1024 }[match[2].toUpperCase()];
      return sum + parseFloat(match[1].replace(',', '.')) * factor;
    }, 0);
    return { total: queue.length, pending: pending.length, running, done, failed, bytes, estimated, progress, speed };
  }

  // ---------------------------------------------------------------- pintado
  function notify(part, detail) {
    if (part === 'disk') disk = detail;
    if (part === 'ready') { isReady = true; part = 'all'; loadLibrary(); }
    else if (part === 'all' && isReady) scheduleLibrary();
    if (part === 'library') { loadLibrary(); return; }
    if (part === 'progress' && detail) {
      const task = window.modeStates.anime.queue.find(t => t.id === detail);
      if (task?.status === 'Completado') scheduleLibrary();
    }
    dirty.add(part);
    if (!frame && isBound) frame = requestAnimationFrame(flush);
  }

  function flush() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!isBound || !isActive()) return; // lo pendiente se pinta al volver a la sección
    const has = (...parts) => dirty.has('all') || parts.some(p => dirty.has(p));
    const data = snapshot();
    const summary = queueSummary(data.queue);

    if (has('series', 'config')) renderSeries(data);
    if (has('queue', 'progress', 'series')) renderQueue(data, summary);
    if (has('config') && isReady && (window.modeStates.anime.dir || '') !== library.dir) scheduleLibrary();
    if (has('config', 'series', 'queue', 'progress', 'disk', 'shelf')) renderSetup(data, summary);
    if (has('queue', 'progress', 'series', 'config', 'notice')) renderObi(data, summary);
    if (has('shelf', 'series') || (has('config') && activeSeriesKey(data) !== shownKey)) renderShelf(data);
    dirty.clear();
    el.stage.dataset.ready = isReady ? 'true' : 'false';
  }

  function renderSeries(data) {
    const key = `${data.title}|${data.cover}`;
    if (key === shownSeries) return;
    const isFirst = shownSeries === null;
    shownSeries = key;
    closePop();
    closeTome({ isInstant: true });

    const empty = !data.title;
    el.stage.classList.toggle('is-empty', empty);
    el.setup.hidden = empty;
    el.foot.hidden = empty;
    el.lead.hidden = !empty;

    if (empty) {
      setText(el.title, 'Empieza por una serie');
      setText(el.lead, 'Búscala por su nombre. Después abre sus episodios en tu sitio habitual y la extensión los traerá a la cola.');
    } else {
      setText(el.title, data.title);
    }
    const length = (empty ? el.title.textContent : data.title).length;
    el.title.dataset.size = length <= 10 ? 'xxl' : length <= 14 ? 'xl' : length <= 30 ? 'l' : length <= 56 ? 'm' : 's';
    el.title.title = data.title;
    el.spineTitle.dataset.size = el.title.dataset.size;

    el.art.hidden = !data.cover;
    setText(el.blank, data.title);
    el.blank.hidden = !!data.cover;
    if (data.cover) {
      if (el.art.src !== data.cover) el.art.src = data.cover;
      el.art.alt = `Portada de ${data.title}`;
      Library.remember(data.title, { title: data.title, image: data.cover, meta: data.tags });
    } else {
      el.art.removeAttribute('src');
    }

    setText(el.spineTitle, data.title);
    showActiveArt(data);
    el.cue.hidden = el.sceneHit.hidden = empty;
    el.sceneHit.setAttribute('aria-label', `Abrir el tomo de ${data.title}: sitios donde verla`);
    el.tileImg.hidden = !data.cover;
    if (data.cover) el.tileImg.src = Library.thumbUrl(data.cover);
    if (!empty) checkSites();
    if (isReady || isFirst) {
      Motion.enterSeries({
        scene: el.scene, box: el.box, title: el.title, setup: empty ? el.lead : el.setup, obi: el.obi, foot: el.foot,
        fromRect: flight?.rect, src: flight?.src, isInstant: flight?.isInstant
      });
    }
    flight = null;
    Music.load({ title: data.title, cover: data.cover, scene: el.scene, isChosen: chosenTitle === data.title && !empty });
    chosenTitle = '';
  }

  // ---------------------------------------------------------------- ilustraciones
  const artUrl = entry => Library.artOf(entry)?.url || '';

  /** Tiñe papel y botones con los colores de la portada; sin portada, con el de la sección. */
  async function paintCover(image) {
    if (image === paintedCover) return;
    paintedCover = image;
    const palette = image ? await Library.paletteFor(image) : null;
    if (image !== paintedCover) return; // otra serie elegida durante la espera
    ['light', 'dark'].forEach(name => {
      if (palette) document.body.style.setProperty(`--an-cover-${name}`, palette[name]);
      else document.body.style.removeProperty(`--an-cover-${name}`);
    });
  }

  /** Fondo y páginas del tomo de la serie activa; sin serie, la última que hay en la estantería. */
  function showActiveArt({ title, cover } = snapshot()) {
    const known = Library.coverFor(title || groups?.[0]?.title);
    activeArt = artUrl({ banner: known?.banner, image: cover || known?.image });
    paintCover(cover || known?.image || '');
    el.spread.style.setProperty('--art', activeArt ? `url("${activeArt}")` : 'none');
    el.spread.classList.toggle('is-cover-art', activeArt !== known?.banner);
    // Sin arte propio, el fondo usa el de la última serie guardada para no quedarse liso
    activeArt ||= artUrl(Library.coverFor(groups?.[0]?.title));
    if (!isSearching()) Scenery.show(activeArt);
    if (!title || typeof known?.banner === 'string') return;
    Library.detailsFor(title).then(details => {
      if (artUrl(details) && snapshot().title === title) showActiveArt();
    });
  }

  function renderSetup(data, summary) {
    setText(el.seasonVal, String(data.season));
    setText(el.vol, data.title && !data.single ? String(data.season) : '');
    el.seasonDec.disabled = summary.running || data.season <= 1;
    el.seasonInc.disabled = summary.running || data.season >= 99;
    el.single.checked = data.single;
    el.single.disabled = summary.running || data.season > 1;
    el.singleWrap.title = data.season > 1 ? 'Solo se puede marcar en la temporada 1' : '';
    el.season.classList.toggle('is-single', data.single);

    if (document.activeElement !== el.dir) el.dir.value = data.dir;
    el.dir.title = data.dir;
    el.dir.disabled = summary.running;
    el.browse.disabled = summary.running;
    setText(el.browse.lastElementChild, data.dir ? 'Cambiar' : 'Elegir');

    el.cover.checked = data.saveCover;
    el.open.checked = data.openFolder;
    el.cover.disabled = el.open.disabled = summary.running;
    el.stage.querySelectorAll('[data-an-cfg]').forEach(seg => {
      markSegment(seg, data[seg.dataset.anCfg], summary.running);
    });
    Options.render(data, { running: summary.running, disk, averageBytes: averageSize() });
    setText(el.summary, `${String(data.fmt).toUpperCase()}, ${data.simul === '1' ? 'de uno en uno' : `${data.simul} a la vez`}`
      + (disk && data.dir ? `. Quedan ${disk.free_gb.toLocaleString('es')} GB en ${disk.drive}` : ''));

    if (disk && data.dir) {
      setText(el.diskText, `${disk.free_gb.toLocaleString('es')} GB libres de ${disk.total_gb.toLocaleString('es')} GB en ${disk.drive}`);
      el.diskFill.style.transform = `scaleX(${Math.min(100, disk.percent_used) / 100})`;
    }
  }

  /** Tamaño medio real de los episodios guardados; 0 si aún no hay ninguno. */
  function averageSize() {
    const sizes = (groups || []).flatMap(g => g.episodes).filter(ep => ep.bytes > 0).map(ep => ep.bytes);
    return sizes.length ? sizes.reduce((sum, n) => sum + n, 0) / sizes.length : 0;
  }

  function describeTask(task) {
    const status = String(task.status || '');
    if (status === 'Completado') return { state: 'done', text: 'Guardado', pct: '' };
    if (FAILED.has(status)) return { state: 'error', text: status === 'Stream inválido' ? 'El enlace ya no funciona' : 'La descarga ha fallado', pct: '' };
    if (status === 'Cancelado') return { state: 'idle', text: 'Cancelado', pct: '' };
    if (status === 'En cola') return { state: 'idle', text: batch.has(task.id) ? 'Esperando turno' : 'En cola', pct: '' };
    const pct = Math.round(Number(task.progress) || 0);
    const label = /^Descargando(\s*\(|\.\.\.|$)/.test(status) ? 'Descargando' : status.replace(/\s*\([\d.]+%\)|\.{3}$/g, '');
    const speed = /\d.*B\/s/i.test(task.speed || '') && !/^0 /.test(task.speed) ? task.speed.replace('.', ',') : '';
    return { state: 'active', text: speed ? `${label}, ${speed}` : label, pct: `${pct} %` };
  }

  function buildRow(task) {
    const node = make('li', 'an-task');
    const { episode } = Library.parseTaskTitle(task.title);
    const number = make('span', 'an-task-n', episode === null ? '' : String(episode));
    const body = make('div', 'an-task-body');
    const name = make('span', episode === null ? 'an-task-name' : 'an-sr', episode === null ? task.title : `Episodio ${episode}`);
    const text = make('span', 'an-task-text');
    const meta = make('span', 'an-task-meta');
    body.append(name, text, meta);
    const pct = make('span', 'an-task-pct');
    const retry = make('button', 'an-iconbtn');
    retry.append(icon('retry'));
    retry.setAttribute('aria-label', `Reintentar ${task.title}`);
    retry.title = 'Reintentar';
    const remove = make('button', 'an-iconbtn');
    remove.append(icon('close'));
    remove.setAttribute('aria-label', `Quitar ${task.title} de la cola`);
    remove.title = 'Quitar de la cola';
    const track = make('span', 'an-task-track');
    const bar = make('span', 'an-task-bar');
    track.append(bar);
    node.append(number, body, pct, retry, remove, track);

    // La tarjeta original de la cola conserva la lógica de reintento y borrado
    retry.addEventListener('click', () => {
      batch.add(task.id);
      click($(task.id)?.querySelector('.pipeline-card-btn-retry'));
      notify('queue');
    });
    remove.addEventListener('click', () => {
      batch.delete(task.id);
      click($(task.id)?.querySelector('.pipeline-card-btn-del'));
    });
    return { node, text, meta, pct, retry, remove, bar };
  }

  function renderQueue(data, summary) {
    const ids = new Set(data.queue.map(t => t.id));
    const added = [];
    const empty = data.queue.length === 0;
    el.queue.hidden = empty;
    el.stage.classList.toggle('has-queue', !empty);

    const isGone = [...rows.keys()].some(id => !ids.has(id));
    const sync = () => {
      rows.forEach((row, id) => { if (!ids.has(id)) { row.node.remove(); rows.delete(id); } });
      data.queue.forEach(task => {
        if (rows.has(task.id)) return;
        const row = buildRow(task);
        rows.set(task.id, row);
        el.tasks.append(row.node);
        added.push(row.node);
      });
    };
    if (isGone) Motion.reflow(el.tasks, sync); else sync();
    if (added.length) {
      notice = null;
      Motion.addRows(added);
      el.tasks.scrollTop = el.tasks.scrollHeight;
      // Los episodios solo llegan por la extensión: si hay uno, está instalada
      localStorage.setItem('aurion_extension_configured', 'true');
      closeTome();
      setText(el.live, `${plural(added.length, 'episodio añadido', 'episodios añadidos')} a la cola`);
    }

    data.queue.forEach(task => {
      const row = rows.get(task.id);
      const info = describeTask(task);
      if (row.node.dataset.state !== info.state) row.node.dataset.state = info.state;
      setText(row.text, info.text);
      setText(row.pct, info.pct);
      const resolution = task.resolution && !['N/D', 'Auto'].includes(task.resolution) ? task.resolution : '';
      setText(row.meta, [resolution, taskSizeText(task, info.state)].filter(Boolean).join(', '));
      row.retry.hidden = info.state !== 'error';
      const progress = info.state === 'done' ? 1 : info.state === 'active' ? Math.min(100, Number(task.progress) || 0) / 100 : 0;
      row.bar.style.transform = `scaleX(${progress})`;
    });

    el.clear.hidden = empty || summary.running;
    el.watch.hidden = empty; // con la cola vacía, el obi ya ofrece abrir el tomo
    el.seasons.hidden = !data.title;
    setText(el.queueCount, empty ? '' : plural(summary.total, 'episodio', 'episodios'));
  }

  function renderObi(data, summary) {
    const { airing, score } = Library.parseMeta(data.tags);
    setText(el.score, data.title && score ? score.toLocaleString('es', { minimumFractionDigits: 1 }) : '');
    setText(el.airing, data.title ? airing : '');
    el.score.title = score ? 'Nota media en AniList' : '';

    let view;
    if (!data.title) {
      view = { state: 'empty', main: 'Sin serie elegida', sub: 'La búsqueda usa el catálogo de AniList', go: ['Buscar', 'search'], alt: ['Enséñame', 'guide'] };
    } else if (summary.running) {
      view = {
        state: 'running', main: `${Math.round(summary.progress)} %`,
        sub: `${summary.done} de ${plural(summary.total, 'episodio', 'episodios')}`
          + (summary.speed > 0 ? `, ${summary.speed.toLocaleString('es', { maximumFractionDigits: 1 })} MB/s` : ''),
        go: ['Cancelar', 'cancel']
      };
    } else if (!summary.total) {
      view = { state: 'idle', main: 'Cola vacía', sub: 'Abre el tomo y elige un sitio para añadir episodios', go: ['Abrir el tomo', 'tome'] };
    } else if (!summary.pending) {
      view = { state: 'done', main: summary.total === 1 ? 'Episodio guardado' : `${summary.total} episodios guardados`, sub: 'Ya están en tu estantería', go: ['Vaciar cola', 'clear'], alt: latestEpisode() ? ['Ver carpeta', 'reveal'] : null };
    } else if (summary.failed) {
      view = { state: 'error', main: summary.failed === 1 ? '1 episodio ha fallado' : `${summary.failed} episodios han fallado`, sub: 'Puedes volver a intentarlo', go: [`Reintentar ${summary.pending}`, 'start'] };
    } else {
      view = { state: 'ready', main: plural(summary.pending, 'episodio listo', 'episodios listos'), sub: sizeText(summary.bytes) ? `${summary.estimated ? 'unos ' : ''}${sizeText(summary.bytes)}` : 'Tamaño por confirmar', go: ['Descargar', 'start', 'Espacio'] };
    }
    if (notice) { view.main = notice.main; view.sub = notice.sub; }

    if (el.obi.dataset.state !== view.state) el.obi.dataset.state = view.state;
    setText(el.obiMain, view.main);
    setText(el.obiSub, view.sub);
    setButton(el.go, view.go);
    setButton(el.goAlt, view.alt);
    el.go.setAttribute('aria-disabled', view.off ? 'true' : 'false');
    const fill = view.state === 'running' ? summary.progress / 100 : view.state === 'done' ? 1 : 0;
    el.obiFill.style.transform = `scaleX(${fill})`;
  }

  function setButton(button, config) {
    button.hidden = !config;
    if (!config) return;
    setText(button, config[0]);
    button.dataset.action = config[1];
    if (config[2]) button.dataset.key = config[2]; else delete button.dataset.key;
  }

  function showNotice(main, sub, target) {
    clearTimeout(noticeTimer);
    notice = { main, sub };
    Motion.nudge(target);
    notify('notice');
    noticeTimer = setTimeout(() => { notice = null; notify('notice'); }, 2600);
  }

  // ---------------------------------------------------------------- segmentos
  function fillSegment(container, choices, value, onPick) {
    container.replaceChildren(...choices.map(([key, label]) => {
      const button = make('button', 'an-seg-btn', label);
      button.dataset.value = key;
      button.addEventListener('click', () => onPick(key));
      return button;
    }));
    markSegment(container, value, false);
  }

  function markSegment(container, value, disabled) {
    [...container.children].forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.value === String(value)));
      button.disabled = !!disabled;
    });
  }

  // ---------------------------------------------------------------- estantería
  function scheduleLibrary() {
    clearTimeout(libraryTimer);
    libraryTimer = setTimeout(loadLibrary, 700);
  }

  /** Mira qué hay ahora en la carpeta elegida; solo repinta si ha cambiado algo. */
  async function loadLibrary() {
    clearTimeout(libraryTimer);
    const request = ++library.request;
    const dir = window.modeStates.anime.dir || '';
    library.dir = dir;
    let data = null;
    try {
      data = await window.pyCall('get_anime_library', dir);
    } catch (error) {
      console.warn('[Anime] No se pudo leer la carpeta de anime:', error);
    }
    if (!data || request !== library.request) return;
    const signature = JSON.stringify(data);
    if (signature === library.signature) return;
    library = { ...library, signature, folder: data.folder, available: data.available || data.untouched, complete: data.complete };
    groups = Library.groupFiles(data.items);
    notify('shelf');
    const titles = JSON.stringify(ownedTitles());
    if (titles === knownTitles) return;
    knownTitles = titles; // otro anime en la carpeta: cambia lo que se propone y lo que es tuyo
    Discover.forget();
    Calendar.forget();
    setTimeout(Discover.preload, 3500); // sin estorbar al arranque
  }

  /** Títulos de la carpeta, primero lo último que se ha descargado. */
  let knownTitles = '';
  function ownedTitles() {
    const latest = group => Math.max(...group.episodes.map(episode => episode.modified || 0));
    const sorted = [...(groups || [])].sort((a, b) => latest(b) - latest(a));
    return [...new Map(sorted.map(group => [Library.normalizeTitle(group.title), group.title])).values()];
  }

  /** Archivos movidos, borrados o añadidos desde el Explorador mientras Aurion no estaba delante. */
  function refreshLibrary() {
    if (isReady && isActive() && !document.hidden) scheduleLibrary();
  }

  async function openEpisode(episode, reveal) {
    if (!reveal) Music.pause(700);
    closePop();
    if (await window.pyCall('open_history_file', episode.path, reveal) === false) {
      showNotice('Ese archivo ya no está', 'He actualizado la estantería');
      loadLibrary();
    }
  }

  const activeSeriesKey = data => (data.title ? Library.seriesKey(data.title, data.season) : '');

  function latestEpisode() {
    const group = groups?.find(g => g.key === activeSeriesKey(snapshot()));
    return group ? [...group.episodes].sort((a, b) => b.modified - a.modified)[0] : null;
  }

  function renderShelf(data) {
    if (!groups) return;
    const activeKey = shownKey = activeSeriesKey(data);
    const total = groups.reduce((sum, g) => sum + g.episodes.length, 0);

    // Sin libros no hay estantería: su sitio lo aprovecha la serie
    el.shelf.hidden = total === 0 && library.available;
    const bytes = groups.reduce((sum, g) => sum + g.bytes, 0);
    setText(el.shelfCount, total
      ? [`${plural(total, 'episodio', 'episodios')} en disco`, sizeText(bytes)].filter(Boolean).join(', ')
        + (library.complete ? '' : ' (hay más: la carpeta es muy grande)')
      : '');

    el.shelfTools.hidden = groups.length < 2;
    markSegment(el.shelfSort, shelfSort);

    const known = new Set([...el.board.querySelectorAll('.an-spine')].map(node => node.dataset.id));
    const isFirst = !el.board.dataset.filled;
    const list = Library.arrangeShelf(groups, { sort: shelfSort, activeKey });
    const fragment = document.createDocumentFragment();
    const fresh = [];

    list.forEach(group => {
      const cover = Library.coverFor(group.title);
      const set = make('div', 'an-set');
      set.setAttribute('role', 'group');
      set.setAttribute('aria-label', group.label);
      const tone = cover?.color || (group.key === activeKey ? 'var(--color-accent-1)' : 'var(--an-line-strong)');
      set.style.setProperty('--tone', tone);
      const art = Library.artOf(cover);
      if (art) {
        set.style.setProperty('--art', `url("${art.url}")`);
        set.style.setProperty('--ratio', art.ratio);
        set.style.setProperty('--count', group.episodes.length);
        set.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') Scenery.show(art.url, 160); });
      }

      const row = make('div', 'an-set-row');
      const front = make('button', 'an-front');
      const isCurrent = group.key === activeKey;
      front.setAttribute('aria-label', isCurrent ? `${group.label}, serie actual` : `Seguir con ${group.label}`);
      front.title = isCurrent ? 'Serie actual' : 'Seguir con esta serie';
      front.setAttribute('aria-disabled', String(isCurrent));
      if (cover) {
        const image = make('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.src = Library.thumbUrl(cover.image);
        image.addEventListener('error', () => { if (image.src !== cover.image) image.src = cover.image; }, { once: true });
        front.append(image);
      } else {
        front.append(make('span', 'an-front-name', group.label));
      }
      Library.requestCover(group.title, () => notify('shelf'));
      front.addEventListener('click', () => { if (!isCurrent) resumeSeries(group, front); });
      row.append(front);

      group.episodes.forEach((episode, index) => {
        const spine = make('button', 'an-spine');
        spine.style.setProperty('--i', index);
        spine.dataset.id = `${group.key}/${episode.key}`;
        spine.append(make('span', '', episode.number === null ? '?' : episodeNumber(episode)));
        spine.setAttribute('aria-label', episode.title);
        spine.setAttribute('aria-haspopup', 'dialog');
        spine.title = episode.number === null ? episode.title : `Episodio ${episodeNumber(episode)}`;
        spine.addEventListener('click', event => togglePop(episode, spine, event.detail === 0));
        row.append(spine);
        if (!isFirst && !known.has(spine.dataset.id)) fresh.push(spine);
      });

      const caption = make('p', 'an-set-name', group.label);
      caption.title = group.label;
      set.append(row, caption);
      fragment.append(set);
    });

    if (!list.length) {
      fragment.append(make('p', 'an-board-empty', library.available
        ? 'Aquí se colocará cada episodio que descargues, listo para reproducir.'
        : `No encuentro la carpeta ${library.folder}. Si está en un disco externo, conéctalo.`));
    }

    if (!data.title) showActiveArt(data);
    closePop();
    const scroll = el.board.scrollLeft;
    el.board.replaceChildren(fragment);
    el.board.scrollLeft = scroll;
    if (dirty.has('shelf') && !dirty.has('refilter')) Motion.shelve(fresh);
    el.board.dataset.filled = 'true';
    fitShelf();
  }

  /** Junta los lomos lo justo para que quepan todos; si ni así, la balda se desplaza. */
  function fitShelf() {
    const sets = [...el.board.querySelectorAll('.an-set')];
    if (!sets.length) return;
    const style = getComputedStyle(el.board);
    const room = el.board.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const spines = el.board.querySelectorAll('.an-spine').length;
    const cover = parseFloat(getComputedStyle(el.shelf).getPropertyValue('--spine')) * 0.707 + 5;
    // Primero se junta todo; si no basta, los lomos se afinan y el número sale al señalarlos
    const widthWith = (front, gap, seam) => (room - sets.length * front - (sets.length - 1) * gap) / Math.max(1, spines) - seam;
    let gap = 30;
    let seam = 2;
    let width = widthWith(cover, gap, seam);
    if (width < 33) { gap = 14; width = widthWith(cover, gap, seam); }
    const isPacked = width < 15;
    if (isPacked) { gap = 10; seam = 1; width = widthWith(cover * 0.7, gap, seam); }
    const spine = Math.max(7, Math.min(33, Math.floor(width * 10) / 10));
    el.board.style.setProperty('--sw', `${spine}px`);
    el.board.style.setProperty('--seam', `${seam}px`);
    el.board.style.setProperty('--set-gap', `${gap}px`);
    el.board.classList.toggle('is-tight', !isPacked && spine < 25);
    el.board.classList.toggle('is-packed', isPacked);
  }

  function resumeSeries(group, front) {
    const cover = Library.coverFor(group.title);
    const item = { title: group.title, image: cover?.image || '', meta: cover?.meta || '', color: cover?.color || '' };
    const pending = window.modeStates.anime.queue.filter(t => t.status !== 'Completado').length;
    const isSameTitle = window.modeStates.anime.title === item.title; // otra temporada con el mismo nombre
    const pick = rect => {
      applySeries(item, rect);
      window.setStepperValue('cfg-season', group.season, 0); // lo siguiente se guarda junto a lo que ya hay
      window.saveCurrentState();
    };
    if (pending) {
      openPop(front, pop => {
        pop.append(make('strong', '', 'Cambiar de serie vacía la cola'),
          make('p', '', `Se quitarán ${plural(pending, 'episodio pendiente', 'episodios pendientes')}.`));
        const actions = make('div', 'an-pop-actions');
        const confirm = make('button', 'an-btn an-btn-solid', 'Cambiar de serie');
        confirm.addEventListener('click', () => { const rect = coverRect(front); closePop(); if (isSameTitle) click('btn-clear'); pick(rect); });
        const cancel = make('button', 'an-btn', 'Seguir aquí');
        cancel.addEventListener('click', () => closePop(true));
        actions.append(confirm, cancel);
        pop.append(actions);
      }, true);
      return;
    }
    pick(coverRect(front));
  }

  const coverRect = node => node.querySelector('img')?.getBoundingClientRect() || null;

  /** Con teclado (`isInstant`) el cambio es inmediato; con ratón, la portada viaja a la caja. */
  function applySeries(item, rect, isInstant) {
    if (item.image) Library.remember(item.title, item);
    flight = isInstant ? { isInstant } : rect && item.image ? { rect, src: item.image } : null;
    chosenTitle = item.title;
    batch = new Set();
    window.AnimeModule.selectMedia(item);
    flush();
    // La serie que ya estaba puesta no se vuelve a pintar, pero elegirla también la hace sonar
    if (chosenTitle) Music.load({ title: item.title, cover: item.image, scene: el.scene, isChosen: true });
    chosenTitle = '';
  }

  // ---------------------------------------------------------------- ficha del episodio
  function openPop(anchor, build, focusFirst, label = 'Episodio') {
    el.pop.replaceChildren();
    el.pop.className = 'an-pop';
    el.pop.setAttribute('aria-label', label);
    build(el.pop);
    el.pop.hidden = false;
    popAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    const stage = el.stage.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const width = el.pop.offsetWidth;
    const center = box.left + box.width / 2 - stage.left;
    const left = Math.max(12, Math.min(center - width / 2, stage.width - width - 12));
    el.pop.style.left = `${left}px`;
    // Encima del botón; si no cabe, baja lo justo para no salirse de la ventana
    const above = stage.bottom - box.top + 16;
    const bottom = Math.max(12, Math.min(above, stage.height - el.pop.offsetHeight - 12));
    el.pop.style.bottom = `${bottom - el.stage.scrollTop}px`;
    el.pop.style.setProperty('--origin', `${center - left}px`);
    if (focusFirst) el.pop.querySelector('button')?.focus();
  }

  function closePop(restoreFocus) {
    if (el.pop.hidden) return;
    el.pop.hidden = true;
    popAnchor?.removeAttribute('aria-expanded');
    if (restoreFocus) popAnchor?.focus();
    popEpisode = popAnchor = null;
  }

  // ---------------------------------------------------------------- ver episodios en un sitio
  /** Pinta sobre las páginas del tomo los sitios que buscan `title`. */
  function fillSites(host, title) {
    const info = make('p', 'an-sites-info');
    const where = make('b');
    const what = make('span');
    info.append(where, what);
    const names = make('div', 'an-seg an-seg-small');
    names.setAttribute('role', 'group');
    names.setAttribute('aria-label', 'Título con el que buscar');
    const list = make('ul', 'an-portals');
    let name = watchNames.get(title) || title;

    const pick = value => {
      name = value;
      watchNames.set(title, value);
      markSegment(names, value, false);
      describe(null);
    };
    const describe = portal => {
      const isDown = portal && siteStatus[portal.url] === false;
      setText(where, portal ? (isDown ? `${hostOf(portal)} está caído` : `Ir a ${hostOf(portal)}`) : 'Elige una burbuja');
      setText(what, portal ? (isDown ? 'No responde, prueba con otro sitio' : portal.about) : `Buscará «${name}» en tu navegador`);
      what.title = name;
      info.classList.toggle('is-target', !!portal);
    };
    const showNames = alt => {
      const options = Library.searchNames(title, alt);
      names.hidden = options.length < 2;
      fillSegment(names, options.map(option => [option.name, option.label]), name, pick);
      [...names.children].forEach(button => { button.title = button.dataset.value; });
    };

    list.append(...portalData.anime.map(portal => {
      const item = portalItem(portal, () => visit(portal, name));
      const button = item.firstElementChild;
      ['pointerenter', 'focus'].forEach(type => button.addEventListener(type, () => describe(portal)));
      ['pointerleave', 'blur'].forEach(type => button.addEventListener(type, () => {
        // Aurion quita el foco tras cada clic: el destino sigue a la vista mientras se señale
        if (!button.matches(':hover, :focus-visible')) describe(null);
      }));
      return item;
    }));
    showNames(Library.coverFor(title)?.alt);
    pick(name);
    const note = make('div', 'an-tome-note');
    note.append(info, names);
    host.replaceChildren(list, note);
    markSites();
    checkSites();

    // El título inglés puede llegar después: se añade sin mover el foco ni la elección
    Library.detailsFor(title).then(({ alt }) => {
      if (names.isConnected && !names.contains(document.activeElement)
        && Library.searchNames(title, alt).length !== names.childElementCount) showNames(alt);
    });
  }

  /** Pregunta qué sitios contestan, como mucho cada cinco minutos (antes si hay alguno caído). */
  async function checkSites() {
    const wait = Object.values(siteStatus).includes(false) ? 45000 : 300000;
    if (Date.now() - sitesCheckedAt < wait) return;
    sitesCheckedAt = Date.now();
    try {
      siteStatus = await window.pyCall('check_sites', portalData.anime.map(portal => portal.url)) || {};
    } catch (_) {
      siteStatus = {};
    }
    markSites();
  }

  function markSites() {
    el.stage.querySelectorAll('.an-portal').forEach(button => {
      const portal = portalData.anime.find(item => item.id === button.dataset.site);
      const isDown = siteStatus[portal.url] === false;
      button.classList.toggle('is-down', isDown);
      button.setAttribute('aria-disabled', String(isDown)); // sigue recibiendo el foco para poder explicarse
      setText(button.querySelector('small'), isDown ? 'No responde' : portal.note);
    });
  }

  // ---------------------------------------------------------------- tomo a doble página
  function openTome(opener, viaKeyboard) {
    const { title } = snapshot();
    if (tomeOpener || !title) return;
    closePop();
    Saga.close();
    tomeOpener = opener;
    isTomeKeyed = !!viaKeyboard;
    setText(el.spreadTitle, `Sitios donde ver ${title}`);
    fillSites(el.sites, title);
    // La cubierta es una copia de la que se ve en el tomo cerrado
    const cover = el.box.querySelector('.an-box-front').cloneNode(true);
    cover.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    el.tomeFront.replaceChildren(cover);
    el.spread.hidden = false;
    setBehindTome(true);
    Motion.openTome({ ...tomeParts(), isInstant: viaKeyboard });
    if (viaKeyboard) (el.sites.querySelector('.an-portal:not(.is-down)') || el.tomeClose).focus({ preventScroll: true });
    else el.spread.focus({ preventScroll: true });
    showTip('¿No encuentras tu anime?', `Esa web puede no tenerlo. Vuelve aquí y prueba ${otherWays()}.`);
  }

  // ---------------------------------------------------------------- aviso de paso sobre el tomo
  const TIP_MS = 10000;
  let tipTimer = 0;

  const otherWays = () => (el.sites.querySelector('.an-tome-note .an-seg:not([hidden])') ? 'otra burbuja o el otro título' : 'con otra burbuja');

  /** Se va solo al rato o al cerrar el tomo, pero no mientras se lee ni con Aurion detrás del navegador. */
  function showTip(title, text) {
    if (window.AnimeGuide.isOn()) return; // el tutorial ya lo cuenta en su tarjeta
    const copy = make('p');
    copy.append(make('b', '', title), make('span', '', text));
    const shut = make('button');
    shut.type = 'button';
    shut.setAttribute('aria-label', 'Quitar el aviso');
    shut.innerHTML = '<svg class="an-ic" aria-hidden="true"><use href="#ic-close"/></svg>';
    shut.addEventListener('click', hideTip);
    const card = make('div', 'an-tip-card');
    card.append(copy, shut);
    el.tip.replaceChildren(card);
    armTip();
  }

  function armTip() {
    clearTimeout(tipTimer);
    if (!el.tip.firstElementChild) return;
    tipTimer = setTimeout(() => {
      if (el.tip.matches(':hover, :focus-within') || !document.hasFocus()) armTip(); else hideTip();
    }, TIP_MS);
  }

  function hideTip() {
    clearTimeout(tipTimer);
    const card = el.tip.firstElementChild;
    if (!card) return;
    card.classList.add('is-leaving');
    setTimeout(() => card.remove(), 260);
  }

  // ---------------------------------------------------------------- páginas completas: Descubrir y Estrenos
  function closePages(options) {
    Discover.close(options);
    Calendar.close(options);
  }

  /** Lo que queda debajo de una página no recibe foco ni clics y deja de pintarse. */
  function setPage(isOn) {
    [el.head, el.hero, el.queue, el.shelf, el.optionsToggle].forEach(node => { node.inert = isOn; });
    el.stage.classList.toggle('has-page', isOn);
  }

  /** Pone el anime como serie activa y abre su tomo, para elegir dónde verlo. */
  function chooseFromPage(item, rect, viaKeyboard) {
    const isSame = snapshot().title === item.title;
    if (!isSame) applySeries(item, rect, viaKeyboard);
    setTimeout(() => {
      if (snapshot().title === item.title && !el.stage.classList.contains('has-page')) openTome(el.sceneHit, viaKeyboard);
    }, isSame || viaKeyboard || Motion.isReduced() ? 0 : 900); // cuando la portada ya ha llegado a la caja
  }

  /** Tres portadas de lo recomendado asoman en el botón de Descubrir. */
  function dressDoor() {
    const art = Discover.sample();
    [...$('an-door-strip').children].forEach((slot, index) => {
      slot.style.backgroundImage = art[index] ? `url("${Library.thumbUrl(art[index].image)}")` : '';
    });
  }

  function closeTome({ isInstant = false, restoreFocus = false } = {}) {
    if (!tomeOpener) return;
    const opener = tomeOpener;
    const returnsFocus = restoreFocus && isTomeKeyed;
    tomeOpener = null;
    hideTip();
    closeAsk();
    setBehindTome(false);
    Motion.closeTome({ ...tomeParts(), isInstant: isInstant || returnsFocus, onDone: () => {
      if (tomeOpener) return; // se ha vuelto a abrir durante el cierre
      el.spread.hidden = true;
      el.sites.replaceChildren();
      el.tomeFront.replaceChildren();
    } });
    if (returnsFocus) opener.focus();
  }

  /** Pantallas que pide el tutorial: el tomo abierto, o la principal sin nada encima. */
  function showTome() {
    hideTip();
    closePages({ isInstant: true });
    closeResults();
    toggleOptions(false);
    openTome(el.sceneHit, false);
  }

  function showHome({ keepResults = false } = {}) {
    closePop();
    closePages({ isInstant: true });
    Saga.close();
    closeTome();
    toggleOptions(false);
    if (!keepResults && isSearching()) closeResults();
  }

  const tomeParts = () => ({
    scene: el.scene, tome: el.tome, cover: el.tomeCover, front: el.tomeFront.firstElementChild, back: el.spreadBack,
    extras: [el.tomeClose, el.sites.querySelector('.an-tome-note')], bubbles: [...el.sites.querySelectorAll('li')]
  });

  /** Con el tomo abierto, lo que queda detrás no recibe foco ni clics. */
  function setBehindTome(isBehind) {
    [el.head, el.hero, el.queue, el.shelf].forEach(node => { node.inert = isBehind; });
    el.stage.classList.toggle('has-tome', isBehind);
  }

  function goTo(portal, name) {
    Music.pause(700); // el episodio se ve en el navegador
    window.AnimeGuide.onVisit();
    openPortalUrl(Library.portalSearchUrl(portal, name));
    if (tomeOpener) showTip(`¿No salía en ${hostOf(portal)}?`, `Puede que esa web no lo tenga. Prueba ${otherWays()}.`);
  }

  function visit(portal, name) {
    const isReady = skipExtension || localStorage.getItem('aurion_extension_configured') === 'true';
    if (isReady) { goTo(portal, name); return; }
    askedPortal = { portal, name };
    const host = hostOf(portal);
    setText(el.askText, `Puedes entrar en ${host}, pero sin ella los episodios que abras no llegarán a Aurion.`);
    setText(el.askSkip, `Ir a ${host} sin ella`);
    el.ask.hidden = false;
    el.tome.inert = true;
    el.askSetup.focus({ preventScroll: true });
  }

  function closeAsk(answer) {
    if (el.ask.hidden) return;
    const { portal, name } = askedPortal;
    askedPortal = null;
    el.ask.hidden = true;
    el.tome.inert = false;
    if (answer === 'have') localStorage.setItem('aurion_extension_configured', 'true');
    if (answer === 'skip') skipExtension = true;
    if (answer === 'have' || answer === 'skip') goTo(portal, name);
    if (answer === 'setup') window.openExtensionModal();
    else if (answer) el.sites.querySelector(`[data-site="${portal.id}"]`)?.focus({ preventScroll: true });
    notify('config');
  }

  const episodeNumber = episode => episode.number.toLocaleString('es', { useGrouping: false });

  function togglePop(episode, anchor, viaKeyboard) {
    if (popEpisode === episode) { closePop(); return; }
    closePop();
    openPop(anchor, pop => {
      pop.append(make('strong', '', episode.number === null ? episode.title : `Episodio ${episodeNumber(episode)}`));
      const facts = make('p');
      const date = new Date(episode.modified * 1000).toLocaleDateString('es', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const showFacts = () => setText(facts, [episode.resolution, sizeText(episode.bytes), date].filter(Boolean).join(', '));
      showFacts();
      pop.append(facts);
      // Aurion no conoce la calidad de los archivos que no ha bajado: la mide al mirarlos
      if (!episode.resolution) {
        window.pyCall('read_video_quality', episode.path).then(quality => {
          episode.resolution = quality || '';
          if (facts.isConnected) showFacts();
        }).catch(() => {});
      }
      if (episode.copies > 1) pop.append(make('p', '', `Hay ${episode.copies} archivos de este episodio.`));
      const actions = make('div', 'an-pop-actions');
      const play = make('button', 'an-btn an-btn-solid');
      play.append(icon('play'), make('span', '', 'Reproducir'));
      play.addEventListener('click', () => openEpisode(episode, false));
      const folder = make('button', 'an-btn');
      folder.append(icon('folder'), make('span', '', 'Ver en la carpeta'));
      folder.addEventListener('click', () => openEpisode(episode, true));
      actions.append(play, folder);
      pop.append(actions);
    }, viaKeyboard);
    popEpisode = episode;
  }

  // ---------------------------------------------------------------- opciones
  function toggleOptions(open, restoreFocus) {
    const next = open ?? el.sheet.inert;
    el.sheet.inert = !next;
    el.sheet.classList.toggle('is-open', next);
    el.stage.classList.toggle('has-dock', next);
    el.optionsToggle.setAttribute('aria-expanded', String(next));
    if (!next && restoreFocus) el.optionsToggle.focus();
  }

  // ---------------------------------------------------------------- búsqueda
  const isSearching = () => !el.results.hidden;
  const isNarrow = () => window.matchMedia('(max-width: 760px)').matches;
  const isTall = () => window.matchMedia('(max-aspect-ratio: 1/1)').matches;

  function onQuery() {
    clearTimeout(search.timer);
    const query = el.q.value.trim();
    const request = ++search.request;
    search.confirm = null;
    if (query.length < 2) {
      if (!query) closeResults();
      return;
    }
    openResults();
    search.status = 'loading';
    renderResults(false);
    search.timer = setTimeout(async () => {
      let items = null;
      try {
        items = await window.pyCall('search_anime', query);
      } catch (error) {
        console.warn('[Anime] Falló la búsqueda:', error);
      }
      if (request !== search.request) return;
      search.query = query;
      search.groups = Array.isArray(items) ? items : [];
      search.status = search.groups.length ? 'done' : (items && navigator.onLine ? 'none' : 'offline');
      search.airing = 'all';
      search.kind = 'all';
      search.group = 0;
      goToEntry(bestEntry(), true);
    }, 320);
  }

  function openResults() {
    if (isSearching()) return;
    closePop();
    Saga.close();
    closeTome({ isInstant: true });
    toggleOptions(false);
    el.results.hidden = false;
    el.qClear.hidden = false;
    el.stage.classList.add('is-searching');
    el.stage.scrollTop = 0;
    el.q.setAttribute('aria-expanded', 'true');
  }

  function closeResults() {
    clearTimeout(search.timer);
    search.request += 1;
    search.groups = [];
    search.list = [];
    search.shown = [];
    search.confirm = null;
    el.results.hidden = true;
    el.fan.replaceChildren();
    el.pick.replaceChildren();
    el.q.value = '';
    el.qClear.hidden = true;
    el.stage.classList.remove('is-searching');
    el.q.setAttribute('aria-expanded', 'false');
    el.q.removeAttribute('aria-activedescendant');
    Scenery.show(activeArt, 120);
  }

  const isBySeason = () => search.sort === 'seasons';
  const asEntry = item => ({ item, ...Library.parseMeta(item.meta) });

  /** Por temporadas: el anime elegido, de la primera a la última. Si no, los aciertos sueltos de AniList. */
  function visibleResults() {
    if (isBySeason()) {
      return (search.groups[search.group]?.entries || []).filter(item => search.kind === 'all' || item.kind === search.kind).map(asEntry);
    }
    const list = foundEntries().filter(entry => search.airing === 'all' || entry.airing === search.airing);
    return search.sort === 'score' ? list.sort((a, b) => (b.score || 0) - (a.score || 0)) : list;
  }

  function foundEntries() {
    return search.groups.flatMap(group => group.matches.map(id => group.entries.find(item => item.id === id)))
      .filter(Boolean).map(asEntry);
  }

  /** Se empieza por la primera temporada, salvo que se haya escrito el nombre de otra. */
  function bestEntry() {
    const group = search.groups[0];
    if (!group || !isBySeason() || Library.normalizeTitle(search.query).length <= Library.normalizeTitle(group.title).length) return 0;
    return Math.max(0, group.entries.findIndex(item => item.id === group.matches[0]));
  }

  /** Lleva a una entrada de la lista completa, en la página que le toque. */
  function goToEntry(index, isNew) {
    search.page = Math.floor(index / CARDS_PER_PAGE);
    search.focus = index % CARDS_PER_PAGE;
    search.confirm = null;
    renderResults(isNew);
  }

  function pickGroup(index) {
    search.group = (index + search.groups.length) % search.groups.length;
    search.kind = 'all';
    goToEntry(0, true);
  }

  function renderResults(isNew) {
    el.results.dataset.status = search.status;
    if (search.status !== 'done') {
      const message = {
        loading: `Buscando «${el.q.value.trim()}»`,
        none: `No hay ninguna serie llamada «${search.query}». Prueba con el título en inglés o en romaji.`,
        offline: 'No hay conexión con AniList. Comprueba tu red y vuelve a escribir.'
      }[search.status];
      setText(el.resultsCount, message);
      el.resultsFilter.hidden = el.resultsSort.hidden = el.resultsPager.hidden = true;
      if (search.status !== 'loading') {
        el.resultsAnimes.hidden = true;
        el.fan.replaceChildren(); el.pick.replaceChildren(); search.list = []; search.shown = [];
      }
      return;
    }

    search.list = visibleResults();
    const start = search.page * CARDS_PER_PAGE;
    search.shown = search.list.slice(start, start + CARDS_PER_PAGE);
    renderAnimes();
    renderFilters();
    const total = search.list.length;
    const name = isBySeason() ? search.groups[search.group].title : `«${search.query}»`;
    setText(el.resultsCount, total > CARDS_PER_PAGE ? `${start + 1} a ${start + search.shown.length} de ${total}` : isBySeason() ? name : `${plural(total, 'resultado', 'resultados')} para ${name}`);
    el.resultsPager.hidden = total <= CARDS_PER_PAGE;
    el.pagePrev.disabled = !search.page;
    el.pageNext.disabled = start + CARDS_PER_PAGE >= total;

    const cards = search.shown.map(resultCard);
    el.fan.replaceChildren(...cards);
    layoutFan(true);
    focusCard(search.focus, true);
    if (isNew) Motion.dealCards(cards);
  }

  /** Un botón por anime encontrado; dentro, sus temporadas. */
  function renderAnimes() {
    el.resultsAnimes.hidden = !isBySeason() || search.groups.length < 2;
    if (el.resultsAnimes.hidden) return;
    el.resultsAnimes.replaceChildren(...search.groups.map((group, index) => {
      const button = make('button', 'an-anime');
      button.setAttribute('aria-pressed', String(index === search.group));
      button.append(make('span', '', group.title), make('b', '', String(group.entries.length)));
      button.addEventListener('click', () => pickGroup(index));
      return button;
    }));
    el.resultsAnimes.children[search.group].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderFilters() {
    let choices;
    let value;
    let onPick;
    if (isBySeason()) {
      const kinds = new Set((search.groups[search.group]?.entries || []).map(item => item.kind));
      choices = kinds.size < 2 ? [] : [['all', 'Todo'], ['season', 'Temporadas'], ['extra', 'Películas y OVA']];
      value = search.kind;
      onPick = kind => { search.kind = kind; };
    } else {
      const states = [...new Set(foundEntries().map(entry => entry.airing).filter(Boolean))];
      choices = states.length < 2 ? [] : [['all', 'Todas'], ...states.map(state => [state, state])];
      value = search.airing;
      onPick = airing => { search.airing = airing; };
    }
    el.resultsFilter.hidden = !choices.length;
    fillSegment(el.resultsFilter, choices, value, picked => { onPick(picked); goToEntry(0); });
    el.resultsSort.hidden = false;
    markSegment(el.resultsSort, search.sort);
  }

  function resultCard({ item, airing, score }, index) {
    const card = make('div', 'an-card');
    const nota = score ? score.toLocaleString('es', { minimumFractionDigits: 1 }) : '';
    card.id = `an-card-${index}`;
    card.setAttribute('role', 'option');
    card.setAttribute('aria-label', [item.label, item.title, airing, nota ? `nota ${nota}` : ''].filter(Boolean).join(', '));
    if (/^https:\/\//.test(item.image || '')) {
      const image = make('img');
      image.alt = '';
      image.decoding = 'async';
      image.src = item.image;
      if (item.color) card.style.setProperty('--tone', item.color);
      card.append(image);
    }
    card.append(make('span', 'an-card-name', item.title), make('span', 'an-card-pages'));
    const obi = make('span', 'an-card-obi');
    if (item.season && item.label) {
      const which = make('span', 'an-card-which');
      which.append(make('b', '', `T${item.season}`));
      if (item.part) which.append(make('span', '', `parte ${item.part}`));
      obi.append(which, make('span', '', nota ? `★ ${nota}` : airing));
    } else if (item.label) {
      obi.append(make('strong', '', item.label), make('span', '', nota ? `★ ${nota}` : airing));
    } else {
      obi.append(make('b', '', nota), make('span', '', airing));
    }
    card.append(obi);
    card.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') focusCard(index); });
    card.addEventListener('click', () => { focusCard(index); choose(index); });
    return card;
  }

  /** Las portadas se solapan como cajas en una cubeta; la enfocada aparta a las siguientes. */
  function layoutFan(isInstant) {
    const cards = [...el.fan.children];
    if (!cards.length) return;
    if (isNarrow()) {
      cards.forEach(card => { card.style.transform = ''; card.style.width = ''; });
      return;
    }
    const height = el.fan.clientHeight;
    const width = el.fan.clientWidth;
    if (isTall()) { layoutWall(cards, width, height); return; }
    const card = Math.min(height * 0.7, width / (width < 940 ? 2.8 : 2.2));
    const step = cards.length > 1 ? Math.min(card + 14, (width - card) / (cards.length - 1)) : 0;
    const isPacked = step < card;
    // La última, al estar girada, ocupa menos: ese hueco se reparte entre las demás
    const last = search.focus === cards.length - 1 ? card : card * 0.72;
    const strip = cards.length > 2 ? Math.min(card + 14, (width - card - last) / (cards.length - 2)) : step;
    el.fan.classList.toggle('is-instant', !!isInstant);
    cards.forEach((node, index) => {
      node.style.width = `${card}px`;
      const x = isPacked ? index * strip + (index > search.focus ? card - strip : 0) : index * step;
      // Casi de frente la elegida; el resto, giradas enseñando el canto de las páginas
      const isFocus = index === search.focus;
      const turn = isFocus ? 9 : isPacked ? 32 : 17;
      node.style.transform = `translate3d(${x}px, 0, ${isFocus ? 0 : -30}px) rotateY(${turn}deg)`;
    });
    if (isInstant) { void el.fan.offsetWidth; el.fan.classList.remove('is-instant'); }
  }

  /** Encajada en vertical sobra alto: las portadas se ven enteras, en las filas que las hagan más grandes. */
  function layoutWall(cards, width, height) {
    const gap = 20;
    const put = (node, x, y, size, index) => {
      node.style.width = `${size}px`;
      node.style.transform = `translate3d(${x}px, ${y}px, ${index === search.focus ? 26 : 0}px)`;
    };
    // Tres: la primera en grande y las otras dos apiladas al lado
    if (cards.length === 3) {
      const small = Math.min((width - gap - gap * 0.707) / 3, (height - gap) / 2 * 0.707);
      const big = small * 2 + gap * 0.707;
      cards.forEach((node, index) => put(node, index ? big + gap : 0, index === 2 ? small / 0.707 + gap : 0, index ? small : big, index));
      setSlack(height - big / 0.707);
      return;
    }
    const fits = cards.map((_card, i) => {
      const columns = i + 1;
      const lines = Math.ceil(cards.length / columns);
      return { columns, size: Math.min((width - gap * (columns - 1)) / columns, ((height - gap * (lines - 1)) / lines) * 0.707) };
    });
    const { columns, size } = fits.reduce((best, fit) => (fit.size > best.size ? fit : best));
    cards.forEach((node, index) => {
      const x = (index % columns) * (size + gap);
      const y = Math.floor(index / columns) * (size / 0.707 + gap);
      put(node, x, y, size, index);
    });
    const lines = Math.ceil(cards.length / columns);
    setSlack(height - lines * (size / 0.707 + gap) + gap);
  }

  /** Alto que no llenan las portadas: la ficha sube para quedar justo debajo de ellas. */
  function setSlack(value) { el.fan.parentElement.style.setProperty('--slack', `${Math.max(0, value)}px`); }

  function focusCard(index, force, viaKeyboard) {
    if (!search.shown.length) { el.pick.replaceChildren(); return; }
    const next = Math.max(0, Math.min(index, search.shown.length - 1));
    if (next === search.focus && !force) return;
    search.focus = next;
    if (!force) search.confirm = null;
    [...el.fan.children].forEach((card, i) => card.setAttribute('aria-selected', String(i === next)));
    el.q.setAttribute('aria-activedescendant', `an-card-${next}`);
    if (!force) layoutFan(viaKeyboard);
    Scenery.show(artUrl(search.shown[next].item), force ? 260 : 120);
    if (isNarrow()) el.fan.children[next].scrollIntoView({ block: 'nearest' });
    renderPick();
  }

  /** Episodios de esa entrega que ya están en la carpeta. */
  const ownedEpisodes = title => (groups || [])
    .filter(group => Library.normalizeTitle(group.title) === Library.normalizeTitle(title))
    .reduce((sum, group) => sum + group.episodes.length, 0);

  function renderPick() {
    const entry = search.shown[search.focus];
    if (!entry) { el.pick.replaceChildren(); return; }
    const { item, airing, score } = entry;
    const { episodes } = item;
    const owned = ownedEpisodes(item.title);

    const text = make('div', 'an-pick-text');
    text.append(make('h2', '', item.title));
    const facts = [
      item.alt_title && item.alt_title !== item.title ? item.alt_title : '',
      [item.label, item.year, episodes ? plural(episodes, 'episodio', 'episodios') : '', airing, score ? `nota ${score.toLocaleString('es', { minimumFractionDigits: 1 })}` : ''].filter(Boolean).join(', '),
      owned ? `Tienes ${plural(owned, 'episodio', 'episodios')} en disco` : ''
    ].filter(Boolean);
    facts.forEach(fact => text.append(make('p', '', fact)));

    const actions = make('div', 'an-pick-actions');
    if (search.confirm === entry.item.id) {
      const pending = window.modeStates.anime.queue.filter(t => t.status !== 'Completado').length;
      actions.append(make('p', 'an-pick-warn', `Se quitarán ${plural(pending, 'episodio pendiente', 'episodios pendientes')} de la cola.`));
      const confirm = make('button', 'an-btn an-btn-solid', 'Cambiar de serie');
      confirm.addEventListener('click', () => choose(search.focus));
      const cancel = make('button', 'an-btn', 'Cancelar');
      cancel.addEventListener('click', () => { search.confirm = null; renderPick(); });
      actions.append(confirm, cancel);
    } else {
      const button = make('button', 'an-btn an-btn-solid', 'Elegir esta serie');
      button.addEventListener('click', () => choose(search.focus));
      actions.append(button);
    }
    el.pick.replaceChildren(text, actions);
  }

  function choose(index, viaKeyboard) {
    const entry = search.shown[index];
    if (!entry) return;
    const state = window.modeStates.anime;
    const isSame = state.title === entry.item.title;
    const pending = state.queue.filter(t => t.status !== 'Completado').length;
    if (!isSame && pending && search.confirm !== entry.item.id) {
      search.confirm = entry.item.id;
      renderPick();
      return;
    }
    const rect = el.fan.children[index]?.querySelector('img')?.getBoundingClientRect() || null;
    closeResults();
    el.q.blur();
    if (!isSame) applySeries(entry.item, rect, viaKeyboard);
    if (viaKeyboard) el.go.focus();
  }

  function onSearchKey(event) {
    if (event.key === 'Escape') {
      if (!isSearching() && !el.q.value) el.q.blur();
      return;
    }
    if (!isSearching() || search.status !== 'done') return;
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const jump = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) {
      event.preventDefault();
      if (!search.list.length) return;
      const page = search.page;
      const next = (page * CARDS_PER_PAGE + search.focus + move + search.list.length) % search.list.length;
      if (Math.floor(next / CARDS_PER_PAGE) === page) focusCard(next % CARDS_PER_PAGE, false, true);
      else goToEntry(next);
    } else if (jump) {
      event.preventDefault();
      if (isBySeason() && search.groups.length > 1) pickGroup(search.group + jump);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(search.focus, true);
    }
  }

  // ---------------------------------------------------------------- acciones
  const actions = {
    search: () => el.q.focus(),
    tome: viaKeyboard => openTome(el.go, viaKeyboard),
    guide: () => window.AnimeGuide.start(),
    start: () => click('btn-master'),
    cancel: () => { batch = new Set(); click('btn-cancel-master'); notify('queue'); },
    clear: () => { batch = new Set(); click('btn-clear'); },
    reveal: () => {
      const episode = latestEpisode();
      if (episode) openEpisode(episode, true);
    }
  };

  /** Se ejecuta antes que el botón maestro original, tanto con el ratón como con ESPACIO. */
  function beforeMaster() {
    if (!isActive()) return;
    const state = window.modeStates.anime;
    const pending = state.queue.filter(t => t.status !== 'Completado');
    if (!state.queue.length) {
      showNotice('Cola vacía', state.title === NO_TITLE ? 'Primero elige una serie' : 'Abre el tomo y entra en uno de los sitios', el.scene);
    } else if (pending.length && !($('cfg-dir').value || state.dir || '').trim()) {
      showNotice('Falta la carpeta', 'Elige dónde guardar los episodios', el.dest);
    } else if (pending.length) {
      batch = new Set(pending.map(t => t.id));
      // Un reintento parte de cero: el estado anterior no debe contar como terminado
      pending.forEach(t => { if (FINISHED.has(t.status)) { t.status = 'En cola'; t.progress = 0; } });
      notify('queue');
    }
  }

  function changeSeason(delta) {
    const { season } = window.modeStates.anime;
    if (season + delta < 1 || season + delta > 99) return;
    window.playSynth?.('click');
    window.setStepperValue('cfg-season', 0, delta);
    window.saveCurrentState();
  }

  function pickConfig(key, value) {
    click(document.querySelector(`.chip-group[data-cfg="${key}"] .chip-btn[data-val="${value}"]`));
  }

  function ownsKey(event) {
    if (document.activeElement?.closest?.('.gd')) return event.key === 'Tab' || event.code === 'Space' || event.key === ' ';
    if (tomeOpener) return event.key === 'Tab' || event.code === 'Space' || event.key === ' ';
    const active = document.activeElement;
    if (!active || !el.stage?.contains(active) || active === el.board) return false;
    if (event.key === 'Tab') return true;
    return event.code === 'Space' || event.key === ' ';
  }

  function onGlobalKey(event) {
    if (!isActive() || !['Escape', '/'].includes(event.key)) return;
    if (document.querySelector('.modal-backdrop.active, .tour-modal-backdrop.active, .ext-modal-overlay.active')) return;
    if (event.key === '/') {
      if (!event.target.closest?.('input, textarea')) { event.preventDefault(); closePop(); closePages({ isInstant: true }); closeTome({ isInstant: true }); el.q.focus(); }
      return;
    }
    if (!el.pop.hidden) closePop(true);
    else if (!el.ask.hidden) closeAsk('back');
    else if (tomeOpener) closeTome({ restoreFocus: true });
    else if (Discover.isOpen()) Discover.close({ restoreFocus: true });
    else if (Calendar.isOpen()) Calendar.close({ restoreFocus: true });
    else if (Saga.isOpen()) Saga.close(true);
    else if (isSearching()) { closeResults(); el.q.focus(); }
    else if (!el.sheet.inert) toggleOptions(false, true);
    else window.AnimeGuide.stop();
  }

  // ---------------------------------------------------------------- arranque
  const hostOf = portal => new URL(portal.url).hostname.replace(/^www\d*\./, '');

  /** Un sitio es una burbuja: flota sola, se hincha al señalarla y revienta al pulsarla. */
  function portalItem(portal, onOpen) {
    const item = make('li');
    const button = make('button', 'an-portal');
    button.dataset.site = portal.id;
    button.style.setProperty('--site', portal.tone);
    button.setAttribute('aria-label', `${portal.title}, ${hostOf(portal)}. ${portal.about}`);
    const float = make('span', 'an-bub-float');
    const ball = make('span', 'an-bub-ball', portal.icon ? '' : portal.title[0]);
    if (portal.icon) {
      const image = make('img');
      image.alt = '';
      image.src = portal.icon;
      ball.append(image);
    }
    float.append(ball);
    const label = make('span', 'an-bub-label');
    label.append(make('span', 'an-bub-name', portal.title), make('small', '', portal.note));
    button.append(float, make('span', 'an-bub-shadow'), label);
    button.addEventListener('click', () => {
      if (button.classList.contains('is-down')) return;
      window.playSynth?.('click');
      button.classList.remove('is-popping');
      void button.offsetWidth;
      button.classList.add('is-popping');
      onOpen();
    });
    ball.addEventListener('animationend', event => { if (event.animationName === 'an-pop') button.classList.remove('is-popping'); });
    item.append(button);
    return item;
  }

  function init() {
    if (isBound || !$('anime-stage')) return;
    Object.assign(el, {
      stage: $('anime-stage'), head: document.querySelector('.an-head'), hero: $('an-hero'), queue: $('an-queue'),
      sceneHit: $('an-scene-hit'), cue: $('an-cue'), spread: $('an-spread'), spreadTitle: $('an-spread-title'), spreadBack: $('an-spread-back'), tip: $('an-tip'),
      tome: $('an-tome'), tomeCover: $('an-tome-cover'), tomeFront: $('an-tome-front'), tomeClose: $('an-tome-close'),
      ask: $('an-ask'), askText: $('an-ask-text'), askSetup: $('an-ask-setup'), askSkip: $('an-ask-skip'), tileImg: $('an-tile-img'),
      q: $('an-q'), qClear: $('an-q-clear'), live: $('an-live'),
      scene: $('an-scene'), spineTitle: $('an-spine-title'), vol: $('an-vol'), box: $('an-box'), art: $('an-art'), blank: $('an-blank'), title: $('an-title'), lead: $('an-lead'),
      setup: $('an-setup'), season: $('an-season'), seasonVal: $('an-season-val'), seasonDec: $('an-season-dec'), seasonInc: $('an-season-inc'),
      single: $('an-single'), singleWrap: $('an-single-wrap'), dest: $('an-dest'), dir: $('an-dir'), browse: $('an-browse'),
      obi: $('an-obi'), obiFill: $('an-obi-fill'), obiMain: $('an-obi-main'), obiSub: $('an-obi-sub'), score: $('an-score'), airing: $('an-airing'),
      go: $('an-go'), goAlt: $('an-go-alt'), foot: $('an-foot'), watch: $('an-watch'), seasons: $('an-seasons'), optionsToggle: $('an-options-toggle'), summary: $('an-summary'),
      tasks: $('an-tasks'), queueCount: $('an-queue-count'), clear: $('an-clear'), sites: $('an-sites'), ext: $('an-ext'),
      sheet: $('an-options'), cover: $('an-cover'), open: $('an-open'), diskText: $('an-disk-text'), diskFill: $('an-disk-fill'),
      shelf: $('an-shelf'), shelfCount: $('an-shelf-count'), shelfTools: $('an-shelf-tools'), shelfSort: $('an-shelf-sort'), board: $('an-board'),
      results: $('an-results'), resultsCount: $('an-results-count'), resultsFilter: $('an-results-filter'), resultsSort: $('an-results-sort'), resultsAnimes: $('an-results-animes'), resultsPager: $('an-results-pager'), pagePrev: $('an-page-prev'), pageNext: $('an-page-next'), fan: $('an-fan'), pick: $('an-pick'),
      pop: $('an-pop')
    });

    el.stage.querySelectorAll('[data-an-cfg]').forEach(seg => {
      const key = seg.dataset.anCfg;
      fillSegment(seg, CONFIG_CHOICES[key], '', value => pickConfig(key, value));
      [...seg.children].forEach(button => Options.dress(key, button));
    });
    fillSegment(el.shelfSort, [['recent', 'Recientes'], ['title', 'Título'], ['size', 'Tamaño']], shelfSort, value => { shelfSort = value; notify('refilter'); notify('shelf'); });
    fillSegment(el.resultsSort, [['seasons', 'Por temporadas'], ['match', 'Relevancia'], ['score', 'Nota']], search.sort, value => { search.sort = value; goToEntry(0, true); });
    el.pagePrev.addEventListener('click', () => goToEntry((search.page - 1) * CARDS_PER_PAGE, true));
    el.pageNext.addEventListener('click', () => goToEntry((search.page + 1) * CARDS_PER_PAGE, true));
    Motion.bindTilt(el.scene, el.box);
    Scenery.init($('an-scenery'));
    Music.init();

    window.addEventListener('focus', refreshLibrary);
    document.addEventListener('visibilitychange', refreshLibrary);

    el.q.addEventListener('input', onQuery);
    el.q.addEventListener('keydown', onSearchKey);
    el.qClear.addEventListener('click', () => { closeResults(); el.q.focus(); });

    [el.go, el.goAlt].forEach(button => button.addEventListener('click', event => {
      window.playSynth?.('click');
      actions[button.dataset.action]?.(event.detail === 0);
    }));
    $('btn-master')?.addEventListener('click', beforeMaster, true);

    el.seasonDec.addEventListener('click', () => changeSeason(-1));
    el.seasonInc.addEventListener('click', () => changeSeason(1));
    $('an-stepper').addEventListener('wheel', event => {
      event.preventDefault();
      if (!el.seasonInc.disabled || !el.seasonDec.disabled) changeSeason(event.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    el.single.addEventListener('change', () => click('card-single-season'));
    el.cover.addEventListener('change', () => click('card-save-cover'));
    el.open.addEventListener('change', () => click('card-open-folder'));

    el.dir.addEventListener('change', () => {
      const field = $('cfg-dir');
      field.value = el.dir.value.trim();
      field.dispatchEvent(new Event('change'));
      notify('config');
    });
    el.dir.addEventListener('keydown', event => { if (event.key === 'Enter') el.dir.blur(); });
    el.browse.addEventListener('click', () => click('btn-browse-dir'));
    el.clear.addEventListener('click', actions.clear);
    el.ext.addEventListener('click', () => window.openExtensionModal());

    el.watch.addEventListener('click', event => { window.playSynth?.('click'); openTome(el.watch, event.detail === 0); });
    el.seasons.addEventListener('click', event => { window.playSynth?.('click'); Saga.open(el.seasons, event.detail === 0); });
    Saga.init({
      stage: () => el.stage,
      title: () => snapshot().title,
      pending: () => window.modeStates.anime.queue.filter(t => t.status !== 'Completado').length,
      owned: ownedEpisodes,
      showArt: item => Scenery.show(artUrl(item), 160),
      choose: (item, rect, viaKeyboard) => { applySeries(item, rect, viaKeyboard); if (viaKeyboard) el.go.focus(); },
      beforeOpen: () => { closePop(); closeTome({ isInstant: true }); toggleOptions(false); if (isSearching()) closeResults(); el.stage.scrollTop = 0; },
      afterClose: () => Scenery.show(activeArt, 120)
    });
    const pageHooks = {
      setPage, choose: chooseFromPage, onData: dressDoor,
      titles: async () => { if (!groups) await loadLibrary(); return ownedTitles(); },
      pending: () => window.modeStates.anime.queue.filter(t => t.status !== 'Completado').length,
      isCurrent: item => snapshot().title === item.title,
      beforeOpen: () => { closePop(); closePages({ isInstant: true }); closeTome({ isInstant: true }); Saga.close(); toggleOptions(false); if (isSearching()) closeResults(); el.stage.scrollTop = 0; },
      openDiscover: viaKeyboard => Discover.open($('an-door-discover'), viaKeyboard),
      openCalendar: viaKeyboard => Calendar.open($('an-door-calendar'), viaKeyboard)
    };
    Discover.init(pageHooks);
    Calendar.init(pageHooks);
    [['an-door-discover', Discover], ['an-door-calendar', Calendar]].forEach(([id, page]) => $(id).addEventListener('click', event => {
      window.playSynth?.('click');
      page.open($(id), event.detail === 0);
    }));
    window.addEventListener('focus', Calendar.renderDoor);
    el.sceneHit.addEventListener('click', event => { window.playSynth?.('click'); openTome(el.sceneHit, event.detail === 0); });
    el.tomeClose.addEventListener('click', event => closeTome({ restoreFocus: event.detail === 0 }));
    el.spreadBack.addEventListener('click', () => closeTome());
    el.askSetup.addEventListener('click', () => closeAsk('setup'));
    el.askSkip.addEventListener('click', () => closeAsk('skip'));
    $('an-ask-have').addEventListener('click', () => closeAsk('have'));
    el.ask.addEventListener('click', event => { if (event.target === el.ask) closeAsk('back'); });
    el.optionsToggle.addEventListener('click', () => toggleOptions(undefined));
    $('an-options-close').addEventListener('click', () => toggleOptions(false, true));

    el.board.addEventListener('wheel', event => {
      if (event.deltaX || el.board.scrollWidth <= el.board.clientWidth) return;
      event.preventDefault();
      el.board.scrollLeft += event.deltaY;
    }, { passive: false });
    el.board.addEventListener('pointerleave', () => { if (!isSearching()) Scenery.show(activeArt, 260); });
    el.board.addEventListener('scroll', () => closePop(), { passive: true });

    // Tras un clic de ratón se suelta el foco: ESPACIO y TAB conservan sus atajos globales
    el.stage.addEventListener('click', event => {
      const active = document.activeElement;
      if (event.detail > 0 && active !== el.q && active?.matches?.('button, [type="checkbox"]')) active.blur();
      if (!el.pop.hidden && !event.target.closest('.an-pop, .an-spine, .an-front')) closePop();
    });
    document.addEventListener('keydown', onGlobalKey);

    new ResizeObserver(fitShelf).observe(el.board);
    new ResizeObserver(() => { if (isSearching()) layoutFan(true); }).observe(el.fan);
    window.addEventListener('focus', armTip); // al volver del navegador se cuenta desde cero
    el.art.addEventListener('error', () => { el.art.hidden = true; el.blank.hidden = false; });

    isBound = true;
    notify('all');
    // Si el puente con Python no responde, la sección se muestra igualmente
    setTimeout(() => { if (!isReady) { isReady = true; notify('all'); } }, 2500);
  }

  return { init, notify, ownsKey, showTome, showHome };
})();
