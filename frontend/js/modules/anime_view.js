/**
 * Aurion - Vista de Anime
 *
 * Pinta la sección a partir de `modeStates.anime` y delega cada acción en los controles
 * que ya existían en la cabina (sigue ahí, sin pintarse). Así la lógica de descargas, el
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

  const Scenes = window.TomeScenes;
  const Library = window.AnimeLibrary;
  const Failures = window.AnimeFailures;
  const clock = window.AnimeTime.createClock();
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

  // groups: animes encontrados con sus temporadas; list: lo que toca enseñar
  let isByKey = false;         // la fila se mueve por las flechas del teclado
  let fanSpots = [];           // dónde cae cada portada: { at, size, axis }
  const search = { query: '', groups: [], group: 0, list: [], focus: 0, kind: 'all', airing: 'all', sort: 'seasons', status: 'idle', request: 0, timer: 0 };
  const CARDS_IN_VIEW = 8;     // con más, la fila de portadas se desliza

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
    const waiting = running ? queue.filter(t => batch.has(t.id) && !FINISHED.has(t.status)) : [];
    if (!running) clock.reset();
    const left = running ? clock.left(waiting, speed, averageSize(), performance.now()) : null;
    return { left, total: queue.length, series: new Set(pending.map(t => t.series)).size, pending: pending.length, running, done, failed, bytes, estimated, progress, speed };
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
      if (task && Failures.isFailed(task)) tellFails(); else toldFails.delete(detail);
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
    if (has('unconfirmed')) renderUnconfirmed();
    if (has('queue', 'progress', 'series')) renderQueue(data, summary);
    if (has('config') && isReady && (window.modeStates.anime.dir || '') !== library.dir) scheduleLibrary();
    if (has('config', 'series', 'queue', 'progress', 'disk', 'shelf')) renderSetup(data, summary);
    if (has('queue', 'progress', 'series', 'config', 'notice')) renderObi(data, summary);
    if (has('shelf', 'series') || (has('config') && activeSeriesKey(data) !== shownKey)) renderShelf(data);
    dirty.clear();
    el.stage.dataset.ready = isReady ? 'true' : 'false';
  }

  /** Lo que ha llegado de la web y aún no se ha confirmado, a mano para retomarlo. */
  function renderUnconfirmed() {
    const waiting = window.ExtensionBridgeModule.unconfirmed();
    const door = $('an-door-waiting');
    door.hidden = !waiting.length;
    if (!waiting.length) return;
    const episodes = waiting.reduce((sum, group) => sum + group.links.length, 0);
    $('an-waiting-art').replaceChildren(...waiting.slice(-3).map(group => {
      const slot = make('i');
      if (group.item.image) slot.style.backgroundImage = `url("${Library.thumbUrl(group.item.image)}")`;
      return slot;
    }));
    setText($('an-waiting-count'), String(episodes));
    door.title = `${plural(episodes, 'episodio', 'episodios')} sin confirmar: ${waiting.map(group => group.item.title).join(', ')}`;
    door.setAttribute('aria-label', door.title);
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

    if (el.spineTitle.textContent !== data.title) {
      el.spineTitle.textContent = data.title;
      fitSpine();
    }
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
    Music.load({ title: data.title, cover: data.cover, scene: el.scene, isChosen: chosenTitle === data.title && !empty, from: firstEpisode() });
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
    setText(el.summary.firstElementChild, `${String(data.fmt).toUpperCase()}, ${data.simul === '1' ? 'de uno en uno' : `${data.simul} a la vez`}. `);
    setText(el.summary.lastElementChild, disk && data.dir ? `Quedan ${disk.free_gb.toLocaleString('es')} GB en ${disk.drive}` : '');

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
    if (FAILED.has(status)) {
      const { text } = Failures.explain(task);
      return { state: 'error', text, pct: '' };
    }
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
    if (episode > 999) number.classList.add('is-long');
    const body = make('div', 'an-task-body');
    const name = make('span', episode === null ? 'an-task-name' : 'an-sr', episode === null ? task.title : `Episodio ${episode}`);
    const text = make('span', 'an-task-text');
    const meta = make('span', 'an-task-meta');
    const from = make('span', 'an-task-from');
    body.append(name, text, meta);
    const pct = make('span', 'an-task-pct');
    const fix = make('div', 'an-task-fix');
    fix.hidden = true;
    const remove = make('button', 'an-iconbtn');
    remove.append(icon('close'));
    remove.setAttribute('aria-label', `Quitar ${task.title} de la cola`);
    remove.title = 'Quitar de la cola';
    const track = make('span', 'an-task-track');
    const bar = make('span', 'an-task-bar');
    track.append(bar);
    const art = make('span', 'an-task-art');
    art.setAttribute('aria-hidden', 'true');
    art.append(make('i'), make('i')); // la viñeta apagada y, encima, la que se va coloreando
    node.append(art, number, body, pct, remove, from, fix, track);

    remove.addEventListener('click', () => {
      batch.delete(task.id);
      click($(task.id)?.querySelector('.pipeline-card-btn-del'));
    });
    return { node, text, meta, from, pct, fix, remove, bar, episode };
  }

  // ---------------------------------------------------------------- episodios que fallan
  /** La tarjeta original de la cola conserva la lógica de reintento. */
  function retry(id) {
    batch.add(id);
    click($(id)?.querySelector('.pipeline-card-btn-retry'));
    notify('queue');
  }

  const FIXES = {
    retry: ['Reintentar', task => retry(task.id)],
    open: ['Abrir en la web', task => {
      window.pyCall('open_external_browser', Failures.pageOf(task));
      showNotice('Envíalo otra vez', 'Lo nuevo sustituye al que ha fallado');
    }],
    folder: ['Cambiar carpeta', () => click('btn-browse-dir')]
  };

  /** Bajo el episodio: qué ha pasado y los botones que lo arreglan. */
  function paintFix(row, task, isFailed) {
    row.fix.hidden = !isFailed;
    const { why, actions } = isFailed ? Failures.explain(task) : { why: '', actions: [] };
    const key = `${why} ${actions}`;
    if (row.fixKey === key) return;
    row.fixKey = key;
    const buttons = make('div', 'an-task-fixes');
    buttons.append(...actions.map(action => {
      const [label, run] = FIXES[action];
      const button = make('button', 'an-task-do', label);
      button.setAttribute('aria-label', `${label}, ${task.title}`);
      button.addEventListener('click', () => run(task));
      return button;
    }));
    row.fix.replaceChildren(make('p', '', why), buttons);
  }

  const failedTasks = () => window.modeStates.anime.queue.filter(Failures.isFailed);

  /** Encima de la cola: cuáles son, para ir a cada uno con un clic. */
  function renderFails(queue) {
    const failed = queue.filter(Failures.isFailed);
    const several = new Set(failed.map(task => task.series)).size > 1;
    el.fails.hidden = !failed.length;
    const key = failed.map(task => task.id).join();
    if (el.fails.dataset.key === key) return;
    el.fails.dataset.key = key;
    const text = make('b', '', failed.length === 1 ? '1 ha fallado' : `${failed.length} han fallado`);
    const list = make('span', 'an-fails-list');
    list.dataset.fade = '';
    list.append(...failed.map(task => {
      const { episode } = Library.parseTaskTitle(task.title);
      const name = episode === null ? task.title : several && !task.series?.single ? `${task.series?.season}x${episode}` : `Ep ${episode}`;
      const button = make('button', '', name);
      button.title = `Ver qué ha pasado: ${task.title}`;
      button.addEventListener('click', () => reveal(task.id));
      return button;
    }));
    el.fails.replaceChildren(text, list);
    window.Glide.fade(list);
  }

  /** Lleva hasta un episodio de la cola, se esté donde se esté. */
  function reveal(id) {
    if (window.HistoryModule?.isOpen()) window.HistoryModule.closeModal();
    if (window.SettingsView?.isOpen()) window.SettingsView.close();
    if (window.currentMode !== 'anime') window.setAppMode?.('anime', true);
    if (el.stage.classList.contains('has-dock')) toggleOptions(false);
    showHome();
    flush();
    const row = rows.get(id);
    if (!row) return;
    requestAnimationFrame(() => {
      el.queue.scrollIntoView({ block: 'nearest' });
      const list = el.tasks.getBoundingClientRect(), box = row.node.getBoundingClientRect();
      el.tasks.scrollTop += box.top - list.top - Math.max(84, (list.height - box.height) / 2);
      row.node.classList.remove('is-found');
      void row.node.offsetWidth;
      row.node.classList.add('is-found');
      row.fix.querySelector('button')?.focus({ preventScroll: true });
    });
  }

  let failTimer = 0;
  let toldFails = new Set(); // de los que ya se ha avisado
  /** Los que fallan casi a la vez se cuentan en un solo aviso. */
  function tellFails() {
    clearTimeout(failTimer);
    failTimer = setTimeout(() => {
      const failed = failedTasks();
      const fresh = failed.filter(task => !toldFails.has(task.id));
      toldFails = new Set(failed.map(task => task.id));
      if (!fresh.length || !queueSummary(window.modeStates.anime.queue).running) return; // al acabar avisa finishBatch
      const text = fresh.length === 1 ? `${fresh[0].title}: ${Failures.explain(fresh[0]).text.toLowerCase()}` : `${fresh.length} episodios han fallado`;
      window.showAurionToast(escapeAurionHtml(text), '', 'Ver', () => reveal(fresh[0].id), 9000);
    }, 700);
  }

  /** Han terminado todos. Si alguno ha fallado, la cola va sola hasta él. */
  function finishBatch() {
    const failed = failedTasks().filter(task => batch.has(task.id));
    toldFails = new Set(failedTasks().map(task => task.id));
    if (!failed.length) return false;
    reveal(failed[0].id);
    window.pyCall('ask_attention');
    const saved = window.modeStates.anime.queue.filter(task => batch.has(task.id) && task.status === 'Completado').length;
    window.showAurionToast(`${saved ? `${plural(saved, 'episodio guardado', 'episodios guardados')}. ` : ''}${failed.length === 1 ? 'Ha fallado 1' : `Han fallado ${failed.length}`}`,
      '', 'Ver', () => reveal(failed[0].id), 12000);
    return true;
  }

  /** Los reproductores de un episodio en orden: el que baja, los que han fallado y los de reserva. */
  function paintSources(row, task, state) {
    const all = task.sources || [];
    const names = state === 'done' ? [task.source].filter(Boolean) : all.length > 1 ? all : [];
    const key = `${names} ${task.source} ${task.tried} ${state}`;
    if (row.sources === key) return;
    row.sources = key;
    row.from.replaceChildren(...names.map(name => {
      const isNow = name === task.source && (state === 'active' || state === 'done');
      const hasFailed = state !== 'done' && !isNow && ((task.tried || []).includes(name) || (state === 'error' && name === task.source));
      const node = make('span', isNow ? 'is-now' : hasFailed ? 'is-out' : '', name);
      if (hasFailed) node.append(make('i', 'an-sr', ', ha fallado'));
      return node;
    }));
    row.node.classList.toggle('has-from', names.length > 0);
    row.from.title = names.length > 1 ? 'Si uno falla, sigue por el siguiente' : '';
  }

  const askedArt = new Set(); // series cuya ilustración ya se ha pedido

  /** La fila es una viñeta de la ilustración de su serie; cada episodio enseña un trozo distinto. */
  function dressRow(row, series) {
    if (!series) return;
    const known = Library.coverFor(series.title);
    const art = Library.artOf({ banner: series.banner || known?.banner, image: series.image || known?.image });
    if (!series.banner && typeof known?.banner !== 'string' && !askedArt.has(series.title)) {
      askedArt.add(series.title);
      Library.detailsFor(series.title).then(() => notify('queue'));
    }
    const color = series.color || known?.color || '';
    const key = `${art?.url} ${color}`;
    if (row.dress === key) return;
    row.dress = key;
    const { style } = row.node, step = row.episode ?? 0;
    const isWide = art?.ratio > 1;
    style.setProperty('--art', art ? `url("${art.url}")` : 'none');
    style.setProperty('--art-size', isWide ? '185%' : '100%');
    style.setProperty('--art-at', isWide ? `${(step * 37) % 101}% ${25 + (step * 17) % 40}%` : `50% ${8 + (step * 13) % 45}%`);
    if (/^#[0-9a-f]{6}$/i.test(color)) style.setProperty('--tone', color); else style.removeProperty('--tone');
  }

  const heads = new Map(); // el rótulo de cada serie, cuando hay más de una

  function buildHead(series) {
    const node = make('li', 'an-task-head');
    const button = make('button', 'an-task-series');
    const cover = Library.thumbUrl(series.image) || series.image;
    const art = make(cover ? 'img' : 'i');
    if (cover) Object.assign(art, { src: cover, alt: '' });
    const text = make('span');
    const name = make('b', '', series.title), season = make('small');
    text.append(name, season);
    button.append(art, text);
    button.title = `Poner ${series.title} en la caja`;
    button.addEventListener('click', event => {
      if (window.AnimeQueue.active(window.modeStates.anime) === series) return;
      applySeries({ title: series.title, image: series.image, banner: series.banner, meta: series.meta, color: series.color, alt_title: series.altTitle, season: series.season }, art.getBoundingClientRect(), event.detail === 0);
    });
    node.append(button);
    return { node, button, season };
  }

  /** Coloca los episodios bajo su serie. Con una sola, que además es la activa, no hace falta rótulo. */
  function arrangeQueue(queue) {
    const groups = window.AnimeQueue.groups(queue);
    const current = window.AnimeQueue.active(window.modeStates.anime);
    const needsHeads = groups.length > 1 || (groups.length === 1 && groups[0].series !== current);
    heads.forEach((head, series) => {
      if (needsHeads && groups.some(group => group.series === series)) return;
      head.node.remove();
      heads.delete(series);
    });
    const order = groups.flatMap(({ series, tasks }) => {
      const nodes = tasks.map(task => rows.get(task.id).node);
      if (!needsHeads || !series) return nodes;
      if (!heads.has(series)) heads.set(series, buildHead(series));
      const head = heads.get(series);
      setText(head.season, `${series.single ? 'Temporada única' : `Temporada ${series.season}`}, ${plural(tasks.length, 'episodio', 'episodios')}`);
      head.button.setAttribute('aria-pressed', String(series === current));
      return [head.node, ...nodes];
    });
    order.forEach((node, index) => { if (el.tasks.children[index] !== node) el.tasks.insertBefore(node, el.tasks.children[index] || null); });
    return groups.length;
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
      arrangeQueue(data.queue);
    };
    if (isGone) Motion.reflow(el.tasks, sync); else sync();
    if (added.length) {
      notice = null;
      Motion.addRows(added);
      const last = added.at(-1);
      el.tasks.scrollTop += last.getBoundingClientRect().bottom - el.tasks.getBoundingClientRect().bottom + 12;
      // Los episodios solo llegan por la extensión: si hay uno, está instalada
      localStorage.setItem('aurion_extension_configured', 'true');
      closeTome();
      setText(el.live, `${plural(added.length, 'episodio añadido', 'episodios añadidos')} a la cola`);
    }

    arrangeQueue(data.queue);
    data.queue.forEach(task => {
      const row = rows.get(task.id);
      const info = describeTask(task);
      if (row.node.dataset.state !== info.state) row.node.dataset.state = info.state;
      setText(row.text, info.text);
      setText(row.pct, info.pct);
      const resolution = task.resolution && !['N/D', 'Auto'].includes(task.resolution) ? task.resolution : '';
      setText(row.meta, [task.audio, resolution, taskSizeText(task, info.state)].filter(Boolean).join(', '));
      paintSources(row, task, info.state);
      paintFix(row, task, info.state === 'error');
      const progress = info.state === 'done' ? 1 : info.state === 'active' ? Math.min(100, Number(task.progress) || 0) / 100 : 0;
      row.bar.style.transform = `scaleX(${progress})`;
      row.node.style.setProperty('--done', info.state === 'active' ? progress : info.state === 'error' ? 0 : 1);
      dressRow(row, task.series);
    });

    renderFails(data.queue);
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
        state: 'running', main: `${Math.round(summary.progress)} %${summary.left === null ? '' : `, ${window.AnimeTime.textOf(summary.left)}`}`,
        sub: `${summary.done} de ${plural(summary.total, 'episodio', 'episodios')}`
          + (summary.speed > 0 ? `, ${summary.speed.toLocaleString('es', { maximumFractionDigits: 1 })} MB/s` : '')
          + (summary.failed ? `, ${summary.failed} con fallo` : ''),
        go: ['Cancelar', 'cancel']
      };
    } else if (!summary.total) {
      view = { state: 'idle', main: 'Cola vacía', sub: 'Abre el tomo y elige un sitio para añadir episodios', go: ['Abrir el tomo', 'tome'] };
    } else if (!summary.pending) {
      view = { state: 'done', main: summary.total === 1 ? 'Episodio guardado' : `${summary.total} episodios guardados`, sub: 'Ya están en tu estantería', go: ['Vaciar cola', 'clear'], alt: latestEpisode() ? ['Ver carpeta', 'reveal'] : null };
    } else if (summary.failed) {
      view = { state: 'error', main: summary.failed === 1 ? 'Ha fallado 1' : `Han fallado ${summary.failed}`, sub: failedNames(data.queue), go: ['Ver por qué', 'fails'], alt: [`Reintentar ${summary.pending}`, 'start'] };
    } else {
      view = { state: 'ready', main: plural(summary.pending, 'episodio listo', 'episodios listos'), sub: `${sizeText(summary.bytes) ? `${summary.estimated ? 'unos ' : ''}${sizeText(summary.bytes)}` : 'Tamaño por confirmar'}${summary.series > 1 ? `, de ${summary.series} series` : ''}`, go: ['Descargar', 'start', 'Espacio'] };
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

  /** "Ep 7 y 12", o cuántos son si no caben. */
  function failedNames(queue) {
    const numbers = queue.filter(Failures.isFailed).map(task => Library.parseTaskTitle(task.title).episode).filter(number => number !== null);
    if (!numbers.length || numbers.length > 6) return 'Míralos en la cola';
    return `${numbers.length === 1 ? 'Episodio' : 'Episodios'} ${Failures.listOf(numbers.map(String))}`;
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
    window.playSynth?.('drop');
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
    const list = Library.families(Library.arrangeShelf(groups, { sort: shelfSort, activeKey }));
    const fragment = document.createDocumentFragment();
    const fresh = [];

    const buildSet = group => {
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
        front.append(make('span', 'an-front-name', [...group.label][0])); // el nombre entero va en la balda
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

      set.append(row);
      return set;
    };

    // Cada anime tiene su propia balda; dentro, un separador de papel abre cada temporada
    list.forEach(family => {
      const shelf = make('div', 'an-family');
      const books = make('div', 'an-family-row');
      family.groups.forEach(group => {
        if (family.groups.length > 1) {
          const mark = make('span', 'an-mark');
          mark.append(make('b', '', `T${group.season}`));
          mark.title = `${group.label}, temporada ${group.season}`;
          books.append(mark);
        }
        books.append(buildSet(group));
      });
      const name = make('p', 'an-set-name', family.title);
      name.title = family.groups.map(group => group.label).join('\n');
      shelf.append(books, name);
      fragment.append(shelf);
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
    const families = el.board.querySelectorAll('.an-family').length;
    const marks = el.board.querySelectorAll('.an-mark').length;
    // Primero se junta todo; si no basta, los lomos se afinan y el número sale al señalarlos.
    // Entre un anime y otro siempre queda hueco, y cada temporada conserva su separador
    const widthWith = (front, { gap, pad, mark }, seam) =>
      (room - sets.length * front - (families - 1) * gap - families * pad * 2 - marks * mark) / Math.max(1, spines) - seam;
    let space = { gap: 30, pad: 14, mark: 40 };
    let seam = 2;
    let width = widthWith(cover, space, seam);
    if (width < 33) { space = { gap: 20, pad: 10, mark: 34 }; width = widthWith(cover, space, seam); }
    const isPacked = width < 15;
    if (isPacked) { space = { gap: 16, pad: 7, mark: 30 }; seam = 1; width = widthWith(cover * 0.7, space, seam); }
    const spine = Math.max(7, Math.min(33, Math.floor(width * 10) / 10));
    el.board.style.setProperty('--sw', `${spine}px`);
    el.board.style.setProperty('--seam', `${seam}px`);
    el.board.style.setProperty('--set-gap', `${space.gap}px`);
    el.board.style.setProperty('--pad', `${space.pad}px`);
    el.board.style.setProperty('--mark', `${space.mark}px`);
    el.board.classList.toggle('is-tight', !isPacked && spine < 25);
    el.board.classList.toggle('is-packed', isPacked);
    window.Glide.fade(el.board);
  }

  const fitSpine = () => window.PanelKit?.fitSpine(el.spineTitle);

  function resumeSeries(group, front) {
    const cover = Library.coverFor(group.title);
    const item = { title: group.title, image: cover?.image || '', meta: cover?.meta || '', color: cover?.color || '' };
    applySeries({ ...item, season: group.season }, coverRect(front)); // lo siguiente se guarda junto a lo que ya hay
  }

  const coverRect = node => node.querySelector('img')?.getBoundingClientRect() || null;

  /** Con teclado (`isInstant`) el cambio es inmediato; con ratón, la portada viaja a la caja. */
  /** Por dónde empieza la temporada puesta, en las series numeradas de corrido. */
  function firstEpisode() {
    const { series, season } = window.modeStates.anime;
    return series?.volumes?.find(volume => volume.season === season)?.first || 0;
  }

  function applySeries(item, rect, isInstant) {
    window.playSynth?.('chord');
    if (item.image) Library.remember(item.title, item);
    flight = isInstant ? { isInstant } : rect && item.image ? { rect, src: item.image } : null;
    chosenTitle = item.title;
    window.AnimeModule.selectMedia(item);
    flush();
    // La serie que ya estaba puesta no se vuelve a pintar, pero elegirla también la hace sonar
    if (chosenTitle) Music.load({ title: item.title, cover: item.image, scene: el.scene, isChosen: true, from: firstEpisode() });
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
  const scenesOf = title => Library.detailsFor(title).then(({ id }) => Scenes.ask(id, snapshot().season));

  /** Pone en el tomo los sitios que buscan `title`: una lengüeta cada uno, y la cartela que los explica. */
  function fillSites(host, title) {
    const info = make('p', 'an-sites-info');
    const where = make('b');
    const what = make('span');
    info.append(where, what);
    const note = make('div', 'an-tome-note');
    const big = el.tomeCover.querySelector('.an-leaf i');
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
      setText(where, portal ? (isDown ? `${portal.title} no responde` : portal.title) : '¿Dónde lo buscas?');
      setText(what, portal ? (isDown ? 'Está caído, prueba con otro sitio' : portal.about) : `Buscará «${name}» en tu navegador`);
      what.title = name;
      // El color del sitio corre desde su lengüeta hasta la página
      [note, big].forEach(node => {
        node.classList.toggle('is-target', !!portal);
        if (portal) node.style.setProperty('--site', isDown ? 'oklch(.5 .01 60)' : portal.tone);
      });
      if (portal) Scenes.turn(portalData.anime.indexOf(portal));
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
    note.append(info, names);
    host.replaceChildren(list, note);
    markSites();
    checkSites();

    Scenes.open([...el.spread.querySelectorAll('.an-leaf i')], activeArt, scenesOf(title));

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
    window.playSynth?.('chord');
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

  const otherWays = () => (el.sites.querySelector('.an-tome-note .an-seg:not([hidden])') ? 'otra web o el otro título' : 'con otra web');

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
    if (!isInstant) window.playSynth?.('origami');
    const opener = tomeOpener;
    const returnsFocus = restoreFocus && isTomeKeyed;
    tomeOpener = null;
    hideTip();
    closeAsk();
    setBehindTome(false);
    Motion.closeTome({ ...tomeParts(), isInstant: isInstant || returnsFocus, onDone: () => {
      if (tomeOpener) return; // se ha vuelto a abrir durante el cierre
      el.spread.hidden = true;
      Scenes.close();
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
    pages: [...el.tome.querySelectorAll('.an-flip')], shots: [...el.tome.querySelectorAll('.an-leaf i')],
    extras: [el.tomeClose, el.sites.querySelector('.an-tome-note')], tabs: [...el.sites.querySelectorAll('.an-portal')]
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
    if (answer === 'back') window.playSynth?.('origami');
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
    if (next) window.DiscordCard.close({ isSilent: true });
    if (next === el.sheet.inert) window.playSynth?.(next ? 'sweep' : 'origami');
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

  function goToEntry(index, isNew) {
    search.focus = index;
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
      el.resultsFilter.hidden = el.resultsSort.hidden = true;
      if (search.status !== 'loading') {
        el.resultsAnimes.hidden = true;
        el.fan.replaceChildren(); el.pick.replaceChildren(); search.list = [];
      }
      return;
    }

    search.list = visibleResults();
    renderAnimes();
    renderFilters();
    const total = search.list.length;
    const name = isBySeason() ? search.groups[search.group].title : `«${search.query}»`;
    setText(el.resultsCount, isBySeason() ? name : `${plural(total, 'resultado', 'resultados')} para ${name}`);

    const cards = search.list.map(resultCard);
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
    window.Glide.reveal(el.resultsAnimes, el.resultsAnimes.children[search.group]);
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
      image.loading = 'lazy';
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
    card.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse' && !window.Glide.isMoving(el.fan)) focusCard(index); });
    card.addEventListener('click', () => { focusCard(index); choose(index); });
    return card;
  }

  /** Las portadas se solapan como cajas en una cubeta; la enfocada aparta a las siguientes. */
  function layoutFan(isInstant) {
    const cards = [...el.fan.children];
    if (!cards.length) return;
    fanSpots = [];
    if (isNarrow()) {
      el.fan.classList.remove('is-long', 'is-wall');
      cards.forEach(card => { card.style.transform = ''; card.style.width = ''; });
      return;
    }
    const style = getComputedStyle(el.fan);
    const [top, right, bottom, left] = ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(style[`padding${side}`]));
    const height = el.fan.clientHeight - top - bottom;
    const width = el.fan.clientWidth - left - right;
    el.fan.classList.toggle('is-wall', isTall());
    if (isTall()) { layoutWall(cards, width, height); return; }
    const card = Math.min(height * 0.7, width / (width < 940 ? 2.8 : 2.2));
    const inView = Math.min(cards.length, CARDS_IN_VIEW);
    const step = inView > 1 ? Math.min(card + 14, (width - card) / (inView - 1)) : 0;
    const isPacked = step < card;
    // La última, al estar girada, ocupa menos: ese hueco se reparte entre las demás
    const last = search.focus === cards.length - 1 ? card : card * 0.72;
    const fair = inView > 2 ? Math.min(card + 14, (width - card - last) / (inView - 2)) : step;
    // Antes de enseñar solo una rendija de cada portada, la fila se desliza
    const strip = Math.max(fair, card * 0.36);
    setLong(cards.length > inView || (inView > 1 && isPacked && strip > fair + 1));
    el.fan.classList.toggle('is-instant', !!isInstant);
    cards.forEach((node, index) => {
      node.style.width = `${card}px`;
      const x = isPacked ? index * strip + (index > search.focus ? card - strip : 0) : index * step;
      // Casi de frente la elegida; el resto, giradas enseñando el canto de las páginas
      const isFocus = index === search.focus;
      fanSpots.push({ at: x, size: card, axis: 'x' });
      const turn = isFocus ? 9 : isPacked ? 32 : 17;
      node.style.transform = `translate3d(${x}px, 0, ${isFocus ? 0 : -30}px) rotateY(${turn}deg)`;
    });
    if (isInstant) { void el.fan.offsetWidth; el.fan.classList.remove('is-instant'); }
  }

  /** Hay más portadas de las que caben: la zona se desliza y difumina el lado por el que quedan. */
  function setLong(isLong) {
    if (!isLong) el.fan.scrollTo(0, 0);
    el.fan.classList.toggle('is-long', isLong);
    window.Glide.fade(el.fan);
  }

  /** Trae a la vista la portada elegida con el teclado, con un poco de las de al lado. */
  function bringCard(index, isInstant) {
    const spot = fanSpots[index];
    if (isNarrow()) el.fan.children[index]?.scrollIntoView({ block: 'nearest' });
    if (!spot || !el.fan.classList.contains('is-long')) return;
    const at = spot.axis === 'x' ? 'scrollLeft' : 'scrollTop';
    const room = spot.axis === 'x' ? el.fan.clientWidth : el.fan.clientHeight;
    const peek = Math.min(90, (room - spot.size) / 2);
    const target = Math.max(spot.at + spot.size + peek - room, Math.min(el.fan[at], spot.at - peek));
    if (isInstant) el.fan[at] = target;
    else if (Math.abs(target - el.fan[at]) > 1) {
      isByKey = true;
      window.Glide.to(el.fan, spot.axis, target);
    }
  }

  /** Encajada en vertical sobra alto: las portadas se ven enteras, en las filas que las hagan más grandes. */
  function layoutWall(cards, width, height) {
    const gap = 20;
    const put = (node, x, y, size, index) => {
      fanSpots.push({ at: y, size: size / 0.707, axis: 'y' });
      node.style.width = `${size}px`;
      node.style.transform = `translate3d(${x}px, ${y}px, ${index === search.focus ? 26 : 0}px)`;
    };
    const inView = cards.slice(0, CARDS_IN_VIEW);
    setLong(cards.length > inView.length);
    // Tres: la primera en grande y las otras dos apiladas al lado
    if (cards.length === 3) {
      const small = Math.min((width - gap - gap * 0.707) / 3, (height - gap) / 2 * 0.707);
      const big = small * 2 + gap * 0.707;
      cards.forEach((node, index) => put(node, index ? big + gap : 0, index === 2 ? small / 0.707 + gap : 0, index ? small : big, index));
      setSlack(height - big / 0.707);
      return;
    }
    const fits = inView.map((_card, i) => {
      const columns = i + 1;
      const lines = Math.ceil(inView.length / columns);
      return { columns, size: Math.min((width - gap * (columns - 1)) / columns, ((height - gap * (lines - 1)) / lines) * 0.707) };
    });
    const { columns, size } = fits.reduce((best, fit) => (fit.size > best.size ? fit : best));
    cards.forEach((node, index) => {
      const x = (index % columns) * (size + gap);
      const y = Math.floor(index / columns) * (size / 0.707 + gap);
      put(node, x, y, size, index);
    });
    const lines = Math.ceil(inView.length / columns);
    setSlack(cards.length > inView.length ? 0 : height - lines * (size / 0.707 + gap) + gap);
  }

  /** Alto que no llenan las portadas: la ficha sube para quedar justo debajo de ellas. */
  function setSlack(value) { el.fan.parentElement.style.setProperty('--slack', `${Math.max(0, value)}px`); }

  function focusCard(index, force, viaKeyboard) {
    if (!search.list.length) { el.pick.replaceChildren(); return; }
    const next = Math.max(0, Math.min(index, search.list.length - 1));
    if (next === search.focus && !force) return;
    if (!force) window.playTick?.(next);
    search.focus = next;
    [...el.fan.children].forEach((card, i) => card.setAttribute('aria-selected', String(i === next)));
    el.q.setAttribute('aria-activedescendant', `an-card-${next}`);
    if (!force) layoutFan(viaKeyboard);
    Scenery.show(artUrl(search.list[next].item), force ? 260 : 120);
    if (force || viaKeyboard) bringCard(next, force);
    renderPick();
  }

  /** Episodios de esa entrega que ya están en la carpeta. */
  const ownedEpisodes = item => Library.ownedOf(groups, item);

  function renderPick() {
    const entry = search.list[search.focus];
    if (!entry) { el.pick.replaceChildren(); return; }
    const { item, airing, score } = entry;
    const { episodes } = item;
    const owned = ownedEpisodes(item);

    const text = make('div', 'an-pick-text');
    text.append(make('h2', '', item.title));
    const facts = [
      item.alt_title && item.alt_title !== item.title ? item.alt_title : '',
      [item.label, item.year, episodes ? plural(episodes, 'episodio', 'episodios') : '', airing, score ? `nota ${score.toLocaleString('es', { minimumFractionDigits: 1 })}` : ''].filter(Boolean).join(', '),
      owned ? `Tienes ${plural(owned, 'episodio', 'episodios')} en disco` : ''
    ].filter(Boolean);
    facts.forEach(fact => text.append(make('p', '', fact)));

    const actions = make('div', 'an-pick-actions');
    const button = make('button', 'an-btn an-btn-solid', 'Elegir esta serie');
    button.addEventListener('click', () => choose(search.focus));
    actions.append(button);
    el.pick.replaceChildren(text, actions);
  }

  function choose(index, viaKeyboard) {
    const entry = search.list[index];
    if (!entry) return;
    const isSame = window.modeStates.anime.title === entry.item.title;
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
      focusCard((search.focus + move + search.list.length) % search.list.length, false, true);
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
    fails: () => { const [first] = failedTasks(); if (first) reveal(first.id); },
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
    window.playTick?.(season + delta - 1);
    window.setStepperValue('cfg-season', 0, delta);
    window.AnimeQueue.follow(window.modeStates.anime);
    notify('queue');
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
    if (document.querySelector('.modal-backdrop.active, body.settings-open, .ext-modal-overlay.active')) return;
    if (event.key === '/') {
      if (!event.target.closest?.('input, textarea')) { event.preventDefault(); closePop(); closePages({ isInstant: true }); closeTome({ isInstant: true }); el.q.focus(); }
      return;
    }
    if (!el.pop.hidden) { window.playSynth?.('origami'); closePop(true); }
    else if (!el.ask.hidden) closeAsk('back');
    else if (tomeOpener) closeTome({ restoreFocus: true });
    else if (Discover.isOpen()) Discover.close({ restoreFocus: true });
    else if (Calendar.isOpen()) Calendar.close({ restoreFocus: true });
    else if (Saga.isOpen()) Saga.close(true);
    else if (isSearching()) { window.playSynth?.('origami'); closeResults(); el.q.focus(); }
    else if (window.DiscordCard.isOpen()) window.DiscordCard.close({ restoreFocus: true });
    else if (!el.sheet.inert) toggleOptions(false, true);
    else window.AnimeGuide.stop();
  }

  // ---------------------------------------------------------------- arranque
  const hostOf = portal => new URL(portal.url).hostname.replace(/^www\d*\./, '');

  /** Un sitio es una lengüeta que asoma del tomo: sale un poco al señalarla y del todo al pulsarla. */
  function portalItem(portal, onOpen) {
    const item = make('li', portal.isWatchOnly ? 'is-watch-only' : '');
    const button = make('button', 'an-portal');
    button.dataset.site = portal.id;
    item.style.setProperty('--site', portal.tone); // en el botón se perdería: GSAP limpia sus estilos
    button.setAttribute('aria-label', `${portal.title}, ${hostOf(portal)}. ${portal.about}`);
    const logo = make('span', 'an-portal-logo', portal.icon ? '' : portal.mark || portal.title[0]);
    if (portal.icon) {
      const image = make('img');
      image.alt = '';
      image.src = portal.icon;
      logo.append(image);
    }
    const label = make('span', 'an-portal-label');
    label.append(make('span', 'an-portal-name', portal.title), make('small', '', portal.note));
    button.append(logo, label);
    button.addEventListener('click', () => {
      if (button.classList.contains('is-down')) return;
      window.playSynth?.('pop');
      Motion.pullTab(button, el.tomeCover.querySelector('.an-leaf i'));
      onOpen();
    });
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
      tasks: $('an-tasks'), fails: $('an-fails'), queueCount: $('an-queue-count'), clear: $('an-clear'), sites: $('an-sites'), ext: $('an-ext'),
      sheet: $('an-options'), cover: $('an-cover'), open: $('an-open'), diskText: $('an-disk-text'), diskFill: $('an-disk-fill'),
      shelf: $('an-shelf'), shelfCount: $('an-shelf-count'), shelfTools: $('an-shelf-tools'), shelfSort: $('an-shelf-sort'), board: $('an-board'),
      results: $('an-results'), resultsCount: $('an-results-count'), resultsFilter: $('an-results-filter'), resultsSort: $('an-results-sort'), resultsAnimes: $('an-results-animes'), fan: $('an-fan'), pick: $('an-pick'),
      pop: $('an-pop')
    });

    el.stage.querySelectorAll('[data-an-cfg]').forEach(seg => {
      const key = seg.dataset.anCfg;
      fillSegment(seg, CONFIG_CHOICES[key], '', value => pickConfig(key, value));
      [...seg.children].forEach(button => Options.dress(key, button));
    });
    fillSegment(el.shelfSort, [['recent', 'Recientes'], ['title', 'Título'], ['size', 'Tamaño']], shelfSort, value => { shelfSort = value; notify('refilter'); notify('shelf'); });
    fillSegment(el.resultsSort, [['seasons', 'Por temporadas'], ['match', 'Relevancia'], ['score', 'Nota']], search.sort, value => { search.sort = value; goToEntry(0, true); });
    // Arrastrar o elegir con el ratón no quita el teclado del buscador
    el.results.addEventListener('mousedown', event => event.preventDefault());
    // Al parar, y salvo que se vaya con las flechas, manda otra vez la portada que ha quedado bajo el ratón
    el.fan.addEventListener('glideend', () => {
      if (isByKey) { isByKey = false; return; }
      const under = [...el.fan.children].findIndex(card => card.matches(':hover'));
      if (under >= 0) focusCard(under);
    });
    Motion.bindTilt(el.scene, el.box);
    Scenery.init($('an-scenery'));
    Music.init();

    window.addEventListener('focus', refreshLibrary);
    document.addEventListener('visibilitychange', refreshLibrary);

    el.q.addEventListener('input', onQuery);
    el.q.addEventListener('keydown', onSearchKey);
    el.qClear.addEventListener('click', () => { closeResults(); el.q.focus(); });

    [el.go, el.goAlt].forEach(button => button.addEventListener('click', event => {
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

    el.watch.addEventListener('click', event => { openTome(el.watch, event.detail === 0); });
    el.seasons.addEventListener('click', event => { Saga.open(el.seasons, event.detail === 0); });
    Saga.init({
      stage: () => el.stage,
      title: () => snapshot().title,
      season: () => snapshot().season,
      owned: ownedEpisodes,
      showArt: item => Scenery.show(artUrl(item), 160),
      choose: (item, rect, viaKeyboard) => { applySeries(item, rect, viaKeyboard); if (viaKeyboard) el.go.focus(); },
      beforeOpen: () => { closePop(); closeTome({ isInstant: true }); toggleOptions(false); if (isSearching()) closeResults(); el.stage.scrollTop = 0; },
      afterClose: () => Scenery.show(activeArt, 120)
    });
    const pageHooks = {
      setPage, choose: chooseFromPage, onData: dressDoor,
      titles: async () => { if (!groups) await loadLibrary(); return ownedTitles(); },
      beforeOpen: () => { closePop(); closePages({ isInstant: true }); closeTome({ isInstant: true }); Saga.close(); toggleOptions(false); if (isSearching()) closeResults(); el.stage.scrollTop = 0; },
      openDiscover: viaKeyboard => Discover.open($('an-door-discover'), viaKeyboard),
      openCalendar: viaKeyboard => Calendar.open($('an-door-calendar'), viaKeyboard)
    };
    window.DiscordCard.init({ beforeOpen: () => { closePop(); toggleOptions(false); } });
    Discover.init(pageHooks);
    Calendar.init(pageHooks);
    [['an-door-discover', Discover], ['an-door-calendar', Calendar]].forEach(([id, page]) => $(id).addEventListener('click', event => {
      page.open($(id), event.detail === 0);
    }));
    window.addEventListener('focus', Calendar.renderDoor);
    $('an-door-waiting').addEventListener('click', () => { window.playSynth?.('click'); window.ExtensionBridgeModule.resume(); });
    // Las escenas se piden al acercarse: así ya están cuando el tomo se abre
    el.sceneHit.addEventListener('pointerenter', () => { const { title } = snapshot(); if (title) scenesOf(title); });
    el.sceneHit.addEventListener('click', event => { openTome(el.sceneHit, event.detail === 0); });
    el.tomeClose.addEventListener('click', event => closeTome({ restoreFocus: event.detail === 0 }));
    el.spreadBack.addEventListener('click', () => closeTome());
    el.askSetup.addEventListener('click', () => closeAsk('setup'));
    el.askSkip.addEventListener('click', () => closeAsk('skip'));
    $('an-ask-have').addEventListener('click', () => closeAsk('have'));
    el.ask.addEventListener('click', event => { if (event.target === el.ask) closeAsk('back'); });
    el.optionsToggle.addEventListener('click', () => toggleOptions(undefined));
    $('an-options-close').addEventListener('click', () => toggleOptions(false, true));

    el.board.addEventListener('pointerleave', () => { if (!isSearching()) Scenery.show(activeArt, 260); });
    el.board.addEventListener('scroll', closePop, { passive: true });

    // Tras un clic de ratón se suelta el foco: ESPACIO y TAB conservan sus atajos globales
    el.stage.addEventListener('click', event => {
      const active = document.activeElement;
      if (event.detail > 0 && active !== el.q && active?.matches?.('button, [type="checkbox"]')) active.blur();
      if (!el.pop.hidden && !event.target.closest('.an-pop, .an-spine, .an-front')) closePop();
    });
    document.addEventListener('keydown', onGlobalKey);

    new ResizeObserver(fitShelf).observe(el.board);
    new ResizeObserver(fitSpine).observe(el.spineTitle);
    document.fonts?.ready.then(fitSpine);
    new ResizeObserver(() => { if (isSearching()) layoutFan(true); }).observe(el.fan);
    window.addEventListener('focus', armTip); // al volver del navegador se cuenta desde cero
    el.art.addEventListener('error', () => { el.art.hidden = true; el.blank.hidden = false; });

    isBound = true;
    notify('all');
    // Si el puente con Python no responde, la sección se muestra igualmente
    setTimeout(() => { if (!isReady) { isReady = true; notify('all'); } }, 2500);
  }

  return { init, notify, ownsKey, showTome, showHome, reveal, retry, finishBatch };
})();
