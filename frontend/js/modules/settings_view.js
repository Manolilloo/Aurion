/**
 * Aurion - Ajustes: el panel
 * Cinco lomos que se corren como puertas. El movimiento entre ellos es CSS (settings.css);
 * aquí se decide cuál está abierto y se hace que cada ajuste enseñe lo que cambia.
 */
window.SettingsView = (function () {
  const $ = id => document.getElementById(id);
  const Settings = window.SettingsModule;
  const SPEEDS = ['1M', '2M', '3M', '5M', '8M', '10M', '15M', '25M', '50M', '100M', '0'];
  const SECTIONS = { anime: 'Anime', youtube: 'YouTube' };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const isCalm = () => calm.matches || document.body.classList.contains('perf-mode-active');
  const OUT = 'cubic-bezier(.2, .9, .2, 1)';

  let panel, doors, spines, active = 0, isOpen = false, closing = 0, flow = null;

  /* ---------------------------------------------------------------- los lomos */
  function show(index, { focus = false, isSilent = false } = {}) {
    const next = Math.max(0, Math.min(doors.length - 1, index));
    if (next !== active && !isSilent) window.playSynth?.('origami');
    active = next;
    doors.forEach((door, i) => {
      door.classList.toggle('is-left', i <= active);
      door.classList.toggle('is-active', i === active);
      door.querySelector('.st-page').inert = i !== active;
      spines[i].setAttribute('aria-selected', String(i === active));
      spines[i].tabIndex = i === active ? 0 : -1;
    });
    if (focus) spines[active].focus();
    const page = doors[active].id;
    if (page === 'st-folders') paintFolders();
    if (page === 'st-app') paintEngines();
    if (page === 'st-look') paintArt();
    if (page === 'st-downloads') playConflict();
    hold();
  }

  /** Lo que se mueve sin parar solo lo hace mientras se ve. */
  function hold() {
    const runs = isOpen && !isCalm() && doors[active].id === 'st-downloads';
    panel.classList.toggle('is-flowing', runs);
    if (flow) runs ? flow.play() : flow.pause();
  }

  function open() {
    if (isOpen) return;
    clearTimeout(closing);
    isOpen = true;
    window.playSynth?.('chord');
    tint();
    paint();
    panel.hidden = false;
    void panel.offsetWidth;   // para que los lomos entren desde fuera
    panel.classList.add('is-open');
    document.body.classList.add('settings-open');
    $('win-settings').setAttribute('aria-expanded', 'true');
    stages().forEach(stage => { stage.inert = true; });
    show(active, { focus: true, isSilent: true });
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    window.playSynth?.('origami');
    askReset(false);
    panel.classList.remove('is-open');
    document.body.classList.remove('settings-open');
    $('win-settings').setAttribute('aria-expanded', 'false');
    stages().forEach(stage => { stage.inert = false; });
    hold();
    $('win-settings').focus({ preventScroll: true });
    closing = setTimeout(() => { panel.hidden = true; }, isCalm() ? 0 : 520);
  }

  const stages = () => [$('anime-stage'), $('yt-stage')].filter(Boolean);

  /** En YouTube los lomos llevan el color del vídeo que hay detrás; en Anime ya lo da la portada. */
  function tint() {
    const style = getComputedStyle($('yt-stage'));
    for (const name of ['--f', '--h']) panel.style.setProperty(name, style.getPropertyValue(name));
  }

  /* ----------------------------------------------------------------- pintar */
  const check = (id, value) => { $(id).checked = value; };
  const pick = (name, value) => { const input = panel.querySelector(`input[name="${name}"][value="${value}"]`); if (input) input.checked = true; };

  function paint() {
    const now = Settings.getSettings();
    check('st-tray', now.trayOnMinimize);
    check('st-discord', now.discordPresence === true);
    $('st-discord-row').hidden = !window.DiscordCard?.isReady();
    paintVolumes(now.soundVolumes);
    check('st-perf', now.performanceMode);
    check('st-auto', now.checkUpdatesOnStartup);
    pick('st-conflict', now.fileConflict);
    pick('st-lines', now.ariaConnections);
    pick('st-tone', now.accentTheme);
    pick('st-glow', now.glowIntensity);
    $('st-speed').value = Math.max(0, SPEEDS.indexOf(now.speedLimit) < 0 ? nearest(now.speedLimit) : SPEEDS.indexOf(now.speedLimit));
    paintSpeed();
    paintLines(now.ariaConnections);
    paintTiles(now);
    paintArt();
    $('st-version').textContent = window.__aurionVersion || '';
  }

  const nearest = limit => { const wanted = parseFloat(limit) || 0; return SPEEDS.reduce((best, stop, i) => (wanted && stop !== '0' && Math.abs(parseFloat(stop) - wanted) < Math.abs(parseFloat(SPEEDS[best]) - wanted) ? i : best), wanted ? 0 : SPEEDS.length - 1); };

  /* ------------------------------------------------------------- velocidad */
  function paintSpeed() {
    const index = Number($('st-speed').value), part = index / (SPEEDS.length - 1), isFree = SPEEDS[index] === '0', megas = parseFloat(SPEEDS[index]);
    const text = isFree ? 'Sin límite' : `${megas} MB/s`;
    $('st-speed-box').style.setProperty('--p', part);
    $('st-speed-number').textContent = isFree ? 'Sin límite' : megas;
    $('st-speed-unit').textContent = isFree ? '' : 'MB/s';
    $('st-speed').setAttribute('aria-valuetext', text);
    const seconds = 1024 / megas;
    $('st-speed-note').textContent = isFree
      ? 'Cada descarga usa todo lo que le den tu conexión y la web.'
      : `Un archivo de 1 GB tardará al menos ${seconds < 100 ? `${Math.round(seconds)} segundos` : `${Math.round(seconds / 60)} minutos`}.`;
    if (flow) flow.updatePlaybackRate(.35 + part * part * 5);
  }

  /* ------------------------------------------------------------ conexiones */
  function drawLines() {
    const svg = $('st-strands');
    for (let i = 0; i < 16; i++) {
      const y = 6 + i * 9.2, path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M0 ${y}C130 ${y} 150 75 262 ${69 + i * .8}`);
      path.style.setProperty('--n', i);
      svg.append(path);
    }
  }
  /** Se encienden repartidas, para que cuatro también ocupen todo el abanico. */
  function paintLines(count) {
    const step = 16 / Number(count);
    [...$('st-strands').children].forEach((path, i) => path.classList.toggle('is-on', (i + (step >> 1)) % step === 0));
  }

  /* ---------------------------------------------------------- ya lo tienes */
  const SCENES = {
    rename: {
      name: 'Episodio 1 (1)', old: [{ transform: 'none' }, { transform: 'translateX(-64%)' }],
      fresh: [{ transform: 'translate(150%, -12%) rotate(9deg)', opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'translateX(64%)', opacity: 1 }]
    },
    skip: {
      name: 'Episodio 1', old: [{ transform: 'none' }, { transform: 'none', offset: .42 }, { transform: 'translateX(-7%) rotate(-2deg)', offset: .54 }, { transform: 'none' }],
      fresh: [{ transform: 'translate(150%, -12%) rotate(9deg)', opacity: 0 }, { transform: 'translateX(96%)', opacity: 1, offset: .44 }, { transform: 'translate(170%, 26%) rotate(24deg)', opacity: 0 }]
    },
    overwrite: {
      name: 'Episodio 1', old: [{ transform: 'none', opacity: 1 }, { transform: 'none', opacity: 1, offset: .5 }, { transform: 'translateY(16%) scale(.86)', opacity: 0 }],
      fresh: [{ transform: 'translate(150%, -12%) rotate(9deg)', opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'none', opacity: 1 }]
    }
  };
  function playConflict() {
    const scene = SCENES[Settings.getSettings().fileConflict] || SCENES.rename;
    $('st-file-name').textContent = scene.name;
    const timing = { duration: isCalm() ? 0 : 900, delay: isCalm() ? 0 : 160, easing: 'cubic-bezier(.3, .8, .3, 1)', fill: 'both' };
    for (const [id, frames] of [['st-file-old', scene.old], ['st-file-new', scene.fresh]]) {
      $(id).getAnimations().forEach(animation => animation.cancel());
      $(id).animate(frames, timing);
    }
  }

  /* -------------------------------------------------------------- carpetas */
  async function paintFolders() {
    await Promise.all(Object.keys(SECTIONS).map(async key => {
      const card = $(`st-folder-${key}`), { dir, openFolder } = window.modeStates[key];
      const path = card.querySelector('.st-path');
      path.textContent = dir || 'Aún no has elegido carpeta';
      path.title = dir || '';
      card.querySelector('.st-open').disabled = !dir;
      card.querySelector('.st-change').textContent = dir ? 'Cambiar' : 'Elegir carpeta';
      card.querySelector('input').checked = openFolder !== false;
      const disk = dir ? await window.pyCall?.('get_disk_space', dir) : null;
      card.classList.toggle('has-disk', !!disk?.total_gb);
      if (!disk?.total_gb) return;
      card.querySelector('.st-disk-free').textContent = `${Math.round(disk.free_gb).toLocaleString('es')} GB`;
      card.querySelector('.st-disk-text').textContent = `libres de ${Math.round(disk.total_gb).toLocaleString('es')} en el disco ${disk.drive.replace(':', '')}. Cada cuadro, un 1\u00a0%.`;
      [...card.querySelector('.st-disk').children].forEach((cell, i) => cell.classList.toggle('is-on', i < Math.round(disk.percent_used)));
    }));
  }

  /** Cada sección ya sabe guardar su carpeta; aquí solo se les pide. */
  function keepFolder(key) {
    const { dir, format, res, openFolder } = window.modeStates[key];
    if (key === 'youtube') {
      window.pyCall?.('save_config', { youtube: { dir, format, res, open_folder: openFolder } });
      window.YouTubeSection?.refreshFolder?.();
      return;
    }
    if (window.currentMode === 'anime') {
      $('cfg-dir').value = dir;
      $('cfg-open-folder').checked = openFolder;
      window.updateDiskTelemetry?.(dir);
    }
    window.pyCall?.('save_config', { anime: { dir, open_folder: openFolder } });
    window.AnimeView?.notify?.('config');
  }

  async function changeFolder(key) {
    const state = window.modeStates[key];
    const chosen = await window.pyCall?.('select_folder', state.dir || '');
    if (typeof chosen !== 'string' || !chosen || chosen === state.dir) return;
    state.dir = chosen;
    keepFolder(key);
    paintFolders();
  }

  /* --------------------------------------------------------------- aspecto */
  function paintArt() {
    const image = document.querySelector('#an-scenery .is-on img')?.src || '';
    panel.style.setProperty('--art', image ? `url("${image}")` : 'none');
  }

  function paintTiles({ sectionsOrder, sectionsVisibility }) {
    const list = $('st-tiles');
    sectionsOrder.forEach(key => list.append($(`st-tile-${key}`)));
    const only = sectionsOrder.filter(key => sectionsVisibility[key]).length === 1;
    sectionsOrder.forEach(key => {
      const tile = $(`st-tile-${key}`), input = tile.querySelector('input');
      input.checked = sectionsVisibility[key];
      input.disabled = only && sectionsVisibility[key];
      tile.classList.toggle('is-off', !sectionsVisibility[key]);
      tile.querySelector('.st-tile-note').textContent = input.disabled ? 'Siempre queda una' : sectionsVisibility[key] ? 'A la vista' : 'Escondida';
    });
  }

  function toggleSection(key, isShown) {
    const { sectionsVisibility, sectionsOrder } = Settings.getSettings();
    const next = { ...sectionsVisibility, [key]: isShown };
    const first = sectionsOrder.find(name => next[name]);
    if (!first) return;
    Settings.saveSettings({ sectionsVisibility: next });
    paintTiles(Settings.getSettings());
    if (!next[window.currentMode]) moveTo(first);
  }

  /** Cambia la sección que hay detrás sin cerrar los ajustes. */
  const moveTo = mode => window.setAppMode(mode, true);

  /** Ha cambiado la sección de detrás (también desde la barra de arriba): el panel toma sus colores. */
  function follow() {
    if (!isOpen) return;
    tint();
    setTimeout(paintArt, 400);
  }

  function swapSections(from = null) {
    const list = $('st-tiles'), tiles = [...list.children], before = from || tiles.map(tile => tile.getBoundingClientRect().left);
    Settings.saveSettings({ sectionsOrder: Settings.getSettings().sectionsOrder.reverse() });
    paintTiles(Settings.getSettings());
    window.playSynth?.('origami');
    if (isCalm()) return;
    tiles.forEach((tile, i) => tile.animate([{ transform: `translateX(${before[i] - tile.getBoundingClientRect().left}px)` }, { transform: 'none' }], { duration: 460, easing: OUT }));
  }

  /** Se coge una sección y se lleva al otro lado; al soltarla antes de la mitad, vuelve. */
  function bindDrag(tile) {
    let start = 0, moved = 0, held = false;
    tile.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('label')) return;
      held = true; start = event.clientX; moved = 0;
      tile.setPointerCapture(event.pointerId);
      tile.classList.add('is-held');
    });
    tile.addEventListener('pointermove', event => {
      if (!held) return;
      const isFirst = tile === tile.parentNode.firstElementChild, raw = event.clientX - start;
      moved = (raw > 0) === isFirst ? raw : raw * .18;
      tile.style.transform = `translateX(${moved}px)`;
    });
    const drop = () => {
      if (!held) return;
      held = false;
      tile.classList.remove('is-held');
      const tiles = [...tile.parentNode.children], places = tiles.map(node => node.getBoundingClientRect().left);
      tile.style.transform = '';
      if (Math.abs(moved) > tile.offsetWidth * .45) swapSections(places);
      else if (moved && !isCalm()) tile.animate([{ transform: `translateX(${moved}px)` }, { transform: 'none' }], { duration: 380, easing: OUT });
    };
    tile.addEventListener('pointerup', drop);
    tile.addEventListener('pointercancel', drop);
  }

  /* ---------------------------------------------------------------- sonido */
  // El dibujo de cada mando es el de su sonido, y las barras encendidas, su volumen
  const VOLUMES = {
    all: { name: 'Todo', note: 'Manda sobre los de abajo. La música de los openings va aparte.', sample: 'chord', light: 'click', bars: 40, tall: i => .3 + .5 * Math.abs(Math.sin(i * .62) * Math.cos(i * .23)) },
    touch: { name: 'Botones', note: 'Lo que pulsas, enciendes o quitas.', sample: 'click', bars: 20, tall: i => .16 + .7 * Math.exp(-(((i - 9.5) / 3.6) ** 2)) },
    move: { name: 'Movimiento', note: 'Pasar tomos, páginas y meses.', sample: 'sweep', bars: 20, tall: i => .2 + .55 * Math.sin(Math.PI * i / 19) },
    type: { name: 'Escribir', note: 'Cada tecla en los buscadores.', sample: 'key', bars: 20, tall: i => [.62, .2, .3, .2][i % 4] },
    notice: { name: 'Avisos', note: 'Al terminar las descargas y si alguna falla.', sample: 'finish', bars: 20, tall: i => .2 + Math.floor(i / 5) * .2 }
  };
  const cards = {};
  const heard = {};    // el volumen al que se vuelve al quitar el silencio
  let volumes = {}, playedAt = 0;

  function drawVolumes() {
    for (const [key, { name, note, bars, tall }] of Object.entries(VOLUMES)) {
      const card = document.createElement('section');
      card.className = `st-vol is-${key}`;
      card.innerHTML = `<header><h3>${name}</h3><button type="button"></button></header>
        <div class="st-wave" style="--count:${bars}"><input type="range" min="0" max="100" step="5" data-own-sound aria-label="Volumen: ${name}"></div><p class="st-note">${note}</p>`;
      const wave = card.querySelector('.st-wave'), input = card.querySelector('input'), number = card.querySelector('button');
      wave.prepend(...Array.from({ length: bars }, (_, i) => {
        const bar = document.createElement('i');
        bar.style.cssText = `--n:${i};--tall:${tall(i).toFixed(3)}`;
        return bar;
      }));
      input.addEventListener('input', () => {
        paintVolumes({ ...volumes, [key]: Number(input.value) });
        window.AurionSounds.setVolumes(volumes);
        // Mientras se arrastra se va oyendo, sin atropellarse. El aviso es largo: suena al soltar
        if (key === 'notice' || performance.now() - playedAt < 170) return;
        playedAt = performance.now();
        window.playSynth?.(VOLUMES[key].light || VOLUMES[key].sample);
      });
      input.addEventListener('change', () => { Settings.saveSettings({ soundVolumes: volumes }); hear(key); });
      number.addEventListener('click', () => {
        if (volumes[key]) heard[key] = volumes[key];
        paintVolumes({ ...volumes, [key]: volumes[key] ? 0 : heard[key] || Settings.VOLUMES[key] });
        Settings.saveSettings({ soundVolumes: volumes });
        hear(key);
      });
      cards[key] = { card, input, number };
      $('st-page-hear').append(card);
    }
  }

  function paintVolumes(next) {
    volumes = next;
    for (const [key, { card, input, number }] of Object.entries(cards)) {
      const value = volumes[key], text = value ? `${value} %` : 'Silencio';
      card.style.setProperty('--p', value / 100);
      card.classList.toggle('is-quiet', key !== 'all' && !volumes.all);
      input.value = value;
      input.setAttribute('aria-valuetext', text);
      number.textContent = text;
      number.setAttribute('aria-label', `${VOLUMES[key].name}: ${text}. ${value ? 'Silenciar' : 'Volver a oírlo'}`);
      number.title = value ? 'Silenciar' : 'Volver a oírlo';
    }
  }

  /** Suena al volumen elegido y las barras dan un salto. */
  function hear(key) {
    const { sample } = VOLUMES[key];
    if (!window.playSynth?.(sample) || isCalm()) return;
    cards[key].card.querySelectorAll('.st-wave i').forEach((bar, i, all) => {
      bar.getAnimations().forEach(animation => animation.cancel());
      bar.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(1.35)', offset: .22 }, { transform: 'scaleY(1)' }],
        { duration: sample === 'finish' ? 520 : 300, delay: sample === 'finish' ? Math.floor(i / 5) * 120 : Math.abs(i - all.length / 2) * 9, easing: 'ease-out' });
    });
  }

  /* ---------------------------------------------------------------- aurion */
  async function paintEngines() {
    const found = await window.pyCall?.('check_binaries_status');
    if (!found) return;
    for (const [id, isReady] of [['st-aria', found.aria2], ['st-ffmpeg', found.ffmpeg], ['st-receiver', found.receiver]]) {
      $(id).classList.toggle('is-missing', !isReady);
      $(id).querySelector('span').textContent = isReady ? 'Listo' : id === 'st-receiver' ? 'No responde' : 'No está';
    }
    const linked = window.ExtensionSetup?.names?.() || [];
    $('st-extension-text').textContent = linked.length ? `Puesta en ${linked.join(' y ')}` : 'Manda los episodios desde el navegador';
  }

  /** Un botón que cuenta cómo le ha ido y vuelve a su sitio. */
  function report(button, text) {
    const label = button.dataset.label ||= button.textContent;
    button.textContent = text;
    clearTimeout(button.timer);
    button.timer = setTimeout(() => { button.textContent = label; button.disabled = false; }, 2600);
  }
  async function run(button, name, done) {
    window.playSynth?.('click');
    button.disabled = true;
    const answer = await window.pyCall?.(name);
    report(button, done(answer));
  }

  function askReset(isAsking) {
    $('st-reset-ask').hidden = !isAsking;
    $('st-reset').hidden = isAsking;
  }

  /* -------------------------------------------------------------- arranque */
  function bind() {
    $('win-settings').addEventListener('click', event => { event.stopPropagation(); isOpen ? close() : open(); });
    $('st-close').addEventListener('click', close);
    spines.forEach((spine, i) => {
      spine.addEventListener('click', () => show(i));
      spine.addEventListener('keydown', event => {
        const to = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: doors.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        show(to, { focus: true });
      });
    });

    $('st-speed').addEventListener('input', paintSpeed);
    $('st-speed').addEventListener('change', () => { Settings.saveSettings({ speedLimit: SPEEDS[$('st-speed').value] }); });

    const picks = {
      'st-conflict': value => { Settings.saveSettings({ fileConflict: value }); playConflict(); },
      'st-lines': value => { Settings.saveSettings({ ariaConnections: value }); paintLines(value); },
      'st-tone': value => Settings.saveSettings({ accentTheme: value }),
      'st-glow': value => Settings.saveSettings({ glowIntensity: value })
    };
    const switches = {
      'st-tray': isOn => Settings.saveSettings({ trayOnMinimize: isOn }),
      'st-discord': isOn => window.DiscordCard.share(isOn),
      'st-perf': isOn => { Settings.saveSettings({ performanceMode: isOn }); hold(); },
      'st-auto': isOn => Settings.saveSettings({ checkUpdatesOnStartup: isOn })
    };
    panel.addEventListener('change', event => {
      const { name, id, value, checked } = event.target;
      if (picks[name]) { window.playSynth?.('origami'); picks[name](value); }
      if (switches[id]) switches[id](checked);
    });

    for (const key of Object.keys(SECTIONS)) {
      const card = $(`st-folder-${key}`), tile = $(`st-tile-${key}`);
      card.querySelector('.st-change').addEventListener('click', () => { window.playSynth?.('click'); changeFolder(key); });
      card.querySelector('.st-open').addEventListener('click', async event => {
        const button = event.currentTarget;
        window.playSynth?.('click');
        if (!await window.pyCall?.('open_section_folder', key)) report(button, 'No la encuentro');
      });
      card.querySelector('input').addEventListener('change', event => {
        window.modeStates[key].openFolder = event.target.checked;
        keepFolder(key);
      });
      tile.querySelector('input').addEventListener('change', event => toggleSection(key, event.target.checked));
      bindDrag(tile);
    }
    $('st-swap').addEventListener('click', () => swapSections());

    $('st-extension').addEventListener('click', event => { close(); window.openExtensionModal?.(event); });
    $('st-log').addEventListener('click', event => run(event.currentTarget, 'open_download_diagnostics', isOpened => (isOpened ? 'Abierto' : 'No se pudo')));
    $('st-config').addEventListener('click', event => run(event.currentTarget, 'open_config_folder', isOpened => (isOpened ? 'Abierta' : 'No se pudo')));
    $('st-clean').addEventListener('click', event => run(event.currentTarget, 'clear_temp_cache', megas => (megas > 0 ? `${Math.round(megas).toLocaleString('es')} MB menos` : 'Ya estaba limpio')));
    $('st-reset').addEventListener('click', () => { window.playSynth?.('click'); askReset(true); $('st-reset-no').focus(); });
    $('st-reset-no').addEventListener('click', () => { window.playSynth?.('origami'); askReset(false); $('st-reset').focus(); });
    $('st-reset-yes').addEventListener('click', async () => {
      const isDone = await window.pyCall?.('reset_factory_config');
      if (!isDone) { report($('st-reset-yes'), 'No se pudo'); return; }
      localStorage.clear();
      sessionStorage.clear();
      location.reload();
    });
  }

  function fill(where, count, dress) {
    panel.querySelectorAll(where).forEach(box => {
      for (let i = 0; i < count; i++) {
        const piece = document.createElement('i');
        dress(piece, i);
        box.append(piece);
      }
    });
  }

  function init() {
    panel = $('settings');
    doors = [...panel.querySelectorAll('.st-door')];
    spines = doors.map(door => door.querySelector('.st-spine'));
    drawLines();
    drawVolumes();
    fill('.st-disk', 100, (cell, i) => cell.style.setProperty('--n', i));
    flow = $('st-flow').animate([{ transform: 'translateX(0)' }, { transform: 'translateX(56px)' }], { duration: 1000, iterations: Infinity });
    flow.pause();
    Settings.loadSettings();
    bind();
    show(0, { isSilent: true });
  }

  return { init, open, close, follow, isOpen: () => isOpen };
})();
