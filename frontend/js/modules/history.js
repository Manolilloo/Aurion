/**
 * Aurion - Historial
 *
 * Una tira por serie, de la más reciente a la más antigua; la abierta enseña sus episodios. Los
 * vídeos de YouTube llevan cada uno la suya. Las funciones puras se prueban con Node.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HistoryModule = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  const LEAVE_MS = 380;
  const UNDO_MS = 6000;
  const MANY = 16; // con más episodios, los números van más juntos
  const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const ICONS = {
    play: 'M7 4.5v15l12-7.5z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    remove: 'm6 6 12 12M18 6 6 18'
  };

  const plain = text => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const videoId = url => String(url || '').match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/)([\w-]{11})(?![\w-])/)?.[1] || '';

  /** Junta los registros, que vienen del más nuevo al más antiguo. */
  function groupHistory(items, parseTitle) {
    const groups = new Map();
    (Array.isArray(items) ? items : []).forEach(item => {
      const isSeries = item.mode === 'anime';
      const { series, episode } = isSeries ? parseTitle(item.title) : { series: item.title, episode: null };
      const key = isSeries ? `anime:${plain(series)}` : `${item.mode}:${item.id}`;
      if (!groups.has(key)) {
        groups.set(key, { key, mode: item.mode, title: item.mode === 'youtube' ? series.replace(/_(?=\s)/g, ':') : series, latest: item.created_at, video: item.mode === 'youtube' ? videoId(item.source_url) : '', entries: [] });
      }
      const group = groups.get(key);
      const entry = {
        key: episode === null ? `t:${item.title}` : `e:${episode}`,
        ids: [item.id], episode, title: item.title, path: item.file_path, exists: Boolean(item.file_exists),
        resolution: item.resolution || '', bytes: item.size_bytes || 0, date: item.created_at || ''
      };
      // Un episodio descargado varias veces ocupa un solo número: el del último archivo que siga ahí
      const same = group.entries.find(other => other.key === entry.key);
      if (!same) { group.entries.push(entry); return; }
      const ids = [...same.ids, item.id];
      if (!same.exists && entry.exists) Object.assign(same, entry);
      same.ids = ids;
    });
    return [...groups.values()].map(group => {
      const newest = group.entries.find(entry => entry.exists) || group.entries[0];
      const entries = [...group.entries].sort((a, b) => (a.episode ?? Infinity) - (b.episode ?? Infinity));
      return { ...group, entries, newest: newest.key, hasFile: newest.exists, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) };
    });
  }

  /** "2026-12-24 18:42" -> { day: "ayer", time: "18:42" } */
  function whenOf(text, now = new Date()) {
    const parts = String(text || '').match(/^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/);
    if (!parts) return { day: '', time: '' };
    const [, year, month, day, hour, minute] = parts;
    const ago = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(+year, +month - 1, +day)) / 86400000);
    const name = ago === 0 ? 'hoy' : ago === 1 ? 'ayer' : `${+day} ${MONTHS[+month - 1]}${+year === now.getFullYear() ? '' : ` ${year}`}`;
    return { day: name, time: hour ? `${+hour}:${minute}` : '' };
  }

  // ---------------------------------------------------------------- pantalla
  const $ = id => document.getElementById(id);
  let data = null;             // lo que ha devuelto Python
  let groups = [];
  let openKey = '';
  let filter = 'all';
  let isAsking = false;
  let turn = 0;
  let leaveTimer = 0;
  let undoTimer = 0;
  let removed = null;          // lo último que se ha quitado, mientras se pueda deshacer
  let opener = null;
  const chosen = new Map();    // episodio elegido de cada serie
  const tones = new Map();
  const covers = new Set();    // series cuya portada ya se ha pedido

  const panel = () => $('history-modal-overlay');
  const isOpen = () => panel()?.classList.contains('active') || false;

  function rebuild() {
    const hidden = new Set(removed?.ids);
    groups = groupHistory((data?.items || []).filter(item => !hidden.has(item.id)), root.AnimeLibrary.parseTaskTitle);
  }

  async function refreshHistory() {
    const mine = ++turn;
    let next = null;
    try { next = await root.pyCall('get_download_history', 'all', ''); } catch (_) { /* se dice abajo */ }
    if (mine !== turn) return;
    data = next;
    rebuild();
    render();
  }

  // ---------------------------------------------------------------- portadas y colores
  function imageOf(group) {
    if (group.mode === 'youtube') return group.video ? `https://i.ytimg.com/vi/${group.video}/hq720.jpg` : '';
    return group.mode === 'anime' ? root.PanelKit.safeImage(root.AnimeLibrary.coverFor(group.title)?.image) : '';
  }

  function dress(group, band) {
    const Kit = root.PanelKit;
    const image = imageOf(group), art = band.querySelector('.hs-art');
    Kit.paint(band, tones.get(group.key) || Kit.toneFromName(group.title));
    if (image && !art.firstChild) {
      const picture = Object.assign(Kit.el('img'), { alt: '', loading: 'lazy' });
      const small = group.video && `https://i.ytimg.com/vi/${group.video}/mqdefault.jpg`;
      // YouTube responde con una imagen gris diminuta cuando no tiene la grande
      picture.addEventListener('load', () => { if (small && picture.naturalWidth <= 120 && picture.src !== small) picture.src = small; });
      picture.addEventListener('error', () => { if (small && picture.src !== small) picture.src = small; else picture.remove(); });
      picture.src = image;
      art.append(picture);
    }
    if (tones.has(group.key) || !image) return;
    const source = group.video ? `https://i.ytimg.com/vi/${group.video}/mqdefault.jpg` : image;
    Kit.toneOf(source, group.mode === 'anime' ? root.AnimeLibrary.coverFor(group.title)?.color : '', group.title).then(tone => {
      tones.set(group.key, tone);
      Kit.paint(band, tone);
      if (group.key === openKey) paintRail();
    });
  }

  /** Solo se busca la portada de las tiras que se ven. */
  let watcher = null;
  function watchCovers() {
    watcher?.disconnect();
    watcher = new IntersectionObserver(seen => seen.forEach(({ isIntersecting, target }) => {
      if (!isIntersecting) return;
      watcher.unobserve(target);
      const group = groups.find(each => each.key === target.dataset.key);
      if (group) findCover(group, target);
    }), { root: $('hs-list') });
    for (const band of $('hs-list').children) watcher.observe(band);
  }

  function findCover(group, band) {
    if (group.mode !== 'anime' || covers.has(group.key)) return;
    covers.add(group.key);
    root.AnimeLibrary.requestCover(group.title, () => {
      tones.delete(group.key);
      const current = band.isConnected ? band : [...$('hs-list').children].find(node => node.dataset.key === group.key);
      if (current) dress(group, current);
    });
  }

  function paintRail() {
    const group = groups.find(each => each.key === openKey);
    const tone = tones.get(openKey) || root.PanelKit.toneFromName(group?.title || 'Aurion');
    root.PanelKit.paint($('hs-rail'), tone);
    root.PanelKit.paint($('history-modal-close'), tone);
  }

  // ---------------------------------------------------------------- columna
  function paintTotals() {
    const Kit = root.PanelKit;
    const gone = (data?.items || []).filter(item => removed?.ids.includes(item.id));
    const count = (data?.stats?.total_count || 0) - gone.length;
    const bytes = (data?.stats?.total_bytes || 0) - gone.reduce((sum, item) => sum + (item.size_bytes || 0), 0);
    const [amount, unit] = Kit.sizeOf(count ? bytes : 0);
    $('hs-size').replaceChildren(amount, Kit.el('small', '', unit));
    $('hs-size').style.setProperty('--len', amount.length);
    $('hs-count').textContent = `en ${count} ${count === 1 ? 'descarga' : 'descargas'}`;
    paintClear(count);
  }

  function paintClear(count) {
    const Kit = root.PanelKit;
    const box = $('hs-clear');
    const add = (text, isMain, onClick) => {
      const button = Kit.el('button', isMain ? 'hs-soft is-main' : 'hs-soft', text);
      button.addEventListener('click', onClick);
      box.append(button);
      return button;
    };
    box.replaceChildren();
    if (!count) { isAsking = false; return; }
    if (!isAsking) {
      add('Vaciar el historial', false, () => { root.playSynth?.('click'); isAsking = true; paintClear(count); box.lastChild.focus(); });
      return;
    }
    box.append(Kit.el('p', '', 'Se borra la lista. Los archivos se quedan en su carpeta.'));
    add('Vaciar', true, async () => {
      root.playSynth?.('drop');
      isAsking = false;
      forgetRemoved();
      await root.pyCall('clear_download_history');
      refreshHistory();
    });
    add('No', false, () => { root.playSynth?.('origami'); isAsking = false; paintClear(count); box.firstChild.focus(); });
  }

  // ---------------------------------------------------------------- quitar y deshacer
  /** Hasta que se acaba el tiempo de deshacer no se borra nada. */
  function forgetRemoved() {
    clearTimeout(undoTimer);
    if (!removed) return;
    const ids = removed.ids;
    removed = null;
    $('hs-undo').replaceChildren();
    if (data) {
      const gone = data.items.filter(item => ids.includes(item.id));
      data.items = data.items.filter(item => !ids.includes(item.id));
      data.stats.total_count -= gone.length;
      data.stats.total_bytes -= gone.reduce((sum, item) => sum + (item.size_bytes || 0), 0);
    }
    ids.forEach(id => root.pyCall('delete_history_item', id));
  }

  function remove(group, entry) {
    const Kit = root.PanelKit;
    root.playSynth?.('drop');
    forgetRemoved();
    const at = group.entries.indexOf(entry), near = group.entries[at + 1] || group.entries[at - 1];
    removed = { ids: entry.ids };
    if (near) chosen.set(group.key, near.key);
    const undo = Kit.el('button', 'hs-soft is-main', 'Deshacer');
    undo.addEventListener('click', () => {
      root.playSynth?.('click');
      clearTimeout(undoTimer);
      removed = null;
      openKey = group.key;
      chosen.set(group.key, entry.key);
      $('hs-undo').replaceChildren();
      rebuild();
      render();
    });
    $('hs-undo').replaceChildren(Kit.el('span', '', 'Quitado del historial'), undo);
    undoTimer = setTimeout(forgetRemoved, UNDO_MS);
    const top = $('hs-list').scrollTop;
    rebuild();
    render();
    $('hs-list').scrollTop = top;
  }

  // ---------------------------------------------------------------- tiras
  function fillBody(group, inner) {
    const Kit = root.PanelKit;
    const now = group.entries.find(entry => entry.key === chosen.get(group.key)) || group.entries.find(entry => entry.key === group.newest);
    const numbers = Kit.el('div', 'hs-eps');
    if (group.mode === 'anime' && group.entries.some(entry => entry.episode !== null)) {
      group.entries.forEach(entry => {
        const button = Kit.el('button', entry.exists ? 'hs-ep' : 'hs-ep is-gone');
        button.append(Kit.el('b', '', entry.episode ?? 'Extra'), Kit.el('small', '', entry.resolution));
        button.setAttribute('aria-label', `${entry.episode === null ? entry.title : `Episodio ${entry.episode}`}${entry.exists ? '' : ', el archivo ya no está'}`);
        button.setAttribute('aria-pressed', entry === now);
        button.addEventListener('click', () => {
          root.playTick?.(group.entries.indexOf(entry));
          chosen.set(group.key, entry.key);
          fillBody(group, inner);
          inner.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
        });
        button.addEventListener('dblclick', () => play(group, entry, inner));
        numbers.append(button);
      });
    }
    const line = Kit.el('div', 'hs-now'), text = Kit.el('p'), actions = Kit.el('div', 'hs-acts');
    const act = (label, path, isMain, onClick) => {
      const button = Kit.el('button', isMain ? 'hs-act is-main' : 'hs-act');
      button.append(Kit.icon(path), label);
      button.addEventListener('click', onClick);
      actions.append(button);
    };
    const { day, time } = whenOf(now.date);
    const name = now.episode !== null ? `Episodio ${now.episode}` : group.mode === 'youtube' ? 'Guardado' : 'Archivo';
    const when = time ? `${day} a las ${time}` : day;
    text.append(Kit.el('b', '', now.exists ? name : 'Ya no está en su carpeta'), [now.resolution, now.bytes ? Kit.sizeOf(now.bytes).join(' ') : '', when].filter(Boolean).join(', '));
    if (now.exists) {
      act('Ver', ICONS.play, true, () => play(group, now, inner));
      act('Carpeta', ICONS.folder, false, () => play(group, now, inner, true));
    }
    act('Quitar', ICONS.remove, false, () => remove(group, now));
    line.append(text, actions);
    inner.replaceChildren(numbers, line);
  }

  async function play(group, entry, inner, inFolder = false) {
    root.playSynth?.('click');
    if (!entry.exists || await root.pyCall('open_history_file', entry.path, inFolder)) return;
    entry.exists = false; // se ha movido o borrado con el historial abierto
    fillBody(group, inner);
  }

  function openBand(group, band) {
    if (openKey === group.key) return;
    root.playSynth?.('origami');
    openKey = group.key;
    for (const other of $('hs-list').children) {
      const isThis = other === band;
      other.classList.toggle('is-open', isThis);
      other.querySelector('.hs-head').setAttribute('aria-expanded', isThis);
    }
    fillBody(group, band.querySelector('.hs-in'));
    paintRail();
    setTimeout(() => {
      const list = $('hs-list').getBoundingClientRect(), box = band.getBoundingClientRect();
      if (box.top < list.top || box.bottom > list.bottom) $('hs-list').scrollBy({ top: box.top - list.top, behavior: root.PanelKit.isCalm() ? 'auto' : 'smooth' });
    }, root.PanelKit.isCalm() ? 0 : 520);
  }

  function makeBand(group) {
    const Kit = root.PanelKit;
    const isThis = group.key === openKey;
    const band = Kit.el('article', 'hs-band');
    band.dataset.key = group.key;
    band.classList.toggle('is-yt', group.mode === 'youtube');
    band.classList.toggle('is-many', group.entries.length > MANY);
    band.classList.toggle('is-open', isThis);
    const head = Kit.el('button', 'hs-head'), name = Kit.el('h2'), sum = Kit.el('span', 'hs-sum');
    const count = group.entries.length;
    head.setAttribute('aria-expanded', isThis);
    name.append(...Kit.nameParts(group.title));
    sum.append(Kit.el('b', '', group.mode === 'youtube' ? 'Vídeo' : group.mode === 'anime' ? `${count} ${count === 1 ? 'episodio' : 'episodios'}` : 'Archivo'),
      [Kit.sizeOf(group.bytes).join(' '), whenOf(group.latest).day].filter(Boolean).join(', '));
    head.append(name, sum);
    head.addEventListener('click', () => openBand(group, band));
    const body = Kit.el('div', 'hs-body'), inner = Kit.el('div', 'hs-in');
    body.append(inner);
    band.append(Kit.el('div', 'hs-art'), head, body);
    if (isThis) fillBody(group, inner);
    dress(group, band);
    return band;
  }

  function render() {
    const Kit = root.PanelKit;
    const list = $('hs-list'), query = plain($('hs-search').value.trim());
    paintTotals();
    const shown = groups.filter(group => (filter === 'all' || group.mode === filter) && (plain(group.title).includes(query) || group.entries.some(entry => plain(entry.title).includes(query))));
    if (!shown.length) {
      const [title, text] = !data ? ['No se ha podido leer', 'Cierra el historial y vuelve a abrirlo.']
        : groups.length ? ['Nada con ese nombre', 'Prueba con otra palabra o quita el filtro.']
          : ['Aún no hay descargas', 'Lo que descargues de Anime y YouTube aparecerá aquí, ordenado por series.'];
      const note = Kit.el('p', 'hs-empty', text);
      note.prepend(Kit.el('b', '', title));
      list.replaceChildren(note);
      paintRail();
      return;
    }
    if (!shown.some(group => group.key === openKey)) openKey = (shown.find(group => group.hasFile) || shown[0]).key;
    list.replaceChildren(...shown.map(makeBand));
    watchCovers();
    paintRail();
  }

  // ---------------------------------------------------------------- abrir y cerrar
  function openModal() {
    if (!panel() || isOpen()) return;
    if (root.SettingsView?.isOpen()) root.SettingsView.close();
    clearTimeout(leaveTimer);
    opener = document.activeElement;
    root.playSynth?.('chord');
    openKey = '';
    isAsking = false;
    chosen.clear();
    covers.clear();
    $('hs-search').value = '';
    pickFilter('all');
    $('hs-list').replaceChildren();
    paintRail();
    panel().classList.remove('is-out');
    panel().classList.add('active');
    refreshHistory();
  }

  function closeModal() {
    if (!isOpen()) return;
    turn += 1;
    forgetRemoved();
    root.playSynth?.('origami');
    panel().classList.remove('active');
    if (!root.PanelKit.isCalm()) {
      panel().classList.add('is-out');
      leaveTimer = setTimeout(() => panel().classList.remove('is-out'), LEAVE_MS);
    }
    if (panel().contains(document.activeElement)) document.activeElement.blur();
    opener?.focus?.({ preventScroll: true });
    root.AnimeView?.notify?.('library'); // la estantería de Anime usa los mismos registros
  }

  function pickFilter(next) {
    filter = next;
    document.querySelectorAll('#hs-filter button').forEach(button => button.setAttribute('aria-pressed', button.dataset.filter === next));
  }

  function onKey(event) {
    // Lo que se abre encima tiene el teclado
    if (!isOpen() || root.SettingsView?.isOpen() || root.ArrivalView?.isOpen()) return;
    if (event.key === 'Tab') { event.stopImmediatePropagation(); root.PanelKit.keepFocus(panel(), event); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if ($('hs-search').value) { $('hs-search').value = ''; render(); } else closeModal();
    } else if (event.key === ' ' || event.code === 'Space') {
      event.stopImmediatePropagation(); // aquí el espacio no arranca descargas
    }
  }

  function init() {
    $('btn-history-modal').addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (isOpen()) closeModal(); else openModal();
    });
    $('history-modal-close').addEventListener('click', closeModal);
    $('hs-search').addEventListener('input', render);
    $('hs-filter').addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      root.playSynth?.('click');
      pickFilter(button.dataset.filter);
      render();
    });
    root.addEventListener('keydown', onKey, true);
  }

  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);

  return { openModal, closeModal, refreshHistory, isOpen, groupHistory, whenOf, videoId };
});
