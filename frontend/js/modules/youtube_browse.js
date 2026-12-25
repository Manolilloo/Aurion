/**
 * Aurion - Buscar en YouTube: inicio, resultados y canales
 */
window.YouTubeBrowse = (function () {
  const { $, make, icon, call, clock, count, people, art, fitting, picture, preview, note } = window.YouTubeKit;
  const Line = window.YouTubeLine;
  const PAGE = 12;
  const CHANNEL_PAGE = 24;
  const LINK = /^(?:https?:\/\/|(?:www\.|m\.|music\.)?youtu(?:be\.com|\.be)\/)\S+$/i;
  const SEEN_KEY = 'aurion_yt_seen';

  let kind = 'video';
  let results = { query: '', kind: '', items: [], more: false };
  let turn = 0;
  let typing = 0;
  let recent = [];
  let channel = null;

  /* ---------------------------------------------------------------- tarjetas */
  const lengthOf = item => item.seconds || 0;

  function videoCard(item, i, isBig) {
    const card = make('button', `yt-card${isBig ? ' is-big' : ''}`);
    const frame = make('span', 'yt-pic');
    frame.append(picture(isBig ? [art.big(item.id), art.small(item.id)] : [fitting(item.thumbnail) || art.small(item.id), art.small(item.id)]));
    const length = make('span', 'yt-len');
    length.append(make('i'), make('span', '', item.live ? 'En directo' : item.duration || (item.seconds ? clock(item.seconds) : '')));
    const facts = [item.uploader, people(item.views, 'visualizaciones'), item.published].filter(Boolean).join(', ');
    card.append(frame, length, make('b', 'yt-name', item.title), make('span', 'yt-by', facts));
    card.dataset.seconds = lengthOf(item);
    preview(card, frame, item.id);
    // El color del vídeo se pide al acercarse: al pulsar ya está
    card.addEventListener('pointerenter', () => window.YouTubeSection.tone(item.id), { once: true });
    card.addEventListener('click', () => window.YouTubeSection.openVideo(item, frame));
    return card;
  }

  function listCard(item, i, isBig) {
    const card = make('button', `yt-card is-stack${isBig ? ' is-big' : ''}`);
    const frame = make('span', 'yt-pic');
    const cover = (isBig ? item.thumbnail : fitting(item.thumbnail)) || '';
    frame.append(picture([cover]), ...[1, 2].map(depth => {
      const sheet = make('u');
      sheet.style.setProperty('--s', depth);
      sheet.style.backgroundImage = `url("${cover.replace(/["\\]/g, '')}")`;
      return sheet;
    }));
    const length = make('span', 'yt-len is-parts');
    length.append(...Array.from({ length: Math.max(1, Math.min(36, item.item_count || 1)) }, () => make('i')), make('span', '', item.item_count ? count(item.item_count, 'vídeo', 'vídeos') : 'Lista'));
    card.append(frame, length, make('b', 'yt-name', item.title), make('span', 'yt-by', item.uploader));
    card.addEventListener('click', () => window.YouTubeSection.openList(item, frame));
    return card;
  }

  // Las tarjetas lejos de la vista sueltan su imagen: cada una lleva varias capas en la tarjeta gráfica
  const nearby = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) target.classList.toggle('is-far', !isIntersecting);
  }, { rootMargin: '500px' });

  /** Añade tarjetas a una rejilla. El hueco de «más» ocupa la última celda y también carga al llegar a él. */
  function fill(grid, items, { from = 0, hasBig, more, loadMore }) {
    if (!from) {
      for (const card of grid.children) nearby.unobserve(card);
      grid.replaceChildren();
    }
    else grid.querySelector('.yt-more')?.remove();
    grid.append(...items.slice(from).map((item, n) => {
      const i = from + n, isBig = hasBig && !i;
      const card = (item.is_playlist ? listCard : videoCard)(item, i, isBig);
      card.style.setProperty('--n', Math.min(n, 14));
      nearby.observe(card);
      if (!isBig) card.style.setProperty('--tilt', `${[7, 3, -3, -7][(hasBig ? (i < 3 ? i + 1 : i < 5 ? i - 1 : i - 5) : i) % 4]}deg`);
      return card;
    }));
    // Una transmisión de diez horas no deja a las demás sin barra
    const all = items.map(lengthOf).filter(Boolean).sort((a, b) => a - b);
    const longest = Math.min(all.at(-1) || 1, (all[all.length >> 1] || 1) * 5);
    for (const card of grid.querySelectorAll('.yt-card[data-seconds]')) card.style.setProperty('--d', Math.min(1, card.dataset.seconds / longest));
    if (more) {
      const button = make('button', 'yt-more', 'Más vídeos');
      button.addEventListener('click', loadMore);
      grid.append(button);
      new IntersectionObserver(([entry], observer) => {
        if (!button.isConnected) return observer.disconnect();
        if (entry.isIntersecting && grid.parentElement.scrollTop > 40) { observer.disconnect(); loadMore(); }
      }, { root: grid.parentElement }).observe(button);
    }
  }

  const waiting = grid => { const button = grid.querySelector('.yt-more'); if (button) { button.disabled = true; button.textContent = 'Cargando'; } };

  /* ---------------------------------------------------------------- búsqueda */
  async function search() {
    clearTimeout(typing);
    const field = $('yt-q'), query = field.value.trim();
    if (!query) return;
    const mine = ++turn, isLink = LINK.test(query);
    if (!isLink && results.query === query && results.kind === kind && results.items.length) {
      if (window.YouTubeSection.view() !== 'results') window.YouTubeSection.openResults();
      return;
    }
    if (!isLink) window.YouTubeSection.openResults();
    const grid = $('yt-grid');
    grid.replaceChildren();
    grid.setAttribute('aria-busy', 'true');
    results = { query, kind, items: [], more: false };
    Line.search(true);
    const answer = await call('search_youtube', query, kind, 0, PAGE);
    if (mine !== turn) return;
    Line.search(false);
    grid.removeAttribute('aria-busy');
    if (answer.open) {
      field.value = '';
      if (answer.open === 'video') window.YouTubeSection.openVideo({ id: answer.id, title: '' });
      else if (answer.open === 'playlist') window.YouTubeSection.openList({ id: answer.id, title: '' });
      else window.YouTubeSection.openChannel({ url: answer.id, title: '' });
      return;
    }
    if (window.YouTubeSection.view() !== 'results') window.YouTubeSection.openResults();
    if (answer.error) { results.query = ''; grid.append(note(answer.error, 'Reintentar', search)); return; }
    Object.assign(results, { items: answer.items, more: answer.more });
    if (!answer.items.length) { grid.append(note(`No sale ${kind === 'playlist' ? 'ninguna lista' : 'ningún vídeo'} con «${query}».`)); return; }
    remember(answer.items);
    drawResults(0);
    $('yt-live').textContent = `${answer.items.length} resultados`;
  }

  function drawResults(from) {
    fill($('yt-grid'), results.items, { from, hasBig: true, more: results.more, loadMore: moreResults });
    if (!from) $('yt-grid').parentElement.scrollTop = 0;
  }

  async function moreResults() {
    const mine = turn, from = results.items.length;
    waiting($('yt-grid'));
    const answer = await call('search_youtube', results.query, results.kind, from, PAGE);
    if (mine !== turn) return;
    const known = new Set(results.items.map(item => item.id));
    const fresh = (answer.items || []).filter(item => !known.has(item.id));
    results.items.push(...fresh);
    results.more = answer.error ? true : answer.more && fresh.length > 0;
    drawResults(from);
    if (answer.error) $('yt-grid').querySelector('.yt-more').textContent = 'No ha contestado. Reintentar';
  }

  function setKind(next) {
    kind = next;
    document.querySelectorAll('.yt-kind button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.kind === kind)));
    if (window.YouTubeSection.view() === 'results') search();
  }

  function clear() {
    clearTimeout(typing);
    turn++;
    Line.search(false);
    $('yt-q').value = '';
    results = { query: '', kind: '', items: [], more: false };
  }

  /* ------------------------------------------------------------------ inicio */
  const seen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || []; } catch { return []; } };
  /** Los vídeos que han salido en tus búsquedas dan imagen al muro del inicio. */
  function remember(items) {
    const ids = items.filter(item => !item.is_playlist).map(item => item.id);
    if (ids.length) localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...ids, ...seen()])].slice(0, 30)));
  }

  function recentCard(item, i) {
    const box = make('div', 'yt-slot');
    box.style.setProperty('--n', i);
    const main = make('button', 'yt-slot-main');
    const frame = make('span', 'yt-pic');
    frame.append(picture([art.moment(item.id, 2), art.small(item.id)]), picture([art.big(item.id), art.small(item.id)], 'yt-moment'));
    main.append(frame, make('b', '', item.title), make('span', 'yt-by', [item.label, window.YouTubeKit.size(item.bytes)].filter(Boolean).join(', ')));
    main.addEventListener('pointerenter', () => window.YouTubeSection.tone(item.id), { once: true });
    main.addEventListener('click', () => window.YouTubeSection.openVideo({ id: item.id, title: item.title }, frame));
    const play = make('button', 'yt-slot-play');
    play.setAttribute('aria-label', `Reproducir ${item.title}`);
    play.title = 'Reproducir el archivo';
    play.append(icon('play'));
    play.addEventListener('click', async () => {
      if ((await call('open_history_file', item.path, false)) !== true) refreshHome();
    });
    box.append(main, play);
    return box;
  }

  async function refreshHome() {
    const answer = await call('get_recent_youtube', 24);
    recent = Array.isArray(answer) ? answer : [];
    $('yt-lately').hidden = !recent.length;
    // La misma pieza bajada en dos calidades sale una sola vez
    const shown = [...new Map(recent.map(item => [item.id, item])).values()].slice(0, 6);
    $('yt-lately-row').replaceChildren(...shown.map(recentCard));
    window.YouTubeScreen.wall($('yt-wall'), [...new Set([...recent.map(item => item.id), ...seen()])].slice(0, 30));
  }

  /* ------------------------------------------------------------------ canal */
  async function showChannel(entry) {
    channel = entry;
    const { item } = entry;
    const known = entry.details;
    $('yt-cq').value = '';
    $('yt-ch-title').textContent = known?.title || item.title;
    $('yt-ch-text').textContent = known ? describe(known) : '';
    const avatar = known?.avatar || item.avatar;
    $('yt-coin').querySelector('img')?.remove();
    if (avatar) $('yt-coin').append(picture([avatar]));
    const grid = $('yt-ch-grid');
    if (known) return drawChannel(0);
    grid.replaceChildren();
    Line.search(true);
    const details = await call('get_channel_details', item.url, 0, CHANNEL_PAGE);
    if (channel !== entry) return;
    Line.search(false);
    if (details.error) { grid.replaceChildren(note(details.error, 'Reintentar', () => showChannel(entry))); return; }
    entry.details = details;
    if (window.YouTubeSection.isAt(entry)) {
      showChannel(entry);
      if (details.avatar) window.YouTubeSection.tint(entry, details.avatar, details.banner);
    }
  }

  const describe = details => [people(details.subscribers, 'suscriptores'), people(details.video_count, 'vídeos'), details.description].filter(Boolean).join('. ').replace(/\s+/g, ' ');

  function drawChannel(from) {
    const { details } = channel;
    const text = $('yt-cq').value.trim().toLocaleLowerCase('es');
    const items = text ? details.videos.filter(video => video.title.toLocaleLowerCase('es').includes(text)) : details.videos;
    const grid = $('yt-ch-grid');
    fill(grid, items, { from: text ? 0 : from, more: details.more, loadMore: moreChannel });
    if (!items.length) grid.prepend(note(text ? `Ninguno de los ${details.videos.length} vídeos cargados lleva «${$('yt-cq').value.trim()}».` : 'Este canal no tiene vídeos.'));
    if (text && details.more) grid.querySelector('.yt-more').textContent = 'Mirar en más vídeos';
  }

  async function moreChannel() {
    const entry = channel, { details } = entry, from = details.videos.length;
    waiting($('yt-ch-grid'));
    const answer = await call('get_channel_details', entry.item.url, from, CHANNEL_PAGE);
    if (channel !== entry) return;
    const known = new Set(details.videos.map(video => video.id));
    const fresh = (answer.videos || []).filter(video => !known.has(video.id));
    details.videos.push(...fresh);
    details.more = answer.error ? true : answer.more && fresh.length > 0;
    drawChannel(from);
    if (answer.error) $('yt-ch-grid').querySelector('.yt-more').textContent = 'No ha contestado. Reintentar';
  }

  /* -------------------------------------------------------------- conexiones */
  let ruler = null;
  /** La línea vibra justo donde se escribe. */
  function pluckAtCaret(field) {
    ruler ??= document.createElement('canvas').getContext('2d');
    const style = getComputedStyle(field), isHome = window.YouTubeSection.view() === 'home';
    ruler.font = `${style.fontWeight} 100px ${style.fontFamily}`;
    const scale = field.getBoundingClientRect().height / field.offsetHeight / window.YouTubeSection.scale();
    const width = ruler.measureText(field.value).width * scale;
    Line.pluck(Math.min(Line.rail.x + Line.rail.w - 30, Line.rail.x + width), isHome ? 520 : 200);
  }

  /** Flechas por la rejilla: se salta a la tarjeta más cercana en esa dirección. */
  function moveFocus(grid, key) {
    const items = [...grid.querySelectorAll('.yt-card, .yt-more')];
    const now = document.activeElement.getBoundingClientRect();
    const [x, y] = [now.left + now.width / 2, now.top + now.height / 2];
    const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    let best = null, least = Infinity;
    for (const item of items) {
      const box = item.getBoundingClientRect();
      const [a, b] = [box.left + box.width / 2 - x, box.top + box.height / 2 - y];
      const ahead = a * dx + b * dy, aside = Math.abs(a * dy) + Math.abs(b * dx);
      if (ahead < 12 || (dy && Math.abs(b) < box.height * .4)) continue;
      if (ahead + aside * 2 < least) { least = ahead + aside * 2; best = item; }
    }
    best?.focus();
    return !!best;
  }

  function init() {
    const field = $('yt-q');
    field.addEventListener('input', event => {
      pluckAtCaret(field);
      clearTimeout(typing);
      const text = field.value.trim();
      if (!text) return;
      const isPasted = event.inputType === 'insertFromPaste' && LINK.test(text);
      if (LINK.test(text) && !isPasted) return;   // un enlace a medio escribir no se busca
      typing = setTimeout(search, isPasted ? 0 : window.YouTubeSection.view() === 'home' ? 750 : 450);
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); search(); }
      if (event.key === 'ArrowDown' && window.YouTubeSection.view() === 'results') {
        event.preventDefault();
        $('yt-grid').querySelector('.yt-card')?.focus();
      }
    });
    for (const id of ['yt-grid', 'yt-ch-grid']) {
      $(id).addEventListener('keydown', event => {
        if (!event.key.startsWith('Arrow') || !event.target.matches('.yt-card, .yt-more')) return;
        event.preventDefault();
        if (!moveFocus($(id), event.key) && event.key === 'ArrowUp') (id === 'yt-grid' ? field : $('yt-cq')).focus();
      });
    }
    document.querySelectorAll('.yt-kind button').forEach(button => button.addEventListener('click', () => { window.playSynth?.('click'); setKind(button.dataset.kind); }));
    $('yt-cq').addEventListener('input', () => { if (channel?.details) drawChannel(0); });
  }

  return { init, search, clear, refreshHome, showChannel, get kind() { return kind; }, hasRecent: () => recent.length > 0 };
})();
