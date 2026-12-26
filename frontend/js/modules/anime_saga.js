/**
 * Aurion - Colección de un anime
 *
 * Todas sus temporadas como tomos en una balda; en otra, las películas y OVAs como estuches
 * con su disco. El tomo señalado se abre y el estuche saca el disco; pulsarlos pone esa
 * entrega en la pantalla principal.
 */
window.AnimeSaga = (function () {
  const Library = window.AnimeLibrary;
  const $ = id => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;

  let host = null;        // lo que presta la vista: serie actual, episodios en disco, cambiar de serie...
  let entries = [];
  let focus = 0;
  let request = 0;
  let opener = null;

  const FEW = 2;                 // con tan pocas temporadas, la ficha va al lado del tomo y no en una columna
  const CASE_GAP = 18;
  const DISC_OUT = 0.5;          // parte del disco que asoma

  const isOpen = () => !$('an-saga').hidden;
  const books = () => [...$('an-saga').querySelectorAll('.an-book')];
  const isSameTitle = item => Library.normalizeTitle(item.title) === Library.normalizeTitle(host.title());
  const isCurrent = item => isSameTitle(item) && (!item.first || item.season === host.season());

  async function open(from, viaKeyboard) {
    if (!host.title() || isOpen()) return;
    opener = viaKeyboard ? from : null;
    host.beforeOpen();
    $('an-saga').hidden = false;
    host.stage().classList.add('is-saga');
    window.playSynth?.('chord');
    await load();
    if (isOpen() && viaKeyboard) books()[focus]?.focus({ preventScroll: true });
  }

  async function load() {
    const mine = ++request;
    const title = host.title();
    entries = [];
    $('an-saga-title').textContent = title;
    $('an-saga-sub').textContent = 'Reuniendo la colección';
    showState('loading');
    const details = await Library.detailsFor(title);
    const collection = details?.id ? await window.pyCall('get_anime_collection', details.id) : null;
    if (mine !== request || !isOpen()) return;
    if (!collection?.entries?.length) {
      $('an-saga-sub').textContent = 'No se ha podido leer la colección. Comprueba tu conexión y vuelve a probar.';
      showState('error');
      return;
    }
    entries = collection.entries;
    // Las temporadas de una serie larga se conocen entre ellas: así cada episodio va a la suya
    entries.filter(item => item.first).forEach(item => {
      item.volumes = entries.filter(other => other.first && other.id === item.id).map(({ season, first, last }) => ({ season, first, last }));
    });
    focus = Math.max(0, [isCurrent, isSameTitle].map(test => entries.findIndex(test)).find(index => index >= 0) ?? 0);
    $('an-saga-title').textContent = collection.title;
    $('an-saga-sub').textContent = summary();
    const seasons = entries.filter(item => item.kind === 'season').length;
    $('an-saga').classList.toggle('is-few', seasons <= FEW);
    $('an-saga').classList.toggle('has-extras', seasons < entries.length);
    showState('done');
    renderShelf('season', $('an-saga-seasons'));
    renderShelf('extra', $('an-saga-extras'));
    point(focus, true);
  }

  function showState(state) {
    $('an-saga').dataset.state = state;
    $('an-saga-retry').hidden = state !== 'error';
    if (state !== 'done') {
      ['an-saga-seasons', 'an-saga-extras', 'an-saga-pick'].forEach(id => $(id).replaceChildren());
      $('an-saga-extras').hidden = true;
    }
  }

  function summary() {
    const seasons = entries.filter(item => item.kind === 'season');
    // En Naruto y en Shippuuden cada una cuenta las suyas
    const numbers = new Set(seasons.filter(item => item.season).map(item => `${item.first ? item.title : ''}|${item.season}`));
    const years = entries.map(item => item.year).filter(Boolean);
    const [from, to] = [Math.min(...years), Math.max(...years)];
    return [
      numbers.size ? plural(numbers.size, 'temporada', 'temporadas') : '',
      ...countExtras(),
      years.length ? (from === to ? String(from) : `de ${from} a ${to}`) : ''
    ].filter(Boolean).join(', ');
  }

  function countExtras() {
    const many = { Película: 'películas', OVA: 'OVA', ONA: 'ONA', Especial: 'especiales', 'Otra historia': 'otras historias' };
    const counts = new Map();
    entries.filter(item => item.kind === 'extra').forEach(item => counts.set(item.label, (counts.get(item.label) || 0) + 1));
    return [...counts].map(([label, n]) => `${n} ${n === 1 ? (label === label.toUpperCase() ? label : label.toLowerCase()) : many[label] || label}`);
  }

  /** En el lomo sobra el nombre del anime, que ya está arriba: "Season 2", "The Final Season". */
  function shortName(title) {
    const name = entries[0].title;
    const rest = title.toLowerCase().startsWith(name.toLowerCase()) ? title.slice(name.length).replace(/^[\s:\-–(]+|\)$/g, '') : '';
    return rest.length > 2 ? rest : title;
  }

  /** «1086 a 1155», o «desde el 1156» si aún se emite. */
  const span = item => !item.first ? '' : item.last ? `${item.first} a ${item.last}` : `desde el ${item.first}`;

  /** Los tomos de una serie larga se distinguen por sus episodios; el nombre solo si no es el de arriba. */
  const spineName = item => !item.first ? shortName(item.title)
    : [item.title === entries[0].title ? '' : shortName(item.title), span(item)].filter(Boolean).join(', ');

  function picture(item) {
    if (!/^https:\/\//.test(item.image || '')) return null;
    const image = make('img');
    image.alt = '';
    image.decoding = 'async';
    image.src = item.image;
    return image;
  }

  /** Tomo con su lomo: número, título y cuántos episodios hay en disco. */
  function volumeFaces(item, owned) {
    const spine = make('span', 'an-book-spine');
    const cover = make('span', 'an-book-cover');
    [spine, cover].forEach(face => { const image = picture(item); if (image) face.append(image); });
    // El lomo de cada temporada lleva una escena suya; si no carga, se queda la portada
    const scene = spine.querySelector('img');
    if (scene && /^https:\/\//.test(item.still || '')) {
      scene.addEventListener('error', () => { scene.src = item.image; }, { once: true });
      scene.src = item.still;
    }
    const top = make('span', 'an-book-top');
    if (item.season) top.append(make('b', '', String(item.season)));
    if (item.part) top.append(make('small', '', `p. ${item.part}`));
    spine.append(top, make('span', 'an-book-name', spineName(item)));
    if (owned) spine.append(ownedMark(item, owned));
    return [spine, cover];
  }

  /** Estuche de cara, con el disco impreso con la misma ilustración guardado detrás. */
  function caseFaces(item, owned) {
    const disc = make('span', 'an-case-disc');
    const print = make('span', 'an-case-print');
    const front = make('span', 'an-case-front');
    const [onDisc, onFront] = [picture(item), picture(item)];
    if (onDisc) print.append(onDisc);
    disc.append(print);
    if (onFront) front.append(onFront); else front.append(make('span', 'an-case-name', item.title));
    front.append(make('span', 'an-case-tag', item.label));
    if (owned) front.append(ownedMark(item, owned));
    return [disc, front];
  }

  function ownedMark(item, owned) {
    const have = make('span', 'an-book-have', String(owned));
    have.style.setProperty('--have', item.episodes ? Math.min(1, owned / item.episodes) : 1);
    return have;
  }

  function book(item, index, order) {
    const node = make('button', item.kind === 'season' ? 'an-book' : 'an-book an-case');
    const owned = host.owned(item);
    node.type = 'button';
    node.dataset.index = index;
    node.style.setProperty('--n', Math.min(order, 14));
    if (item.color) node.style.setProperty('--tone', item.color);
    node.classList.toggle('is-current', isCurrent(item));
    node.setAttribute('aria-label', [item.label, item.title, item.first ? `episodios ${span(item)}` : '', item.year, owned ? `tienes ${plural(owned, 'episodio', 'episodios')}` : '', isCurrent(item) ? 'elegida ahora' : ''].filter(Boolean).join(', '));
    node.append(...(item.kind === 'season' ? volumeFaces : caseFaces)(item, owned), make('span', 'an-book-year', item.year ? String(item.year) : 'Sin fecha'));
    // Al abrir la balda bajo un puntero quieto no cuenta: solo si el ratón se mueve
    node.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') point(index); });
    node.addEventListener('focus', () => point(index));
    node.addEventListener('click', event => { point(index); choose(event.detail === 0); });
    return node;
  }

  function renderShelf(kind, shelf) {
    const mine = entries.map((item, index) => ({ item, index })).filter(({ item }) => item.kind === kind);
    shelf.hidden = !mine.length;
    const row = make('div', 'an-books');
    row.append(...mine.map(({ item, index }, order) => book(item, index, order)));
    const view = make('div', 'an-books-view');
    view.append(row);

    const nav = make('div', 'an-books-nav');
    const arrows = [['Anteriores', -1], ['Siguientes', 1]].map(([label, way]) => {
      const button = make('button', way < 0 ? 'is-back' : '');
      button.type = 'button';
      button.tabIndex = -1; // con el teclado ya se va de una en una con las flechas
      button.setAttribute('aria-label', label);
      button.innerHTML = '<svg class="an-ic" aria-hidden="true"><use href="#ic-next"/></svg>';
      button.addEventListener('click', () => window.Glide.to(view, 'x', view.scrollLeft + way * view.clientWidth * 0.8));
      return button;
    });
    nav.append(...arrows);
    view.addEventListener('scroll', () => {
      arrows[0].disabled = view.scrollLeft < 2;
      arrows[1].disabled = view.scrollLeft > view.scrollWidth - view.clientWidth - 2;
    }, { passive: true });
    shelf.replaceChildren(view, nav);
  }

  /** Coloca cada balda; lo señalado deja a su derecha sitio para la portada o para el disco. */
  function layout() {
    if (!isOpen() || !entries.length) return;
    layoutShelf($('an-saga-seasons'), (view, height, count) => {
      const cover = height * 0.707;
      const thickness = Math.max(54, Math.min(84, (view.clientWidth - cover - 30) / count));
      // Con pocas temporadas la balda mide lo justo y la ficha ocupa el resto
      $('an-saga').style.setProperty('--main-w', `${Math.ceil(count * 84 + cover + 32)}px`);
      return { closed: thickness - 3, extra: cover, gap: 3, vars: { '--spine': `${thickness - 3}px`, '--cover': `${cover}px` } };
    });
    layoutShelf($('an-saga-extras'), (_view, height) => {
      const width = height * 0.94 * 0.707;
      return { closed: width, extra: width * 0.94 * DISC_OUT, gap: CASE_GAP, vars: { '--case': `${width}px` } };
    });
  }

  function layoutShelf(shelf, measure) {
    const view = shelf.querySelector('.an-books-view');
    if (!view || shelf.hidden) return;
    const list = [...view.querySelectorAll('.an-book')];
    const { closed, extra, gap, vars } = measure(view, view.firstElementChild.clientHeight, list.length);
    const opened = list.findIndex(node => Number(node.dataset.index) === focus);
    Object.entries(vars).forEach(([name, value]) => view.style.setProperty(name, value));
    let years = '';
    list.forEach((node, index) => {
      const x = index * (closed + gap) + (opened >= 0 && index > opened ? extra : 0);
      node.style.width = `${closed + (index === opened ? extra : 0)}px`;
      node.style.transform = `translate3d(${x}px, 0, 0)`;
      const year = node.lastElementChild;
      year.classList.toggle('is-repeated', year.textContent === years); // el año solo se escribe al cambiar
      years = year.textContent;
    });
    // Sitio para abrir cualquiera sin que cambie el ancho de la balda
    view.firstElementChild.style.width = `${list.length * (closed + gap) + extra}px`;
    shelf.classList.toggle('is-long', view.scrollWidth > view.clientWidth + 2);
    view.dispatchEvent(new Event('scroll'));
    if (opened < 0 || !shelf.classList.contains('is-long')) return;
    const x = opened * (closed + gap);
    if (x < view.scrollLeft || x + closed + extra > view.scrollLeft + view.clientWidth) {
      window.Glide.to(view, 'x', x - 40);
    }
  }

  function point(index, force) {
    if (index === focus && !force) return;
    if (!force) window.playTick?.(index);
    focus = index;
    books().forEach(node => {
      const isMine = Number(node.dataset.index) === focus;
      node.classList.toggle('is-open', isMine);
      node.tabIndex = isMine ? 0 : -1;
    });
    layout();
    renderPick();
    host.showArt(entries[focus]);
  }

  function renderPick() {
    const item = entries[focus];
    const { airing, score } = Library.parseMeta(item.meta);
    const owned = host.owned(item);
    const text = make('div', 'an-saga-text');
    if (item.label) text.append(make('p', 'an-saga-label', item.label));
    const heading = make('h3', '', item.title);
    if (item.title.length > 34) heading.dataset.size = item.title.length > 62 ? 's' : 'm';
    text.append(heading);
    if (item.alt_title && item.alt_title !== item.title) text.append(make('p', 'an-saga-alt', item.alt_title));

    const facts = make('dl', 'an-saga-facts');
    [
      ['Año', item.year], ['Episodios', item.episodes], ['Numeración', !item.first ? '' : item.last ? `Del ${item.first} al ${item.last}` : `Desde el ${item.first}`], ['Nota', score && score.toLocaleString('es', { minimumFractionDigits: 1 })],
      ['Estado', airing], ['En disco', owned ? (item.episodes ? `${owned} de ${item.episodes}` : owned) : '']
    ].filter(([, value]) => value).forEach(([name, value]) => {
      const pair = make('div');
      pair.append(make('dt', '', name), make('dd', '', String(value)));
      facts.append(pair);
    });

    const actions = make('div', 'an-saga-actions');
    const button = (label, className, onClick) => {
      const node = make('button', className, label);
      node.type = 'button';
      node.addEventListener('click', onClick);
      actions.append(node);
    };
    button(isCurrent(item) ? 'Seguir con esta' : 'Elegir esta', 'an-btn an-btn-solid', event => choose(event.detail === 0));
    $('an-saga-pick').replaceChildren(text, facts, actions);
  }

  function choose(viaKeyboard) {
    const item = entries[focus];
    if (!item) return;
    if (isCurrent(item)) { close(viaKeyboard); return; }
    const rect = books()[focus]?.querySelector('.an-book-cover, .an-case-front')?.getBoundingClientRect() || null;
    close();
    host.choose(item, rect, viaKeyboard);
  }

  function close(restoreFocus) {
    if (!isOpen()) return;
    request += 1;
    $('an-saga').hidden = true;
    window.playSynth?.('origami');
    host.stage().classList.remove('is-saga');
    showState('closed');
    host.afterClose();
    if (restoreFocus) opener?.focus({ preventScroll: true });
    opener = null;
  }

  function onKey(event) {
    if (!event.target.closest('.an-book')) return;
    const list = books();
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    let next;
    if (step) next = (focus + step + entries.length) % entries.length;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      next = entries.findIndex(item => item.kind === (event.key === 'ArrowDown' ? 'extra' : 'season'));
      if (next < 0 || entries[next].kind === entries[focus].kind) next = focus;
    } else return;
    event.preventDefault();
    list[next]?.focus({ preventScroll: true });
  }

  function init(hooks) {
    host = hooks;
    $('an-saga').addEventListener('keydown', onKey);
    $('an-saga-close').addEventListener('click', event => close(event.detail === 0));
    $('an-saga-retry').addEventListener('click', load);
    // Las baldas también cambian de alto cuando se rellena la ficha
    const sizes = new ResizeObserver(layout);
    ['an-saga', 'an-saga-seasons', 'an-saga-extras'].forEach(id => sizes.observe($(id)));
  }

  return { init, open, close, isOpen };
})();
