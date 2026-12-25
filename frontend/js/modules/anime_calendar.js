/**
 * Aurion - Calendario de estrenos
 *
 * El mes entero en viñetas: cada día enseña las portadas de lo que se estrena. A la izquierda,
 * un taco de hojas con el día elegido, que se arrancan al avanzar, y todo lo que sale ese día.
 * Las horas de AniList se pasan a las de este ordenador.
 */
window.AnimeCalendar = (function () {
  const Library = window.AnimeLibrary;
  const Motion = window.AnimeMotion;
  const $ = id => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
  const pad = n => String(n).padStart(2, '0');
  const keyOf = day => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  const dayOf = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
  const plus = (key, days) => { const day = dayOf(key); day.setDate(day.getDate() + days); return keyOf(day); };
  const monthOf = key => key.slice(0, 7);
  const today = () => keyOf(new Date());
  const upper = text => text.charAt(0).toUpperCase() + text.slice(1);

  const MONTH = new Intl.DateTimeFormat('es', { month: 'long' });
  const WEEKDAY = new Intl.DateTimeFormat('es', { weekday: 'long' });
  const HOUR = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
  const SHORT = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' });
  const UNDATED = 'undated';
  const MAX_SLICES = 3;

  let host = null;
  let month = '';              // 'aaaa-mm' a la vista
  let day = '';                // 'aaaa-mm-dd' elegido, o UNDATED
  let months = new Map();      // lo leído de cada mes
  let days = new Map();        // episodios de cada día
  let request = 0;
  let dayTimer = 0;
  let confirming = null;       // fila que espera confirmación para vaciar la cola
  let opener = null;

  const isOpen = () => !$('an-calendar').hidden && !$('an-calendar').classList.contains('is-leaving');

  // ---------------------------------------------------------------- abrir y cerrar
  async function open(from, viaKeyboard) {
    if (isOpen()) return;
    opener = viaKeyboard ? from : null;
    host.beforeOpen();
    const page = $('an-calendar');
    page.classList.remove('is-leaving');
    page.hidden = false;
    host.setPage(true);
    day = today();
    month = '';
    turnTo(monthOf(day));
    showDay();
    $('ac-grid').querySelector('.is-picked')?.focus({ preventScroll: true });
  }

  function close({ restoreFocus = false, isInstant = false } = {}) {
    const page = $('an-calendar');
    if (page.hidden || page.classList.contains('is-leaving')) return;
    request += 1;
    clearTimeout(dayTimer);
    host.setPage(false);
    const finish = () => { page.hidden = true; page.classList.remove('is-leaving'); $('ac-grid').replaceChildren(); };
    if (isInstant || Motion.isReduced()) finish();
    else {
      page.classList.add('is-leaving');
      setTimeout(() => { if (page.classList.contains('is-leaving')) finish(); }, 380);
    }
    if (restoreFocus) opener?.focus({ preventScroll: true });
    opener = null;
  }

  // ---------------------------------------------------------------- el mes
  /** Día en que se estrena aquí: el de su primer episodio si se sabe la hora; si no, la fecha oficial. */
  const premiereDay = item => (item.at ? keyOf(new Date(item.at * 1000)) : item.date);

  function sortIntoDays(data) {
    const byDay = new Map();
    const at = key => { if (!byDay.has(key)) byDay.set(key, { premieres: [], mine: [] }); return byDay.get(key); };
    data.premieres.forEach(item => at(premiereDay(item)).premieres.push(item));
    data.mine.forEach(item => at(keyOf(new Date(item.at * 1000))).mine.push(item));
    byDay.forEach(entry => entry.premieres.sort((a, b) => Number(b.owned) - Number(a.owned))); // lo tuyo, delante
    return { byDay, undated: data.undated };
  }

  async function turnTo(name) {
    const way = month && name < month ? -1 : 1;
    month = name;
    confirming = null;
    const first = dayOf(`${month}-01`);
    $('ac-title').replaceChildren(make('span', '', upper(MONTH.format(first))), make('b', '', String(first.getFullYear())));
    $('ac-today').disabled = month === monthOf(today()) && day === today();
    renderGrid(way);
    if (months.has(month)) { $('an-calendar').dataset.state = 'done'; return; }
    await loadMonth();
  }

  async function loadMonth() {
    const mine = ++request;
    const name = month;
    $('an-calendar').dataset.state = 'loading';
    const [year, number] = name.split('-').map(Number);
    const data = await window.pyCall('get_calendar_month', year, number, await host.titles());
    if (data) months.set(name, sortIntoDays(data));
    if (mine !== request || !isOpen()) return;
    $('an-calendar').dataset.state = data ? 'done' : 'error';
    if (!data) return;
    fillGrid();
    if (day === UNDATED || monthOf(day) === month) renderList();
  }

  /** Las casillas del mes, todavía sin portadas. */
  function renderGrid(way) {
    const first = dayOf(`${month}-01`);
    const lead = (first.getDay() + 6) % 7; // la semana empieza en lunes
    const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const grid = $('ac-grid');
    grid.style.setProperty('--weeks', Math.ceil((lead + count) / 7));
    grid.dataset.way = way;
    grid.replaceChildren(...Array.from({ length: count }, (_, index) => {
      const key = `${month}-${pad(index + 1)}`;
      const node = make('button', 'ac-day');
      const cell = lead + index;
      node.type = 'button';
      node.dataset.day = key;
      if (!index) node.style.gridColumnStart = lead + 1;
      node.style.setProperty('--n', (cell % 7) + Math.floor(cell / 7));
      node.classList.toggle('is-past', key < today());
      node.classList.toggle('is-today', key === today());
      node.append(make('span', 'ac-art'), make('b', 'ac-num', String(index + 1)));
      if (key === today()) node.setAttribute('aria-current', 'date');
      node.addEventListener('click', () => { window.playSynth?.('click'); pickDay(key); });
      return node;
    }));
    markPicked();
    if (months.has(month)) fillGrid();
  }

  /** Portadas del día, cortadas en diagonal como las viñetas de Descubrir. */
  function slices(items) {
    const shown = items.slice(0, MAX_SLICES);
    const lean = 9;
    return shown.map((item, index) => {
      const [from, to] = [index, index + 1].map(n => n / shown.length * 100);
      const slice = make('span', 'ac-slice');
      const left = index ? [from + lean, from - lean] : [0, 0];
      const right = index < shown.length - 1 ? [to + lean, to - lean] : [100, 100];
      slice.style.clipPath = `polygon(${left[0]}% 0, ${right[0]}% 0, ${right[1]}% 100%, ${left[1]}% 100%)`;
      const image = make('img');
      image.alt = '';
      image.decoding = 'async';
      image.src = Library.thumbUrl(item.image);
      image.style.left = `${Math.max(0, from - lean)}%`;
      image.style.width = `${Math.min(100, to + lean) - Math.max(0, from - lean)}%`;
      slice.append(image);
      return slice;
    });
  }

  function fillGrid() {
    const { byDay, undated } = months.get(month);
    $('ac-grid').querySelectorAll('.ac-day').forEach(node => {
      const entry = byDay.get(node.dataset.day) || { premieres: [], mine: [] };
      const { premieres, mine } = entry;
      node.classList.toggle('has-art', premieres.length > 0);
      node.querySelector('.ac-art').replaceChildren(...slices(premieres));
      node.querySelectorAll('.ac-more, .ac-mine').forEach(old => old.remove());
      if (premieres.length > MAX_SLICES) node.append(make('span', 'ac-more', `+${premieres.length - MAX_SLICES}`));
      if (mine.length || premieres.some(item => item.owned)) node.append(make('i', 'ac-mine'));
      node.setAttribute('aria-label', [
        `${WEEKDAY.format(dayOf(node.dataset.day))} ${dayOf(node.dataset.day).getDate()}`,
        premieres.length ? plural(premieres.length, 'estreno', 'estrenos') : 'sin estrenos',
        mine.length ? `${plural(mine.length, 'episodio', 'episodios')} de lo tuyo` : ''
      ].filter(Boolean).join(', '));
    });
    const loose = $('ac-undated');
    loose.hidden = !undated.length;
    loose.textContent = `Sin día todavía: ${undated.length}`;
    const total = [...byDay].filter(([key]) => monthOf(key) === month).reduce((sum, [, entry]) => sum + entry.premieres.length, 0);
    const hasMine = !!$('ac-grid').querySelector('.ac-mine');
    $('ac-count').replaceChildren(plural(total, 'estreno', 'estrenos'), ...(hasMine ? [make('i'), 'De lo que tienes'] : []));
  }

  function markPicked() {
    $('ac-grid').querySelectorAll('.ac-day').forEach(node => {
      const isPicked = node.dataset.day === day;
      node.classList.toggle('is-picked', isPicked);
      node.tabIndex = isPicked || (monthOf(day) !== month && node.dataset.day.endsWith('-01')) ? 0 : -1;
    });
    $('ac-undated').setAttribute('aria-pressed', String(day === UNDATED));
    $('ac-today').disabled = month === monthOf(today()) && day === today();
  }

  // ---------------------------------------------------------------- el día
  function pickDay(key, withFocus) {
    const old = day;
    if (key === old) return;
    day = key;
    confirming = null;
    if (key !== UNDATED && monthOf(key) !== month) turnTo(monthOf(key));
    markPicked();
    showDay(old);
    if (withFocus) $('ac-grid').querySelector('.is-picked')?.focus({ preventScroll: true });
  }

  function whenText(key) {
    const days = Math.round((dayOf(key) - dayOf(today())) / 864e5);
    if (!days) return 'Hoy';
    if (Math.abs(days) === 1) return days > 0 ? 'Mañana' : 'Ayer';
    return days > 0 ? `Dentro de ${days} días` : `Hace ${-days} días`;
  }

  function leaf() {
    const node = make('div', 'ac-leaf');
    if (day === UNDATED) {
      node.append(make('p', 'ac-leaf-month', upper(MONTH.format(dayOf(`${month}-01`)))), make('b', 'ac-leaf-num', '?'), make('p', 'ac-leaf-day', 'Sin día todavía'));
      return node;
    }
    const date = dayOf(day);
    node.classList.toggle('is-today', day === today());
    node.append(
      make('p', 'ac-leaf-month', upper(MONTH.format(date))), make('b', 'ac-leaf-num', String(date.getDate())),
      make('p', 'ac-leaf-day', upper(WEEKDAY.format(date))), make('span', 'ac-leaf-when', whenText(day))
    );
    return node;
  }

  /** Cambia la hoja: hacia delante se arranca la de encima; hacia atrás vuelve a su sitio. */
  function showDay(old) {
    const host_ = $('ac-leaves');
    const before = host_.lastElementChild;
    const next = leaf();
    const [y, m] = month.split('-').map(Number);
    const left = day === UNDATED ? 0 : new Date(y, m, 0).getDate() - dayOf(day).getDate();
    $('ac-pad').style.setProperty('--left', left);
    const isForward = !old || day === UNDATED || day > old;
    host_.getAnimations?.({ subtree: true }).forEach(animation => animation.finish());
    if (!before || Motion.isReduced()) host_.replaceChildren(next);
    else if (isForward) {
      host_.replaceChildren(next, before);
      before.animate([
        { transform: 'none' },
        { transform: 'rotateX(-24deg) rotate(3deg) translateY(12px)', offset: 0.25 },
        { transform: 'rotateX(-14deg) rotate(19deg) translate(-90px, 460px)', opacity: 1, offset: 0.9 },
        { transform: 'rotateX(-10deg) rotate(24deg) translate(-110px, 560px)', opacity: 0 }
      ], { duration: 620, easing: 'cubic-bezier(.45, 0, .7, .6)', fill: 'forwards' }).onfinish = () => before.remove();
    } else {
      host_.replaceChildren(before, next);
      next.animate([
        { transform: 'rotateX(-14deg) rotate(-12deg) translate(60px, -320px)', opacity: 0 },
        { transform: 'rotateX(-8deg) rotate(1.5deg) translateY(4px)', opacity: 1, offset: 0.8 },
        { transform: 'none' }
      ], { duration: 420, easing: 'cubic-bezier(.23, 1, .32, 1)' }).onfinish = () => before.remove();
    }
    renderList();
    clearTimeout(dayTimer);
    if (day !== UNDATED && !days.has(day)) dayTimer = setTimeout(() => loadDay(day), 220); // al pasar deprisa no se pregunta por cada uno
  }

  async function loadDay(key) {
    const list = await window.pyCall('get_calendar_day', key, await host.titles());
    if (list) days.set(key, list);
    if (isOpen() && day === key) renderList(!list);
  }

  const isOut = item => (item.at ? item.at * 1000 <= Date.now() : !!item.date && item.date <= today());

  function row(item, { isEpisode }) {
    const canOpen = isOut(item) || item.episode > 1;
    const node = make(canOpen ? 'button' : 'div', `ac-row${isEpisode ? ' is-episode' : ''}`);
    const image = make('img');
    image.alt = '';
    image.loading = 'lazy';
    image.src = Library.thumbUrl(item.image);
    const text = make('span', 'ac-row-text');
    text.append(make('b', '', item.title));
    const time = item.at ? HOUR.format(item.at * 1000) : '';
    if (confirming === item) {
      const pending = host.pending();
      text.append(make('span', 'ac-row-warn', `Se quitará${pending === 1 ? ' 1 episodio' : `n ${pending} episodios`} de la cola. Pulsa otra vez.`));
    } else {
      text.append(make('span', '', isEpisode
        ? `Episodio ${item.episode}${item.episodes === item.episode ? ', el último' : ''}`
        : [item.label, item.genres.slice(0, 2).join(', ')].filter(Boolean).join('. ')));
    }
    node.append(image, text);
    const side = make('span', 'ac-row-side');
    if (time) side.append(make('time', '', time));
    if (item.owned) side.append(make('em', '', 'Tuyo'));
    if (side.childElementCount) node.append(side);
    if (canOpen) {
      node.type = 'button';
      node.title = `Abrir el tomo de ${item.title}`;
      node.addEventListener('click', event => choose(item, image, event.detail === 0));
    }
    return node;
  }

  function section(title, items, options) {
    const node = make('section', 'ac-group');
    node.append(make('h3', '', title), ...items.map(item => row(item, options)));
    return node;
  }

  function renderList(hasFailed) {
    const list = $('ac-list');
    const known = months.get(month);
    const parts = [];
    if (day === UNDATED) {
      list.replaceChildren(section('Anunciados para este mes', known?.undated || [], {}));
      return;
    }
    const entry = known?.byDay.get(day) || { premieres: [], mine: [] };
    const episodes = days.get(day);
    if (entry.premieres.length) parts.push(section('Estrenos', entry.premieres, {}));
    const isPremiere = new Set(entry.premieres.map(item => item.id));
    const rest = (episodes || entry.mine).filter(item => !(isPremiere.has(item.id) && item.episode === 1));
    const [mine, others] = [rest.filter(item => item.owned), rest.filter(item => !item.owned)];
    if (mine.length) parts.push(section('Episodios de lo tuyo', mine, { isEpisode: true }));
    if (others.length) parts.push(section(mine.length ? 'Más episodios' : 'Episodios', others, { isEpisode: true }));
    if (!episodes) parts.push(make('p', 'ac-note', hasFailed ? 'No se han podido leer los episodios de este día.' : 'Buscando los episodios…'));
    else if (!parts.length) parts.push(make('p', 'ac-note', 'Este día no sale nada.'));
    const isSameDay = list.dataset.day === day;
    list.dataset.day = day;
    list.replaceChildren(...parts);
    if (!isSameDay) list.scrollTop = 0;
  }

  function choose(item, image, viaKeyboard) {
    window.playSynth?.('click');
    if (host.pending() && !host.isCurrent(item) && confirming !== item) {
      const scroll = $('ac-list').scrollTop;
      confirming = item;
      renderList();
      $('ac-list').scrollTop = scroll;
      if (viaKeyboard) $('ac-list').querySelector('.ac-row-warn')?.closest('button')?.focus();
      return;
    }
    const rect = image.getBoundingClientRect();
    close({ isInstant: viaKeyboard });
    host.choose(item, rect, viaKeyboard);
  }

  // ---------------------------------------------------------------- mandos
  function moveMonth(step) {
    const first = dayOf(`${month}-01`);
    first.setMonth(first.getMonth() + step);
    const name = monthOf(keyOf(first));
    turnTo(name);
    if (day === UNDATED) pickDay(name === monthOf(today()) ? today() : `${name}-01`);
    else markPicked();
  }

  function onKey(event) {
    if (!event.target.closest('.ac-day')) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 }[event.key];
    const from = event.target.closest('.ac-day').dataset.day;
    if (step) pickDay(plus(from, step), true);
    else if (event.key === 'Home') pickDay(today(), true);
    else if (event.key === 'PageDown' || event.key === 'PageUp') {
      moveMonth(event.key === 'PageDown' ? 1 : -1);
      pickDay(`${month}-01`, true);
    } else return;
    event.preventDefault();
  }

  function init(hooks) {
    host = hooks;
    const click = (id, act) => $(id).addEventListener('click', event => { window.playSynth?.('click'); act(event.detail === 0); });
    click('ac-prev', () => moveMonth(-1));
    click('ac-next', () => moveMonth(1));
    click('ac-today', () => { if (day === today()) turnTo(monthOf(day)); else pickDay(today()); markPicked(); });
    click('ac-undated', () => pickDay(UNDATED));
    click('ac-close', viaKeyboard => close({ restoreFocus: viaKeyboard }));
    click('ac-discover', viaKeyboard => { close({ isInstant: true }); host.openDiscover(viaKeyboard); });
    click('ac-retry', loadMonth);
    $('an-calendar').addEventListener('keydown', onKey);
    let turned = 0;
    $('ac-grid').addEventListener('wheel', event => {
      event.preventDefault();
      if (Math.abs(event.deltaY) < 20 || Date.now() - turned < 380) return;
      turned = Date.now();
      moveMonth(event.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    renderDoor();
  }

  /** La hoja pequeña del botón, con la fecha de hoy. */
  function renderDoor() {
    const now = new Date();
    $('an-door-day').textContent = now.getDate();
    $('an-door-month').textContent = SHORT.formatToParts(now).find(part => part.type === 'month').value.replace('.', '').slice(0, 3);
  }

  function forget() { months = new Map(); days = new Map(); }

  return { init, open, close, isOpen, forget, renderDoor };
})();
