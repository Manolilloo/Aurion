/**
 * Aurion - Llega un episodio
 *
 * El tomo de la serie entra y abre un panel con sus colores: los episodios que han llegado, que se
 * pueden corregir, y las series parecidas por si no es esa. Las demás series sin confirmar esperan
 * apiladas a la izquierda. Aquí solo se pinta y se pregunta; qué serie se propone y qué pasa al
 * aceptar lo decide extension_bridge.js, que entrega sus funciones con connect().
 */
window.ArrivalView = (function () {
  const Kit = window.PanelKit;
  const $ = id => document.getElementById(id);
  const LEAVE_MS = 420;
  const GUARD_MS = 450; // un Intro que ya venía de camino no acepta nada
  const REST = 'rotateY(-24deg)';

  let hooks = null;
  let group = null;     // la serie por la que se pregunta: { item, list, links, at, ... }
  let turn = 0;         // solo pinta la última serie elegida
  let spineFit = null;  // ajusta el nombre del lomo a su hueco
  let asked = 0;        // solo pinta la última búsqueda
  let shownAt = 0;
  let searchTimer = 0;
  let leaveTimer = 0;
  let isSearching = false; // se está buscando otra serie

  const panel = () => $('match-modal-backdrop');
  const isOpen = () => Boolean(group);
  const isBusy = () => isOpen() && document.activeElement === $('rx-search') && Boolean($('rx-search').value);
  const link = () => group.links[group.at] || group.links[0];
  const isPlan = () => Boolean(group.entries); // una serie entera: se añade de una vez, por temporadas
  const wanted = () => group.links.filter(each => !each.isOff);
  /** La serie elegida: en un reparto vale cualquiera de sus temporadas. */
  const isChosen = candidate => isPlan() ? group.entries.some(entry => entry.id === candidate.id) : candidate.title === group.item.title;

  // ---------------------------------------------------------------- pintado
  function paintNumber(direction = 0) {
    const number = $('rx-number'), { episode } = link();
    number.textContent = episode;
    number.dataset.digits = Math.min(4, String(episode).length);
    $('rx-less').disabled = episode <= 0;
    if (direction && !Kit.isCalm()) {
      number.animate([{ transform: `translateY(${direction * 26}%)`, opacity: .2 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    }
  }

  const paintSeal = () => { $('rx-seal').textContent = hooks.seasonOf(group) || ''; };

  // ---------------------------------------------------------------- la serie entera
  function paintSeasons() {
    const box = $('rx-seasons'), top = box.scrollTop, seasons = window.SeriesPlan.seasonsOf(group.links);
    box.replaceChildren(...seasons.map(({ season, links }) => {
      const row = Kit.el('div', 'rx-season'), head = Kit.el('div', 'rx-season-head'), chips = Kit.el('div', 'rx-chips');
      const count = Kit.el('span'), toggle = Kit.el('button');
      const paint = () => {
        const on = links.filter(each => !each.isOff).length;
        count.textContent = on === links.length ? `${on} ${on === 1 ? 'episodio' : 'episodios'}` : `${on} de ${links.length}`;
        toggle.textContent = on === links.length ? 'Quitar todos' : 'Marcar todos';
        toggle.setAttribute('aria-label', `${toggle.textContent} los de la temporada ${season}`);
        links.forEach((each, index) => chips.children[index].setAttribute('aria-pressed', !each.isOff));
      };
      const marked = () => { hooks.changed(); paint(); paintTotal(); };
      toggle.addEventListener('click', () => {
        const isWhole = links.every(each => !each.isOff);
        links.forEach(each => { each.isOff = isWhole; });
        window.playTick?.(0);
        marked();
      });
      chips.append(...links.map((each, index) => {
        const chip = Kit.el('button', '', each.episode), audio = each.data.audio;
        chip.setAttribute('aria-label', `Temporada ${season}, episodio ${each.episode}${audio ? `, ${audio}` : ''}`);
        if (audio && audio !== mainAudio()) { chip.classList.add('is-other'); chip.title = audio; }
        chip.addEventListener('click', () => { each.isOff = !each.isOff; window.playTick?.(index); marked(); });
        return chip;
      }));
      head.append(Kit.el('b', '', `Temporada ${season}`), count, toggle);
      row.append(head, chips);
      paint();
      return row;
    }));
    box.scrollTop = top;
  }

  /** El idioma de la mayoría; los demás llevan una marca. */
  function mainAudio() {
    const counts = new Map();
    group.links.forEach(({ data }) => { if (data.audio) counts.set(data.audio, (counts.get(data.audio) || 0) + 1); });
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  }

  function paintTotal() {
    const on = wanted(), number = $('rx-number'), seasons = window.SeriesPlan.seasonsOf(on).length;
    number.textContent = on.length;
    number.dataset.digits = String(on.length).length;
    $('rx-quality').textContent = on.length === 1 ? 'episodio' : 'episodios';
    $('rx-size').textContent = [seasons > 1 ? `en ${seasons} temporadas` : '', mainAudio(), 'en la mejor calidad'].filter(Boolean).join(', ').replace(/^./, letter => letter.toUpperCase());
    const { site } = hooks.factsOf(link());
    $('rx-site').textContent = site ? `De ${site}` : '';
    $('rx-go').firstElementChild.textContent = on.length === 1 ? 'Añadir a la cola' : `Añadir los ${on.length}`;
    $('rx-go').disabled = !on.length;
  }

  function paintEpisodes(direction = 0) {
    panel().classList.toggle('is-plan', isPlan());
    $('rx-seasons').hidden = !isPlan();
    $('rx-go').disabled = false;
    if (isPlan()) {
      $('rx-chapters').hidden = true;
      paintSeal();
      paintSeasons();
      paintTotal();
      return;
    }
    const { resolution, bytes, site, note } = hooks.factsOf(link());
    const count = group.links.length;
    paintNumber(direction);
    paintSeal();
    $('rx-quality').textContent = resolution;
    $('rx-size').textContent = bytes ? Kit.sizeOf(bytes).join(' ') : note || '';
    $('rx-site').textContent = site ? `De ${site}` : '';
    $('rx-go').firstElementChild.textContent = count > 1 ? `Añadir los ${count}` : 'Añadir a la cola';
    const chapters = $('rx-chapters');
    chapters.hidden = count < 2;
    chapters.replaceChildren(...(count < 2 ? [] : group.links.map((each, index) => {
      const button = Kit.el('button', '', each.episode);
      button.setAttribute('aria-pressed', each === link());
      button.setAttribute('aria-label', `Episodio ${each.episode}`);
      button.addEventListener('click', () => {
        window.playTick?.(index);
        const from = group.at;
        group.at = index;
        paintEpisodes(Math.sign(index - from));
        chapters.children[index].focus({ preventScroll: true });
      });
      return button;
    })));
    const now = chapters.children[group.links.indexOf(link())];
    if (now) chapters.scrollTop = now.offsetTop - (chapters.clientHeight - now.offsetHeight) / 2;
  }

  /** Las series sin confirmar, en el orden en que llegaron. */
  function paintPile() {
    const all = hooks.groups(), pile = $('rx-pile');
    pile.hidden = all.length < 2;
    pile.replaceChildren(...(all.length < 2 ? [] : all.map(each => {
      const button = Kit.el('button'), image = Kit.safeImage(each.item.image);
      button.append(image ? Object.assign(Kit.el('img'), { src: image, alt: '' }) : Kit.el('i', '', each.item.title), Kit.el('b', '', each.links.length));
      button.title = each.item.title;
      button.setAttribute('aria-label', `${each.item.title}, ${each.links.length} ${each.links.length === 1 ? 'episodio' : 'episodios'}`);
      button.setAttribute('aria-pressed', each === group);
      button.addEventListener('click', () => { if (each !== group) show(each); });
      return button;
    })));
    pile.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });

    const ready = all.filter(each => each === group || each.isSure).length;
    $('rx-all').hidden = ready < 2;
    $('rx-all').textContent = `Añadir todo (${ready} series)`;
    $('rx-all').title = ready < all.length ? 'Las que no se reconocen bien se quedan para que las mires' : '';
  }

  function paintItem() {
    const { item, list, isSure } = group, image = Kit.safeImage(item.image), mine = ++turn;
    const title = $('rx-title');
    title.replaceChildren(...Kit.nameParts(item.title));
    title.dataset.size = item.title.length > 56 ? 's' : item.title.length > 24 ? 'm' : 'l';
    $('rx-spine').textContent = item.title;
    spineFit ||= new ResizeObserver(() => Kit.fitSpine($('rx-spine'), 33));
    spineFit.disconnect();
    spineFit.observe($('rx-spine')); // avisa al empezar y cada vez que cambia de tamaño
    paintSeal();
    $('rx-art').hidden = !image;
    if (image) $('rx-art').src = image;
    $('rx-blank').textContent = image ? '' : item.title;
    panel().style.setProperty('--art', image ? `url("${image}")` : 'none');
    $('rx-warning').hidden = isSure || !list.length;
    $('rx-warning').textContent = 'Puede que no sea esta serie.';
    Kit.paint(panel(), Kit.toneFromName(item.title));
    Kit.toneOf(image, item.color, item.title).then(tone => { if (mine === turn && isOpen()) Kit.paint(panel(), tone); });
  }

  /** El tomo gira, cambia de portada cuando está de canto y vuelve. */
  function spin(paint) {
    const box = $('rx-tome');
    box.getAnimations().forEach(animation => animation.cancel());
    if (Kit.isCalm()) { paint(); return; }
    const away = box.animate([{ transform: REST }, { transform: 'rotateY(-92deg)' }], { duration: 170, easing: 'ease-in', fill: 'forwards' });
    away.onfinish = () => {
      away.cancel();
      if (!isOpen()) return;
      paint();
      box.animate([{ transform: 'rotateY(88deg)' }, { transform: REST }], { duration: 520, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    };
  }

  /** Elegir la serie a mano la da por buena. */
  async function choose(next) {
    if (next === group.item || (isPlan() && isChosen(next))) return;
    window.playSynth?.('origami');
    const mine = group;
    for (const button of $('rx-picks').children) button.setAttribute('aria-pressed', button.item === next);
    if (isPlan()) {
      const isDone = await hooks.change(group, next);
      if (group !== mine) return;
      if (!isDone) {
        $('rx-warning').hidden = false;
        $('rx-warning').textContent = 'AniList no contesta ahora. Prueba otra vez en un momento.';
        for (const button of $('rx-picks').children) button.setAttribute('aria-pressed', Boolean(button.item) && isChosen(button.item));
        return;
      }
      paintEpisodes();
    } else group.item = next;
    group.isSure = true;
    hooks.changed();
    hooks.loadVolumes?.(next).then(() => { if (isOpen() && group.item === next) paintSeal(); });
    paintPile();
    spin(paintItem);
  }

  function paintPicks(list, emptyText) {
    group.known = (group.known || []).concat(list);
    const picks = $('rx-picks');
    picks.scrollLeft = 0;
    paintShelf();
    if (!list.length) { picks.replaceChildren(Kit.el('p', 'rx-none', emptyText)); return; }
    picks.replaceChildren(...list.map(candidate => {
      const button = Kit.el('button', 'rx-pick'), text = Kit.el('span'), name = Kit.el('b');
      button.item = candidate;
      button.setAttribute('aria-pressed', isChosen(candidate));
      name.append(...Kit.nameParts(candidate.title));
      text.append(name);
      const facts = [candidate.year, candidate.episodes ? `${candidate.episodes} ep.` : ''].filter(Boolean).join(', ');
      if (facts) text.append(Kit.el('small', '', facts));
      const image = Kit.safeImage(candidate.image);
      button.append(image ? Object.assign(Kit.el('img'), { src: image, alt: '' }) : Kit.el('i'), text);
      button.addEventListener('click', () => choose(candidate));
      return button;
    }));
  }

  /** Con una serie entera reconocida, las parecidas dejan su sitio a los episodios hasta que se busca. */
  const paintShelf = () => $('rx-shelf').classList.toggle('is-folded', isPlan() && group.isSure && !isSearching);

  /** La elegida va delante. */
  function paintFirstPicks() {
    paintPicks([...group.list].sort((a, b) => isChosen(b) - isChosen(a)), group.noAnswer
      ? 'AniList no contesta ahora. Puedes añadirlo así, o escribir el nombre dentro de un momento.'
      : 'AniList no conoce este nombre. Puedes añadirlo así o escribir otro.');
  }

  function onSearch() {
    clearTimeout(searchTimer);
    const query = $('rx-search').value.trim(), mine = ++asked;
    if (query.length < 2) { paintFirstPicks(); return; }
    searchTimer = setTimeout(async () => {
      const list = await Promise.resolve(hooks.search(query, group)).catch(() => null);
      if (mine !== asked || !isOpen()) return;
      if (list) paintPicks(list, 'No aparece ninguna serie con ese nombre. Prueba con el título original o con menos palabras.');
      else paintPicks([], 'No se ha podido buscar. Comprueba la conexión y vuelve a intentarlo.');
    }, 220);
  }

  // ---------------------------------------------------------------- abrir, cambiar y cerrar
  function show(next) {
    const wasOpen = isOpen();
    clearTimeout(leaveTimer);
    clearTimeout(searchTimer);
    group = next;
    isSearching = false;
    asked += 1;
    shownAt = performance.now();
    $('rx-search').value = '';
    paintEpisodes();
    paintPile();
    paintFirstPicks();
    if (wasOpen) spin(paintItem);
    else { $('rx-tome').getAnimations().forEach(animation => animation.cancel()); paintItem(); }
    panel().classList.remove('is-out');
    panel().classList.add('active');
    $('rx-go').focus({ preventScroll: true });
    window.playSynth?.(wasOpen ? 'origami' : 'chord');
  }

  /** Han llegado más episodios, u otra serie, con la pregunta abierta. `hasPicks`: hay más parecidas. */
  function refresh(changedGroup, hasPicks = false) {
    if (!isOpen()) return;
    paintPile();
    if (changedGroup !== group) return;
    if (hasPicks) { if (!$('rx-search').value) paintFirstPicks(); paintSeal(); }
    else paintEpisodes();
  }

  /** Lo que no se ha confirmado sigue esperando: se retoma desde el botón de Anime. */
  function close() {
    group = null;
    clearTimeout(searchTimer);
    document.activeElement?.blur?.();
    panel().classList.remove('active');
    if (!Kit.isCalm()) {
      panel().classList.add('is-out');
      leaveTimer = setTimeout(() => panel().classList.remove('is-out'), LEAVE_MS);
    }
  }

  const goOn = next => { if (next) show(next); else close(); };

  function add(all = false) {
    if (!isOpen() || performance.now() - shownAt < GUARD_MS || (isPlan() && !wanted().length)) return;
    window.playSynth?.('chord');
    goOn(all ? hooks.addAll(group) : hooks.add(group));
  }

  function later() {
    if (!isOpen()) return;
    window.playSynth?.('origami');
    close();
  }

  function step(by) {
    link().episode = Math.max(0, link().episode + by);
    window.playTick?.(link().episode);
    hooks.changed();
    paintEpisodes(by);
  }

  function onKey(event) {
    if (!isOpen()) return;
    if (event.key === 'Tab') { Kit.keepFocus(panel(), event); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if ($('rx-search').value) { $('rx-search').value = ''; onSearch(); } else later();
    } else if (event.key === 'Enter' && event.target === $('rx-search')) {
      event.preventDefault();
      const first = $('rx-picks').querySelector('button');
      if (first) { choose(first.item); $('rx-go').focus(); }
    } else if (event.key === 'Enter' && !event.target.closest?.('button')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      add();
    }
  }

  function init() {
    $('rx-go').addEventListener('click', () => add());
    $('rx-all').addEventListener('click', () => add(true));
    $('rx-drop').addEventListener('click', () => { window.playSynth?.('drop'); goOn(hooks.discard(group)); });
    $('rx-close').addEventListener('click', later);
    $('rx-more-ep').addEventListener('click', () => step(1));
    $('rx-less').addEventListener('click', () => step(-1));
    $('rx-search').addEventListener('input', onSearch);
    $('rx-search').addEventListener('focus', () => { isSearching = true; paintShelf(); });
    // La rueda del ratón también recorre las series parecidas
    window.addEventListener('keydown', onKey, true);
  }

  document.addEventListener('DOMContentLoaded', init);

  return { connect: given => { hooks = given; }, show, refresh, isOpen, isBusy };
})();
