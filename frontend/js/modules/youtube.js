/**
 * Aurion - Sección de YouTube
 *
 * Reparte el sitio: qué pantalla se ve, de qué color es, por dónde se vuelve y dónde se guarda.
 * Cada pantalla vive en su archivo: youtube_browse, youtube_video y youtube_list.
 */
window.YouTubeSection = (function () {
  const Kit = window.YouTubeKit;
  const { $, call } = Kit;
  const Line = window.YouTubeLine;
  const Screen = window.YouTubeScreen;
  const Downloads = window.YouTubeDownloads;
  const Browse = window.YouTubeBrowse;
  const Video = window.YouTubeVideo;
  const List = window.YouTubeList;

  const NAV = 66;
  const HOME = { h: 27, c: .2, l: .53 };
  const DEEP = { h: 27, c: .155, l: .4 };
  const MODALS = '.modal-backdrop.active, body.settings-open, .ext-modal-overlay.active, .history-modal-overlay.active';

  let stage = null;
  let place = { view: 'home', tone: HOME };
  const trail = [];
  let size = { width: 0, height: 0, scale: 1 };
  let field = '';
  let isAwake = false;
  let isPrepared = false;
  let freeBytes = 0;

  const prefs = () => window.modeStates.youtube;
  const isActive = () => window.currentMode === 'youtube';

  /* ------------------------------------------------------------------- medidas */
  /** Caja de un elemento en las medidas de la sección, que se dibuja a escala. */
  function boxOf(node) {
    const box = node.getBoundingClientRect(), origin = stage.getBoundingClientRect(), s = size.scale;
    return { x: (box.left - origin.left) / s, y: (box.top - origin.top) / s, width: box.width / s, height: box.height / s };
  }

  function fit() {
    const w = innerWidth, h = innerHeight;
    const scale = w < 1100 || h < 700 ? Math.min(1, w / 1100, h / 700) : Math.max(1, Math.min(w / 1480, h / 840));
    size = { width: w / scale, height: h / scale, scale };
    stage.style.width = `${size.width}px`;
    stage.style.height = `${size.height}px`;
    stage.style.transform = scale === 1 ? 'none' : `scale(${scale})`;
    stage.style.setProperty('--nav', `${NAV / scale}px`);
    Line.resize(size.width, size.height, scale);
    placeSearch();
    aim(true);
  }

  /** El buscador: enorme en el inicio, pequeño sobre los resultados. Siempre apoyado en la línea. */
  function placeSearch() {
    const isHome = place.view === 'home', scale = (isHome ? Math.min(size.width * .069, 128) : 30) / 100;
    const rail = boxOf($(isHome ? 'yt-rail-home' : 'yt-rail-results'));
    const q = $('yt-q');
    q.style.width = `${(isHome ? size.width - 88 : size.width - 420) / scale}px`;
    q.style.transform = `translateY(${rail.y + rail.height / 2 - (isHome ? 4 : 5)}px) scale(${scale})`;
    q.tabIndex = ['home', 'results'].includes(place.view) ? 0 : -1;
  }

  /** Lleva la línea a donde toca y con la forma que toca. */
  function aim(isInstant = false) {
    if (!isAwake) return;
    const rail = boxOf($(`yt-rail-${place.view}`));
    const busy = Downloads.percent;
    const target = place.view === 'video' ? Video.line() : place.view === 'list' ? List.line()
      : { h: place.view === 'home' ? 17 : 9, busy: busy == null ? 0 : 1, p: busy ?? 0 };
    $('yt-rail-video').style.setProperty('--lift-by', `${target.coil ? 30 : target.h / 2 + 3}px`);
    Line.aim(place.view, { x: rail.x, y: rail.y + rail.height / 2, w: rail.width }, target, isInstant);
  }

  /* --------------------------------------------------------------------- color */
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function rgb(css) {
    pixel.fillStyle = css;
    pixel.fillRect(0, 0, 1, 1);
    return [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value / 255);
  }

  const palettes = new Map();
  /** Color de una imagen, o null si no se ha podido saber. Se pregunta una vez por imagen. */
  function toneOf(url) {
    if (!palettes.has(url)) {
      palettes.set(url, call('get_cover_palette', url).then(palette => {
        const parts = palette?.dark?.match(/[\d.]+/g)?.map(Number);
        if (!parts) { palettes.delete(url); return null; }
        return { h: parts[2], c: Math.min(.155, parts[1] * .95), l: .4 };
      }));
    }
    return palettes.get(url);
  }

  let floodTurn = 0;
  /** La sección se inunda del color nuevo desde el punto que se ha pulsado. */
  function paint(tone, { x = size.width / 2, y = size.height / 2, art = null } = {}) {
    const { h, c, l } = tone, next = `oklch(${l} ${c.toFixed(4)} ${h})`;
    Screen.backdrop($('yt-tone'), art, next);
    if (next === field) return;
    field = next;
    Screen.tint(next);
    const isHome = tone === HOME;
    Line.colour({
      line: rgb(`oklch(.95 .03 ${h})`), field: rgb(next), empty: rgb(`oklch(${l + .16} ${c * .8} ${h})`),
      tail: rgb(isHome ? `oklch(.5 .2 ${h})` : `oklch(${l + .06} ${c * 1.1} ${h})`)
    });
    const flood = $('yt-flood'), turn = ++floodTurn;
    const settle = () => { stage.style.backgroundColor = next; flood.hidden = true; };
    if (stage.style.backgroundColor === '' || Kit.calm.matches || !isAwake) { recolour(next, h); settle(); return; }
    recolour(next, h);
    const radius = Math.hypot(Math.max(x, size.width - x), Math.max(y, size.height - y)) / 250;
    flood.hidden = false;
    flood.style.backgroundColor = next;
    flood.getAnimations().forEach(animation => animation.cancel());
    flood.animate(
      [{ transform: `translate(${x - 256}px,${y - 256}px) scale(0)` }, { transform: `translate(${x - 256}px,${y - 256}px) scale(${radius})` }],
      { duration: 620, easing: 'cubic-bezier(.5,0,.15,1)', fill: 'both' }
    ).onfinish = () => { if (turn === floodTurn) settle(); };
  }

  function recolour(next, hue) {
    for (const node of [stage, $('top-nav-bar'), $('yt-guide')]) {
      node.style.setProperty('--f', next);
      node.style.setProperty('--h', hue);
    }
  }

  /** Tiñe una pantalla con el color de una imagen en cuanto se sepa. */
  async function tint(entry, url, art) {
    entry.art = art;
    entry.tone = (await toneOf(url)) || entry.tone;
    if (isAt(entry)) paint(entry.tone, { art });
  }

  /* ---------------------------------------------------------------- navegación */
  const isAt = entry => place === entry;

  function visit(next, { isBack = false, from = null } = {}) {
    if (!isBack && next !== place) { trail.push(place); if (trail.length > 40) trail.shift(); }
    place = next;
    Line.search(false);
    if (next.view !== 'list') Line.split([]);
    stage.dataset.view = next.view;
    stage.classList.remove('is-waking');
    document.querySelectorAll('.yt-view').forEach(view => { view.inert = view.dataset.view !== next.view; });
    placeSearch();
    if (next.view === 'video') Video.show(next, from);
    if (next.view === 'list') List.show(next);
    if (next.view === 'channel') Browse.showChannel(next);
    if (next.view === 'home') Browse.refreshHome();
    paintFolder(0);
    if (next.view === 'video') Video.refresh();
    Downloads.paintPill();
    aim();
  }

  /** Abre una pantalla con el color de su imagen, saliendo desde la tarjeta pulsada. */
  async function open(entry, cover, art, from) {
    const box = from ? boxOf(from) : null;
    const spot = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : {};
    entry.art = art;
    window.playSynth?.('sweep');
    visit(entry, { from });
    if (entry.tone) return paint(entry.tone, { ...spot, art });
    const known = cover ? toneOf(cover) : null;
    entry.tone = await Promise.race([known, new Promise(resolve => setTimeout(resolve, 260))]) || null;
    if (entry.tone) { if (isAt(entry)) paint(entry.tone, { ...spot, art }); return; }
    // El color tarda: se abre en rojo oscuro y cambia cuando llegue
    entry.tone = DEEP;
    if (isAt(entry)) paint(DEEP, { ...spot, art });
    const late = await known;
    if (!late) return;
    entry.tone = late;
    if (isAt(entry)) paint(late, { ...spot, art });
  }

  function openVideo(item, from, entry = Video.create(item)) {
    if (place.key === entry.key) return;
    open(entry, Kit.art.small(item.id), Kit.art.big(item.id), from);
  }
  function openList(item, from, entry = List.create(item)) {
    if (place.key === entry.key) return;
    open(entry, item.thumbnail, item.thumbnail, from);
  }
  function openChannel(item) {
    if (place.item?.url === item.url) return;
    open({ view: 'channel', key: `channel:${item.url}`, item, details: null }, null, null, null);
  }
  function openResults() {
    if (place.view === 'results') return;
    visit({ view: 'results', tone: DEEP });
    paint(DEEP, { y: Line.rail.y });
  }

  /** Lo que llega del navegador se abre encima de lo que hubiera; una descarga en marcha sigue. */
  function receive({ open: kind, id }) {
    if (!stage) return;
    window.YouTubeGuide.stop();
    if (window.SettingsView?.isOpen()) window.SettingsView.close();
    if ($('history-modal-overlay').classList.contains('active')) window.HistoryModule.closeModal();
    if ($('ext-modal-overlay').classList.contains('active')) $('ext-modal-close').click();
    if (!isActive()) window.setAppMode('youtube', true);
    if (kind === 'playlist') openList({ id, title: '' });
    else openVideo({ id, title: '' });
  }

  function back() {
    if (place.view === 'home') return;
    const next = trail.pop() || { view: 'home', tone: HOME };
    if (next.view === 'home') Browse.clear();
    window.playSynth?.('origami');
    visit(next, { isBack: true });
    paint(next.tone || DEEP, { art: next.art });
  }

  /* ------------------------------------------------------------------- carpeta */
  function save() {
    const { dir, format, res, openFolder } = prefs();
    window.pyCall('save_config', { active_mode: 'youtube', youtube: { dir, format, res, open_folder: openFolder } });
  }

  async function chooseFolder() {
    const folder = await call('select_folder', prefs().dir || '');
    if (typeof folder === 'string' && folder && folder !== prefs().dir) {
      prefs().dir = folder;
      save();
      measureDisk();
    }
    return prefs().dir || '';
  }
  /** Carpeta donde guardar; si no hay ninguna elegida, la pide. */
  const folder = async () => (prefs().dir || '').trim() || chooseFolder();

  async function measureDisk() {
    const disk = await call('get_disk_space', prefs().dir || '');
    freeBytes = disk.free_gb ? disk.free_gb * 1024 ** 3 : 0;
    document.querySelectorAll('.yt-free').forEach(node => { node.dataset.text = freeBytes ? `${Kit.size(freeBytes)} libres en ${disk.drive}` : ''; });
    place.view === 'video' ? Video.refresh() : paintFolder(0);
  }

  function paintFolder(needed) {
    const { dir, openFolder } = prefs();
    document.querySelectorAll('.yt-foot').forEach(foot => {
      const free = foot.querySelector('.yt-free'), isTight = !!needed && !!freeBytes && needed > freeBytes;
      const where = foot.querySelector('.yt-where');
      where.textContent = dir ? `Se guarda en ${dir.length > 46 ? `${dir.slice(0, 16)}…${dir.slice(-28)}` : dir}` : 'Aún no has elegido carpeta';
      where.title = dir || '';
      foot.querySelector('.yt-change').textContent = dir ? 'Cambiar' : 'Elegir carpeta';
      foot.querySelector('input').checked = openFolder !== false;
      free.classList.toggle('is-tight', isTight);
      free.textContent = isTight ? `No cabe: quedan ${Kit.size(freeBytes)}` : free.dataset.text || '';
    });
  }

  let sayTimer = 0;
  /** Aviso breve encima de la barra de abajo. */
  function say(text) {
    const box = $('yt-say');
    window.playSynth?.('drop');
    box.textContent = text;
    box.classList.add('is-on');
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => box.classList.remove('is-on'), 5200);
  }

  /* -------------------------------------------------------------------- entrar */
  function onJob(job) {
    if (!isAwake) return;
    const isMine = job ? place.key === job.key : ['video', 'list'].includes(place.view);
    if (isMine && place.view === 'video') Video.onJob(job);
    if (isMine && place.view === 'list') List.onJob(job);
    if (place.view === 'home' && job && !job.isRunning) Browse.refreshHome();
    const busy = Downloads.percent;
    if (place.view === 'video') { const { busy: on, p } = Video.line(); Line.set({ busy: on, p }); }
    else if (place.view === 'list') Line.set({ busy: List.line().busy });
    else Line.set({ busy: busy == null ? 0 : 1, p: busy ?? 0 });
  }

  function enter() {
    if (!stage) return;   // aún no hay página: init() entra al terminar
    stage.hidden = false;
    isAwake = true;
    if (!isPrepared) { isPrepared = true; window.pyCall('prepare_youtube'); }
    fit();
    Line.wake();
    if (!field) { paint(HOME); setTimeout(() => stage.classList.remove('is-waking'), 120); }
    if (place.view === 'home') { Browse.refreshHome().then(welcome); $('yt-q').focus({ preventScroll: true }); }
    measureDisk();
    if (place.view === 'video') Video.wake();
    if (place.view === 'list') List.onJob(Downloads.find(place.key));
    Downloads.paintPill();
  }

  function leave() {
    if (!isAwake) return;
    isAwake = false;
    window.YouTubeGuide.stop();
    Line.sleep();
    Screen.rest();
    stage.hidden = true;
  }

  /** La primera vez, sin carpeta ni descargas, el tutorial se ofrece solo. */
  function welcome() {
    const KEY = 'aurion_yt_tour_v1.1.8_shown';
    if (localStorage.getItem(KEY) || prefs().dir || Browse.hasRecent() || !isActive() || place.view !== 'home') return;
    if (document.querySelector(MODALS) || !$('up-edition').hidden) return;
    localStorage.setItem(KEY, 'true');
    window.YouTubeGuide.start();
  }

  /** TAB y ESPACIO actúan sobre lo que tiene el foco; en el inicio vacío, TAB cambia de sección. */
  function ownsKey(event) {
    const active = document.activeElement;
    if (!active || !(stage.contains(active) || $('yt-guide').contains(active))) return false;
    if (event.key === 'Tab') return !(active === $('yt-q') && !active.value && place.view === 'home');
    return event.code === 'Space' || event.key === ' ';
  }

  function onKey(event) {
    if (!isActive() || !['Escape', '/'].includes(event.key) || document.querySelector(MODALS)) return;
    const isTyping = event.target.matches?.('input');
    if (event.key === '/') {
      if (isTyping) return;
      event.preventDefault();
      while (!['home', 'results'].includes(place.view)) back();
      $('yt-q').focus({ preventScroll: true });
      $('yt-q').select();
      return;
    }
    if (window.YouTubeGuide.isOn()) return window.YouTubeGuide.stop();
    if (isTyping && event.target.id !== 'yt-q' && event.target.value) {
      event.target.value = '';
      event.target.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (place.view === 'home') { $('yt-q').value = ''; Browse.clear(); }
    else back();
  }

  function init() {
    stage = $('yt-stage');
    Line.init(
      $('yt-tube-back'), $('yt-tube-front'),
      (line, goal, rail) => { if (place.view === 'video') Video.follow(line, goal, rail); },
      () => stage.classList.add('is-flat')
    );
    Downloads.init(onJob);
    Browse.init();
    Video.init();
    List.init();
    window.YouTubeGuide.init();
    for (let depth = 7; depth; depth--) {
      const slab = Kit.make('u');
      slab.style.setProperty('--s', depth);
      $('yt-coin').append(slab);
    }
    document.querySelectorAll('.yt-back').forEach(button => button.addEventListener('click', back));
    document.querySelectorAll('.yt-change').forEach(button => button.addEventListener('click', chooseFolder));
    document.querySelectorAll('.yt-foot input').forEach(input => input.addEventListener('change', () => { prefs().openFolder = input.checked; save(); }));
    stage.addEventListener('pointermove', event => {
      const x = (event.clientX / innerWidth - .5) * 2, y = (event.clientY / innerHeight - .5) * 2;
      Line.point(x, y);
      if (place.view !== 'video') return;
      $('yt-screen').style.setProperty('--ry', `${(x * -7).toFixed(2)}deg`);
      $('yt-screen').style.setProperty('--rx', `${(y * -5).toFixed(2)}deg`);
    });
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', () => { if (isAwake) fit(); });
    document.fonts.ready.then(() => { if (isAwake) fit(); });
    if (isActive()) enter();
  }

  return {
    init, enter, leave, ownsKey, aim, boxOf, isAt, tint, save, folder, chooseFolder, paintFolder, say, back,
    openVideo, openList, openChannel, openResults, receive, refreshFolder: measureDisk,
    stage: () => stage, scale: () => size.scale, view: () => place.view, key: () => place.key,
    tone: id => toneOf(Kit.art.small(id))
  };
})();
window.initYoutubeModule = window.YouTubeSection.init;
window.onYouTubeLink = window.YouTubeSection.receive;
