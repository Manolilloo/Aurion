/**
 * Aurion - Listas de YouTube
 *
 * La línea se parte en un tramo por vídeo, cada uno tan largo como lo que dura. Lo que se quita
 * se queda en un hilo; al descargar, cada tramo se llena por su cuenta.
 */
window.YouTubeList = (function () {
  const Kit = window.YouTubeKit;
  const { $, make, call, clock, span, count, QUALITIES, art, picture, note } = Kit;
  const Line = window.YouTubeLine;
  const Downloads = window.YouTubeDownloads;
  const MAX = 500;
  const SPREAD = 7;

  /** Lista abierta: { view, key, item, details, on: [bool], quality, isAudio } */
  let entry = null;
  let hot = -1;
  let deckAt = -1;
  let total = 1;
  const cards = new Map();   // portada por índice, solo las que se ven

  const prefs = () => window.modeStates.youtube;
  const videos = () => entry.details?.videos || [];
  const job = () => (entry ? Downloads.find(entry.key) : null);
  const chosen = () => entry.on.reduce((sum, on) => sum + on, 0);
  const rowOf = i => $('yt-rows').children[i];

  function create(item) {
    return { view: 'list', key: `list:${item.id}`, item, details: null, on: [], isAudio: prefs().format === 'audio', quality: Kit.indexOf(prefs().res) };
  }

  async function show(next) {
    entry = next;
    hot = deckAt = -1;
    cards.clear();
    $('yt-deck').replaceChildren();
    $('yt-rows').replaceChildren();
    $('yt-lq').value = '';
    $('yt-list-title').textContent = next.details?.title || next.item.title || 'Abriendo la lista';
    $('yt-list-text').textContent = next.item.uploader || '';
    drawFormat();
    if (next.details) return draw();
    Line.split([]);
    refresh();
    Line.search(true);
    const details = await call('get_playlist_details', next.item.id);
    if (entry !== next) return;
    Line.search(false);
    if (details.error) { $('yt-rows').replaceChildren(note(details.error, 'Reintentar', () => show(next))); return; }
    next.details = details;
    next.on = details.videos.map(() => true);
    if (window.YouTubeSection.isAt(next)) draw();
  }

  function draw() {
    const list = videos();
    $('yt-list-title').textContent = entry.details.title;
    total = list.reduce((sum, video) => sum + (video.seconds || 60), 0) || 1;
    Line.split(list.map((video, i) => ({ f: (video.seconds || 60) / total, on: entry.on[i] })));
    $('yt-rows').replaceChildren(...list.map(row));
    if (!list.length) $('yt-rows').append(note('Esta lista está vacía o sus vídeos son privados.'));
    else fan(0);
    sync();
    onJob(job(), true);
    window.YouTubeSection.aim();
    const first = list[0];
    if (first) window.YouTubeSection.tint(entry, art.small(first.id), art.big(first.id));
  }

  function row(video, i) {
    const button = make('button', 'yt-row');
    const cover = picture([art.small(video.id)]);
    cover.loading = 'lazy';
    button.style.setProperty('--n', Math.min(i, 16));
    button.append(make('b', '', i + 1), cover, make('span', '', video.title), make('time', '', video.live ? 'Directo' : video.duration || ''));
    button.addEventListener('click', () => toggle(i));
    button.addEventListener('pointerenter', () => heat(i));
    button.addEventListener('pointerleave', () => heat(-1));
    button.addEventListener('focus', () => heat(i));
    return button;
  }

  function toggle(i) {
    if (job()) return;
    entry.on[i] = !entry.on[i];
    window.playSynth?.(entry.on[i] ? 'on' : 'off');
    sync();
  }

  /** Lleva la selección a la línea, a las filas y a los textos. */
  function sync() {
    videos().forEach((video, i) => {
      const button = rowOf(i), on = entry.on[i];
      if (button.getAttribute('aria-pressed') === String(on)) return;
      button.setAttribute('aria-pressed', String(on));
      Line.part(i, { on });
    });
    refresh();
  }

  const visible = () => videos().map((_, i) => i).filter(i => !rowOf(i).hidden);

  function refresh() {
    const view = $('yt-list'), go = $('yt-list-go'), mine = job();
    const n = chosen(), whole = videos().length;
    window.YouTubeSection.paintFolder(0);
    if (whole) {
      const time = videos().reduce((sum, video, i) => sum + (entry.on[i] ? video.seconds || 0 : 0), 0);
      const bold = make('b', '', `${n} de ${count(whole, 'vídeo', 'vídeos')}`), long = make('b', '', span(time));
      $('yt-list-text').replaceChildren(entry.details.uploader ? `${entry.details.uploader}. ` : '', bold, time ? ', ' : '', time ? long : '');
      const seen = visible(), any = seen.some(i => entry.on[i]);
      $('yt-all').textContent = seen.length === whole ? (any ? 'Quitar todos' : 'Marcar todos') : any ? 'Quitar estos' : 'Marcar estos';
    }
    $('yt-list-tools').inert = !whole || !!mine;
    const failed = mine && !mine.isRunning ? mine.parts.filter(part => part.state === 'error').length : 0;
    $('yt-list-again').textContent = failed && !mine.error ? `Reintentar ${failed}` : mine?.error ? 'Volver' : 'Otra selección';
    if (Downloads.paintBar(view, mine)) return;
    go.classList.remove('is-stop');
    go.disabled = !n;
    go.textContent = !whole ? 'Descargar' : n ? `Descargar ${n}` : 'Nada elegido';
  }

  function drawFormat() {
    const box = $('yt-list-qualities');
    document.querySelectorAll('#yt-list-format button').forEach(button => button.setAttribute('aria-pressed', String((button.dataset.format === 'audio') === entry.isAudio)));
    if (entry.isAudio) box.replaceChildren(make('b', 'yt-only', 'MP3'), make('p', '', '320 kbps, con la portada dentro'));
    else {
      Kit.drawQualities(box, {
        current: entry.quality,
        canPick: () => true,
        tell: () => 'El vídeo que no la tenga baja en la mejor que haya',
        onPick: i => { entry.quality = i; prefs().res = String(QUALITIES[i][0]); window.YouTubeSection.save(); window.YouTubeSection.aim(); }
      });
    }
  }

  /** Baraja de portadas: sale delante la que se señala. Solo existen las que se ven. */
  function fan(at) {
    const list = videos(), n = list.length;
    if (!n || at === deckAt) return;
    deckAt = at;
    const wanted = new Map();
    for (let o = Math.min(SPREAD, n) - 1; o >= 0; o--) wanted.set((at + o) % n, o);
    for (const [i, node] of cards) {
      if (wanted.has(i)) continue;
      cards.delete(i);
      node.classList.add('is-gone');
      setTimeout(() => node.remove(), 450);
    }
    for (const [i, o] of wanted) {
      let node = cards.get(i);
      if (!node) {
        node = picture([art.big(list[i].id), art.small(list[i].id)], 'is-gone');
        node.style.setProperty('--o', SPREAD);
        cards.set(i, node);
        $('yt-deck').append(node);
        void node.offsetWidth;
        node.classList.remove('is-gone');
      }
      node.style.setProperty('--o', o);
      node.style.zIndex = 20 - o;
    }
  }

  function heat(i, isFromLine) {
    if (i === hot) return;
    rowOf(hot)?.classList.remove('is-hot');
    if (hot >= 0) Line.part(hot, { up: false });
    hot = i;
    if (i < 0) return;
    fan(i);
    Line.part(i, { up: true });
    rowOf(i)?.classList.add('is-hot');
    if (isFromLine) rowOf(i)?.scrollIntoView({ block: 'nearest', behavior: Kit.calm.matches ? 'auto' : 'smooth' });
  }

  function filter() {
    const text = $('yt-lq').value.trim().toLocaleLowerCase('es');
    videos().forEach((video, i) => { rowOf(i).hidden = !!text && !video.title.toLocaleLowerCase('es').includes(text); });
    refresh();
  }

  /* ---------------------------------------------------------------- descarga */
  async function go() {
    const mine = job();
    if (mine?.isRunning) return Downloads.cancel();
    if (mine && !mine.error) return Downloads.reveal();
    if (mine) Downloads.dismiss();
    const target = entry, folder = await window.YouTubeSection.folder();
    if (!folder || entry !== target || !target.details) return;
    const picked = videos().map((video, index) => ({ video, index })).filter(({ index }) => target.on[index]);
    if (!picked.length) return;
    if (picked.length > MAX) return window.YouTubeSection.say(`Como mucho ${MAX} vídeos de una vez. Has elegido ${picked.length}.`);
    const quality = String(QUALITIES[target.quality][0]), started = Date.now();
    window.playSynth?.('chord');
    const problem = await Downloads.start({
      key: target.key, title: target.details.title, weights: picked.map(({ video }) => video.seconds || 60),
      open: () => window.YouTubeSection.openList(target.item, null, target),
      tasks: picked.map(({ video, index }, n) => ({
        id: `task_pl_${started}_${n}`, index, title: video.title + (target.isAudio ? ' [MP3]' : ''), url: video.url, pageUrl: video.url,
        status: 'En cola', resolution: target.isAudio ? 'MP3' : `${quality}p`, bytes: 0, progress: 0, speed: '0 KB/s'
      })),
      config: {
        dir: folder, is_youtube: true, is_playlist: true, playlist_title: target.details.title, create_playlist_subfolder: true,
        is_audio_only: target.isAudio, quality, title: target.details.title, open_folder: prefs().openFolder
      }
    });
    if (problem) window.YouTubeSection.say(problem);
  }

  /** «Otra selección», o solo los que han fallado. */
  function again() {
    const mine = job();
    if (!mine) return;
    const failed = new Set(mine.parts.filter(part => part.state === 'error').map(part => part.index));
    if (failed.size && !mine.error) entry.on = entry.on.map((_, i) => failed.has(i));
    Downloads.dismiss();
  }

  const STATES = { start: 'Preparando', merge: 'Uniendo', convert: 'A MP3', cut: 'Recortando', done: 'Guardado', cancelled: 'Cancelado', error: 'Ha fallado' };

  function onJob(mine) {
    if (!entry?.details) return;
    if (!mine) {
      videos().forEach((video, i) => {
        const button = rowOf(i);
        delete button.dataset.state;
        button.title = '';
        button.lastElementChild.textContent = video.duration || '';
        Line.part(i, { p: 0 });
      });
      sync();
      return;
    }
    for (const part of mine.parts) {
      const button = rowOf(part.index);
      if (part.state === 'wait' || !button) continue;
      button.dataset.state = part.state;
      button.title = part.message || '';
      button.lastElementChild.textContent = part.state === 'download' ? `${Math.floor(part.percent)} %` : STATES[part.state] || '';
      if (part.state === 'error') button.children[2].dataset.why = part.message;
      Line.part(part.index, { p: part.state === 'error' ? 0 : part.percent / 100 });
    }
    refresh();
    if (!mine.isRunning && !mine.error) { Line.swell(620); Line.pulse({ u: .2, v: 1.3, big: true }); }
  }

  const line = () => ({ h: 20 + entry.quality * 1.5, split: videos().length ? 1 : 0, busy: job() ? 1 : 0, p: 0 });

  function init() {
    const rail = $('yt-rail-list');
    const at = event => { const box = rail.getBoundingClientRect(); return Line.partAt((event.clientX - box.left) / box.width); };
    rail.addEventListener('pointermove', event => heat(at(event), true));
    rail.addEventListener('pointerleave', () => heat(-1));
    rail.addEventListener('click', event => { const i = at(event); if (i >= 0) toggle(i); });
    $('yt-all').addEventListener('click', () => {
      const seen = visible(), next = !seen.some(i => entry.on[i]);
      seen.forEach(i => { entry.on[i] = next; });
      sync();
    });
    $('yt-invert').addEventListener('click', () => { visible().forEach(i => { entry.on[i] = !entry.on[i]; }); sync(); });
    $('yt-lq').addEventListener('input', filter);
    $('yt-list-go').addEventListener('click', go);
    $('yt-list-again').addEventListener('click', again);
    document.querySelectorAll('#yt-list-format button').forEach(button => button.addEventListener('click', () => {
      entry.isAudio = button.dataset.format === 'audio';
      prefs().format = button.dataset.format;
      window.YouTubeSection.save();
      window.playSynth?.('click');
      drawFormat();
    }));
  }

  return { init, create, show, line, onJob, refresh };
})();
