/**
 * Aurion - La pantalla de un vídeo de YouTube
 *
 * La línea es la barra del vídeo: por las puntas se recorta, con más calidad engorda y al
 * descargar se llena.
 */
window.YouTubeVideo = (function () {
  const Kit = window.YouTubeKit;
  const { $, make, call, clock, size, people, QUALITIES } = Kit;
  const Line = window.YouTubeLine;
  const Screen = window.YouTubeScreen;
  const Downloads = window.YouTubeDownloads;
  const FRAMES = 28;
  const FLIGHT_MS = 820;

  /** Vídeo abierto: { view, key, item, details, error, clip: [inicio, fin], isAudio, quality } */
  let entry = null;
  let landed = Promise.resolve();
  let frameTurn = 0;
  let placed = '';

  const prefs = () => window.modeStates.youtube;
  const length = () => entry?.details?.seconds || entry?.item.seconds || 0;
  const trackOf = height => entry?.details?.qualities.find(track => track.value === height);
  const isWhole = () => entry.clip[0] === 0 && entry.clip[1] === 1;
  const job = () => (entry ? Downloads.find(entry.key) : null);
  const isOpen = target => entry === target && window.YouTubeSection.isAt(target);

  function create(item) {
    return { view: 'video', key: `video:${item.id}`, item, details: null, error: '', clip: [0, 1], isAudio: prefs().format === 'audio', quality: Kit.indexOf(prefs().res) };
  }

  /* ------------------------------------------------------------------- ficha */
  async function show(next, from) {
    entry = next;
    entry.quality = pickable(entry.quality);
    landed = from && !Kit.calm.matches ? new Promise(resolve => setTimeout(resolve, FLIGHT_MS + 60)) : Promise.resolve();
    $('yt-frames').replaceChildren();
    showStill(next, from);
    drawInfo();
    drawFormat();
    refresh();
    if (from) requestAnimationFrame(() => fly(from));
    if (!next.details) load(next);
    else landed.then(() => { if (isOpen(next)) drawFrames(); });
  }

  async function load(target) {
    target.error = '';
    const details = await call('get_video_details', target.item.id);
    if (details.error) target.error = details.error;
    else {
      target.details = details;
      target.item = { ...target.item, ...details, views: target.item.views };
      target.quality = target === entry ? pickable(target.quality) : target.quality;
    }
    await (target === entry ? landed : null);
    if (!isOpen(target)) return;
    drawInfo();
    if (target.error) return refresh();
    drawFormat();
    drawFrames();
    refresh();
    window.YouTubeSection.aim();
  }

  /** La calidad pedida o, si el vídeo no llega, la mejor que tenga por debajo. */
  function pickable(index) {
    const tracks = entry.details?.qualities;
    if (!tracks?.length) return index;
    const heights = QUALITIES.map(([height], i) => (trackOf(height) ? i : -1)).filter(i => i >= 0);
    return heights.filter(i => i <= index).at(-1) ?? heights[0];
  }

  /** Primero la miniatura que ya estaba en pantalla; la grande entra cuando ha aterrizado. */
  async function showStill(target, from) {
    const ready = from?.querySelector('img');
    if (ready?.complete && ready.naturalWidth > 120) Screen.show(ready);
    else Screen.clear();
    const [image] = await Promise.all([Screen.loadPoster(target.item.id), landed]);
    if (!isOpen(target) || !image) return;
    applyResolution();
    Screen.show(image);
    if (job()?.isRunning) Screen.assemble(job().percent / 100);
  }

  function drawInfo() {
    const { item, details, error } = entry;
    const title = $('yt-title'), text = item.title || (error ? 'No se puede abrir' : 'Abriendo el vídeo');
    if (title.getAttribute('aria-label') !== text) {
      title.dataset.size = text.length < 42 ? 'l' : text.length < 66 ? 'm' : 's';
      title.setAttribute('aria-label', text);
      title.replaceChildren(...text.split(/\s+/).flatMap((word, i) => {
        const line = make('span'), inner = make('em', '', word);
        inner.style.setProperty('--n', Math.min(i, 14));
        line.append(inner);
        return [line, ' '];
      }));
    }
    const who = $('yt-who');
    who.hidden = !item.uploader;
    who.disabled = !item.channel_url;
    who.querySelector('span').textContent = item.uploader || '';
    who.querySelector('small').textContent = people(details?.subscribers, 'suscriptores');
    const year = details?.date ? new Date(`${details.date.slice(0, 4)}-${details.date.slice(4, 6)}-${details.date.slice(6, 8)}T12:00`).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' }) : item.published;
    $('yt-facts').textContent = [length() ? clock(length()) : '', people(details?.views || item.views, 'visualizaciones'), year].filter(Boolean).join(', ');
  }

  function drawFormat() {
    const { isAudio } = entry;
    $('yt-screen').classList.toggle('is-square', isAudio);
    document.querySelectorAll('#yt-format button').forEach(button => button.setAttribute('aria-pressed', String((button.dataset.format === 'audio') === isAudio)));
    const box = $('yt-qualities');
    if (isAudio) {
      const only = make('b', 'yt-only', 'MP3');
      box.replaceChildren(only, make('p', '', '320 kbps, con la portada dentro'));
    } else {
      Kit.drawQualities(box, {
        current: entry.quality,
        canPick: height => !entry.details || !!trackOf(height),
        tell: height => { const track = trackOf(height); return track ? [`${track.width} × ${track.height}`, track.fps && `${track.fps} fps`, size(track.bytes)].filter(Boolean).join(', ') : ''; },
        onPick: i => {
          entry.quality = i;
          prefs().res = String(QUALITIES[i][0]);
          window.YouTubeSection.save();
          applyResolution();
          Screen.sharpen();
          refresh();
          window.YouTubeSection.aim();
        }
      });
    }
    box.classList.toggle('is-waiting', !entry.details && !entry.error);
    applyResolution();
  }

  const applyResolution = () => Screen.resolution(entry.isAudio ? 1280 : trackOf(QUALITIES[entry.quality][0])?.width || QUALITIES[entry.quality][0] * 16 / 9);

  function setFormat(isAudio) {
    entry.isAudio = isAudio;
    prefs().format = isAudio ? 'audio' : 'video';
    window.YouTubeSection.save();
    drawFormat();
    Screen.sharpen();
    refresh();
    window.YouTubeSection.aim();
  }

  const bytes = () => {
    const share = entry.clip[1] - entry.clip[0];
    return share * (entry.isAudio ? entry.details?.audio_bytes : trackOf(QUALITIES[entry.quality][0])?.bytes) || 0;
  };

  /** Botón, estado y espacio. Con descarga en marcha manda ella. */
  function refresh() {
    if (!entry) return;
    const view = $('yt-video'), go = $('yt-video-go'), state = view.querySelector('.yt-state');
    const mine = job();
    view.classList.toggle('is-broken', !mine && !!entry.error);
    $('yt-video-again').textContent = mine?.error ? 'Volver' : 'Otra versión';
    window.YouTubeSection.paintFolder(bytes());
    if (Downloads.paintBar(view, mine)) {
      if (mine.isRunning) Screen.assemble(mine.percent / 100);
      return;
    }
    const isLive = !!entry.details?.live;
    go.classList.remove('is-stop');
    go.disabled = isLive;
    state.textContent = entry.error || (isLive ? 'Es un directo: se podrá descargar cuando termine.' : '');
    view.classList.toggle('is-broken', !!state.textContent);
    if (entry.error) { go.textContent = 'Reintentar'; return; }
    go.replaceChildren(isWhole() ? 'Descargar' : 'Descargar recorte', make('small', '', size(bytes())));
  }

  /** La miniatura pulsada vuela hasta la pantalla. */
  function fly(from) {
    const screen = $('yt-screen'), stage = window.YouTubeSection.stage(), box = window.YouTubeSection.boxOf(from);
    if (Kit.calm.matches || !box.width) return;
    const base = getComputedStyle(screen).transform;
    let x = 0, y = 0;
    for (let node = screen; node && node !== stage; node = node.offsetParent) { x += node.offsetLeft; y += node.offsetTop; }
    const scale = box.width / screen.offsetWidth;
    const dx = box.x - x - screen.offsetWidth * (1 - scale) / 2, dy = box.y - y - screen.offsetHeight * (1 - scale) / 2;
    screen.animate([
      { transform: `translate3d(${dx}px,${dy}px,0) scale(${scale}) rotateY(0deg)` },
      { transform: `translate3d(${dx * .3}px,${dy * .3 - 30}px,190px) scale(${scale + (1 - scale) * .75}) rotateY(-24deg)`, offset: .5 },
      { transform: base }
    ], { duration: FLIGHT_MS, easing: 'cubic-bezier(.35,.05,.15,1)' });
  }

  /* ----------------------------------------------------------------- recorte */
  /** Dónde está el fotograma de un punto del vídeo dentro de sus hojas. */
  function cell(f) {
    const board = entry.details?.storyboard;
    if (!board) return null;
    const total = Math.max(1, Math.floor(length() * board.fps)), perSheet = board.rows * board.columns;
    const n = Math.min(Math.floor(f * total), total - 1), at = n % perSheet;
    return { url: board.sheets[Math.min(board.sheets.length - 1, Math.floor(n / perSheet))], column: at % board.columns, row: Math.floor(at / board.columns), board };
  }

  /**
   * Copia un fotograma en pequeño. Poner la hoja entera de fondo dejaba hasta 28 láminas en la
   * tarjeta gráfica (más de 200 MB) para enseñar unas miniaturas.
   */
  async function drawFrame(target, at) {
    const image = await Screen.load(at.url);
    if (!image || !target.isConnected) return;
    const w = image.width / at.board.columns, h = w * at.board.height / at.board.width;
    const crop = Math.min(w, h * target.width / target.height), tall = crop * target.height / target.width;
    // En la CPU: si no, la hoja entera sube a la tarjeta gráfica y se queda allí
    target.getContext('2d', { willReadFrequently: true }).drawImage(image, at.column * w + (w - crop) / 2, at.row * h + (h - tall) / 2, crop, tall, 0, 0, target.width, target.height);
  }

  function drawFrames() {
    const strip = $('yt-frames');
    strip.replaceChildren(...(length() && entry.details?.storyboard ? Array.from({ length: FRAMES }, (_, i) => {
      const button = make('button'), picture = make('i'), small = make('canvas');
      button.tabIndex = -1;
      button.style.setProperty('--n', i);
      small.width = 192;
      small.height = 120;
      picture.append(small);
      button.append(picture);
      button.addEventListener('click', () => {
        const f = (i + .5) / FRAMES;
        cut(Math.abs(f - entry.clip[0]) < Math.abs(f - entry.clip[1]) ? 0 : 1, f);
        rest();
      });
      return button;
    }) : []));
    strip.querySelectorAll('canvas').forEach((small, i) => drawFrame(small, cell((i + .5) / FRAMES)));
    for (const id of ['yt-from', 'yt-to', 'yt-from-time', 'yt-to-time']) $(id).hidden = !length();
    dimFrames();
    placed = '';
    Line.kick();
  }

  function dimFrames() {
    [...$('yt-frames').children].forEach((node, i) => node.classList.toggle('is-out', (i + 1) / FRAMES <= entry.clip[0] || i / FRAMES >= entry.clip[1]));
  }

  /** Los fotogramas se levantan alrededor del ratón. */
  function wave(f) {
    [...$('yt-frames').children].forEach((node, i) => {
      const distance = f == null ? 9 : (i + .5) - f * FRAMES;
      node.style.setProperty('--k', Math.exp(-distance * distance / 2.6).toFixed(3));
    });
  }

  async function peek(f) {
    const at = cell(f), turn = ++frameTurn;
    if (!at) return;
    const image = await Screen.load(at.url);
    if (!image || turn !== frameTurn || job()) return;
    // La última hoja puede venir a medias: se mide con las columnas, no con su alto
    const w = image.width / at.board.columns, h = w * at.board.height / at.board.width;
    Screen.peek({ image, x: at.column * w, y: at.row * h, w, h });
  }

  const rest = () => { wave(null); if (isWhole()) { frameTurn++; Screen.settle(); } };

  /** Mueve una punta del recorte (0 inicio, 1 fin). En vídeos largos cae en segundos justos. */
  function cut(end, f, isExact) {
    const total = length();
    if (!total || job()) return;
    const step = isExact ? .1 : total > 120 ? 1 : .1, least = Math.min(1, Math.max(.5, total * .002)) / total;
    let at = f <= 0 ? 0 : f >= 1 ? 1 : Math.min(1, Math.round(f * total / step) * step / total);
    at = end ? Math.max(Math.min(1, entry.clip[0] + least), at) : Math.min(Math.max(0, entry.clip[1] - least), at);
    if (entry.clip[end] === at) return;
    const mark = Math.round(at * 28);
    if (mark !== Math.round(entry.clip[end] * 28)) window.playTick?.(mark);
    entry.clip[end] = at;
    Line.set({ a: entry.clip[0], b: entry.clip[1] });
    peek(end ? Math.min(.9999, at) : at);
    dimFrames();
    refresh();
  }

  /** Las asas y los tiempos siguen a las puntas de la línea en cada fotograma. */
  function follow(line, goal, rail) {
    if (!entry || !length()) return;
    const key = [line.a.toFixed(5), line.b.toFixed(5), goal.a, goal.b, rail.w].join();
    if (key === placed) return;
    placed = key;
    const gap = (line.b - line.a) * rail.w, near = gap < 86, apart = Math.max(0, (32 - gap) / 2);   // juntas, las asas se hacen sitio
    [[line.a, goal.a, 'yt-from', near ? -34 : 0, -apart], [line.b, goal.b, 'yt-to', near ? 34 : 0, apart]].forEach(([at, target, id, push, aside]) => {
      const x = at * rail.w, field = $(`${id}-time`), knob = $(id), moment = target * length();
      knob.style.transform = `translateX(${x + aside}px)`;
      field.style.transform = `translateX(${x + push}px)`;
      if (document.activeElement !== field) field.value = clock(moment, true);
      knob.setAttribute('aria-valuenow', Math.round(moment));
      knob.setAttribute('aria-valuemax', Math.round(length()));
      knob.setAttribute('aria-valuetext', clock(moment, true));
    });
  }

  /* ---------------------------------------------------------------- descarga */
  const stamp = f => { const s = Math.round(f * length() * 10) / 10; return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`; };

  async function go() {
    const mine = job();
    if (mine?.isRunning) return Downloads.cancel();
    if (mine && !mine.error) return Downloads.reveal();
    if (entry.error) {
      entry.error = '';
      drawFormat();
      refresh();
      return load(entry);
    }
    if (mine) Downloads.dismiss();
    const target = entry, folder = await window.YouTubeSection.folder();
    if (!folder || entry !== target) return;
    const { item, clip, isAudio } = target, url = `https://www.youtube.com/watch?v=${item.id}`;
    const quality = String(QUALITIES[target.quality][0]), isClip = !isWhole();
    const title = item.title || 'Vídeo de YouTube';
    window.playSynth?.('chord');
    const problem = await Downloads.start({
      key: target.key, title, weights: [1], open: () => window.YouTubeSection.openVideo(target.item, null, target),
      tasks: [{
        id: `task_yt_${Date.now()}`, index: 0, url, pageUrl: url, status: 'En cola', bytes: 0, progress: 0, speed: '0 KB/s',
        title: title + (isAudio ? ' [MP3]' : isClip ? ' [CLIP]' : ''), resolution: isAudio ? 'MP3' : `${quality}p`
      }],
      config: {
        dir: folder, is_youtube: true, is_audio_only: isAudio, quality, title, open_folder: prefs().openFolder,
        clip_start: isClip ? stamp(clip[0]) : '', clip_end: isClip && clip[1] < 1 ? stamp(clip[1]) : ''
      }
    });
    if (problem) window.YouTubeSection.say(problem);
  }

  async function saveCover() {
    const button = $('yt-cover'), label = button.querySelector('span'), target = entry;
    const folder = await window.YouTubeSection.folder();
    if (!folder) return;
    button.disabled = true;
    const answer = await call('save_yt_thumbnail', target.item.id, target.item.title || 'Vídeo de YouTube', folder);
    button.disabled = false;
    label.textContent = answer?.path ? `Guardada a ${answer.width} × ${answer.height}` : 'No se ha podido guardar';
    if (answer?.path) window.playSynth?.('finish');
    setTimeout(() => { label.textContent = 'Guardar portada'; }, 2600);
  }

  /** Lo que la línea enseña en esta pantalla. */
  function line() {
    const mine = job();
    return {
      h: entry.isAudio ? Kit.thickness(5) : Kit.thickness(entry.quality), a: entry.clip[0], b: entry.clip[1], coil: entry.isAudio ? 1 : 0,
      busy: mine?.isRunning ? 1 : 0, p: mine ? mine.percent / 100 : 0
    };
  }

  function onJob(mine) {
    refresh();
    if (!mine) { Screen.sharpen(); Line.pluck(Line.rail.x + Line.rail.w / 2, 900); }
    else if (!mine.isRunning) {
      Screen.sharpen();
      if (!mine.error) { Line.swell(620); Line.pulse({ u: .2, v: 1.3, big: true }); }
    }
  }

  /** Al volver a la sección puede haber acabado lo que se estaba bajando. */
  function wake() {
    refresh();
    if (!job()?.isRunning) Screen.sharpen();
  }

  function init() {
    Screen.initScreen($('yt-screen'));
    const rail = $('yt-rail-video');
    const at = event => { const box = rail.getBoundingClientRect(); return (event.clientX - box.left) / box.width; };
    rail.addEventListener('pointermove', event => wave(at(event)));
    rail.addEventListener('pointerleave', () => { if (!rail.querySelector('.is-held')) wave(null); });
    ['yt-from', 'yt-to'].forEach((id, end) => {
      const knob = $(id), field = $(`${id}-time`);
      let shift = 0;
      knob.addEventListener('pointerdown', event => {
        if (event.button) return;
        knob.setPointerCapture(event.pointerId);
        knob.classList.add('is-held');
        shift = entry.clip[end] - at(event);   // el asa no salta al cogerla por un lado
      });
      knob.addEventListener('pointermove', event => {
        if (!knob.classList.contains('is-held')) return;
        cut(end, at(event) + shift);
        wave(entry.clip[end]);
      });
      const drop = () => { if (knob.classList.contains('is-held')) { knob.classList.remove('is-held'); rest(); } };
      knob.addEventListener('pointerup', drop);
      knob.addEventListener('lostpointercapture', drop);
      knob.addEventListener('keydown', event => {
        const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
        if (!way) return;
        event.preventDefault();
        cut(end, entry.clip[end] + way * (event.shiftKey ? 10 : 1) / length());
        if (isWhole()) rest();
      });
      field.addEventListener('focus', () => field.select());
      field.addEventListener('blur', () => {
        const value = Kit.seconds(field.value);
        if (value != null) cut(end, value / length(), true);
        placed = '';
        Line.kick();
        rest();
      });
      field.addEventListener('keydown', event => {
        if (event.key === 'Escape') { field.value = ''; event.stopPropagation(); }
        if (event.key === 'Enter' || event.key === 'Escape') field.blur();
      });
    });
    document.querySelectorAll('#yt-format button').forEach(button => button.addEventListener('click', () => { window.playSynth?.('click'); setFormat(button.dataset.format === 'audio'); }));
    $('yt-cover').addEventListener('click', saveCover);
    $('yt-video-go').addEventListener('click', go);
    $('yt-video-again').addEventListener('click', () => Downloads.dismiss());
    $('yt-who').addEventListener('click', () => window.YouTubeSection.openChannel({ url: entry.item.channel_url, title: entry.item.uploader }));
  }

  return { init, create, show, line, follow, onJob, refresh, wake, clipOf: () => entry?.clip.join() };
})();
