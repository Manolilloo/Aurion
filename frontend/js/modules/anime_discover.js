/**
 * Aurion - Descubrir
 *
 * Una página de manga con una tira de viñetas en diagonal, cada una un anime que no se tiene.
 * La que pasa por el centro se abre y recupera el color; las demás quedan cerradas y entintadas.
 * La tira es continua: se arrastra, sigue con su inercia y se tumba más cuanto más corre.
 */
window.AnimeDiscover = (function () {
  const Library = window.AnimeLibrary;
  const Motion = window.AnimeMotion;
  const $ = id => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const mod = (n, size) => ((n % size) + size) % size;
  const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
  const easeOut = t => 1 - (1 - clamp(t, 0, 1)) ** 4;

  const SLANT = 9;             // grados de inclinación de las viñetas en reposo
  const TAN = Math.tan(SLANT * Math.PI / 180);
  const GAP = 13;
  const STIFFNESS = 95;
  const DAMPING = 17;
  const CALM = 1.4;            // por debajo de esta velocidad ya se puede leer
  const UNDO_MS = 7000;

  let host = null;
  let data = null;             // { for_you, trending }
  let isStale = false;
  let view = 'for_you';
  let list = [];
  let panels = [];
  let size = { width: 0, height: 0, slim: 90, open: 500, anchor: 400 };
  let pos = 0;
  let target = 0;
  let passed = 0;       // la última viñeta que cruzó el centro
  const announced = new Set(); // las que ya han sonado antes de llegar
  let speed = 0;
  let introAt = 0;             // comienzo de la entrada de las viñetas
  let growAt = 0;
  let frame = 0;
  let last = 0;
  let drag = null;
  let wheel = 0;
  let shown = null;            // anime que se está contando abajo
  let request = 0;
  let opener = null;
  let undoTimer = 0;

  const isOpen = () => !$('an-discover').hidden && !$('an-discover').classList.contains('is-leaving');
  const isLoop = () => list.length >= panels.length;
  const itemAt = slot => (isLoop() ? list[mod(slot, list.length)] : list[slot]);
  const current = () => itemAt(Math.round(pos));

  // ---------------------------------------------------------------- abrir y cerrar
  async function open(from, viaKeyboard) {
    if (isOpen()) return;
    opener = viaKeyboard ? from : null;
    host.beforeOpen();
    if (isStale) data = null;
    isStale = false;
    const page = $('an-discover');
    page.classList.remove('is-leaving');
    page.hidden = false;
    host.setPage(true);
    window.playSynth?.('chord');
    measure();
    await load();
    if (isOpen()) $('ad-stage').focus({ preventScroll: true });
  }

  async function load() {
    const mine = ++request;
    if (!data) {
      setState('loading');
      show(Array.from({ length: 24 }, () => ({ isBlank: true })));
    } else choose(view);
    const fresh = await window.pyCall('get_discover', await host.titles());
    if (mine !== request || !isOpen()) return;
    if (!fresh) { if (!data) setState('error'); return; }
    if (JSON.stringify(fresh) === JSON.stringify(data)) return;
    data = fresh;
    choose(data.for_you.length ? view : 'trending');
    host.onData();
  }

  function choose(name) {
    view = name;
    $('ad-views').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === name)));
    if (!centred.has(data[name]) && data[name].length < panels.length) data[name] = fromCentre(data[name]);
    const items = data[name];
    setState(items.length ? 'done' : 'empty');
    show(items.length ? items : Array.from({ length: 24 }, () => ({ isBlank: true })));
  }

  /** Con pocos, la tira no da la vuelta y se empieza por el medio: ahí va el mejor y los demás a los lados. */
  const centred = new WeakSet();
  function fromCentre(items) {
    const middle = Math.floor(items.length / 2);
    const sorted = [];
    items.forEach((item, index) => { sorted[middle + (index % 2 ? -1 : 1) * Math.ceil(index / 2)] = item; });
    centred.add(sorted);
    return sorted;
  }

  const MESSAGES = {
    loading: ['Buscando animes para ti', ''],
    error: ['AniList no responde', 'Comprueba tu conexión y vuelve a probar.'],
    empty: ['Aún no te conozco', 'Cuando haya algún anime en tu carpeta, aquí saldrán otros que gustan a la misma gente.']
  };

  function setState(state) {
    const page = $('an-discover');
    page.dataset.state = state;
    shown = null;
    const message = MESSAGES[state];
    if (!message) return;
    setTitle(message[0]);
    $('ad-facts').replaceChildren(...(message[1] ? [make('p', '', message[1])] : []));
    const actions = [];
    if (state === 'error') actions.push(button('Volver a probar', 'is-main', load));
    if (state === 'empty') actions.push(button('Ver lo más seguido', 'is-main', () => choose('trending')));
    $('ad-actions').replaceChildren(...actions);
    $('ad-bubble').hidden = true;
  }

  function show(items) {
    list = items.slice();
    pos = target = passed = isLoop() ? 0 : Math.floor(list.length / 2);
    speed = 0;
    panels.forEach(panel => { panel.slot = null; });
    introAt = growAt = Motion.isReduced() ? -1e6 : performance.now();
    growAt += 420;
    wake();
  }

  function close({ restoreFocus = false, isInstant = false } = {}) {
    const page = $('an-discover');
    if (page.hidden || page.classList.contains('is-leaving')) return;
    request += 1;
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(undoTimer);
    $('ad-undo').hidden = true;
    host.setPage(false);
    if (!isInstant) window.playSynth?.('origami');
    const finish = () => { page.hidden = true; page.classList.remove('is-leaving'); };
    if (isInstant || Motion.isReduced()) finish();
    else {
      page.classList.add('is-leaving');
      page.addEventListener('animationend', event => { if (event.target === page && page.classList.contains('is-leaving')) finish(); }, { once: true });
      setTimeout(() => { if (page.classList.contains('is-leaving')) finish(); }, 700);
    }
    if (restoreFocus) opener?.focus({ preventScroll: true });
    opener = null;
  }

  // ---------------------------------------------------------------- la tira
  function buildPanel() {
    const node = make('div', 'ad-panel');
    const inner = make('span', 'ad-in');
    const image = make('img');
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('load', () => node.classList.add('is-loaded'));
    const tone = make('i', 'ad-tone');
    inner.append(image, tone);
    node.append(inner);
    return { node, inner, image, tone, slot: null };
  }

  function measure() {
    const stage = $('ad-stage');
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return;
    const slim = clamp(width * 0.068, 58, 128);
    size = { width, height, slim, open: Math.min(width * 0.44, height * 1.04), anchor: width * (width > 1000 ? 0.37 : 0.42) };
    const count = Math.ceil((width + height * TAN) / (slim + GAP)) + 4;
    while (panels.length < count) panels.push(buildPanel());
    panels.length = count;
    $('ad-strip').replaceChildren(...panels.map(panel => panel.node));
    panels.forEach(panel => {
      panel.slot = null;
      panel.image.style.width = `${size.open + height * TAN * 1.2}px`;
    });
    $('an-discover').style.setProperty('--bubble-x', `${size.anchor + size.open / 2 + height * TAN / 2}px`);
    wake();
  }

  function assign(panel, slot) {
    panel.slot = slot;
    const item = itemAt(slot);
    panel.node.classList.toggle('is-blank', !item?.image);
    panel.node.style.visibility = item ? '' : 'hidden';
    if (!item?.image) { panel.image.removeAttribute('src'); return; }
    if (panel.image.src === item.image) return;
    panel.node.classList.remove('is-loaded');
    panel.node.style.setProperty('--tone', item.color || 'var(--ad-seal)');
    panel.image.src = item.image;
  }

  const openness = distance => (distance < 1 ? Math.cos(distance * Math.PI / 2) ** 2 : 0);

  function draw(now) {
    const { width, height, slim, open: wide, anchor } = size;
    const grow = easeOut((now - growAt) / 620);
    const lean = Motion.isReduced() ? 0 : clamp(speed * 1.5, -15, 15);
    const base = Math.floor(pos);
    const widthOf = slot => slim + (wide - slim) * openness(Math.abs(slot - pos)) * grow;
    const start = anchor - wide / 2 + (wide - slim) * (1 - grow) / 2 - (pos - base) * (slim + GAP);
    const slack = height * TAN + 40;

    const place = (slot, x, w) => {
      const panel = panels[mod(slot, panels.length)];
      if (panel.slot !== slot) assign(panel, slot);
      const f = openness(Math.abs(slot - pos)) * grow;
      const way = mod(slot, 2) ? 1 : -1;
      const enter = 1 - easeOut((now - introAt - Math.abs(slot - pos) * 38) / 640);
      const y = way * (10 * (1 - f) + (height + 260) * enter);
      const { node, inner, image, tone } = panel;
      node.style.width = `${w}px`;
      node.style.transform = `translate3d(${x}px, ${y}px, 0) skewX(${-SLANT - lean}deg)`;
      node.classList.toggle('is-open', f > 0.5);
      inner.style.transform = `skewX(${SLANT + lean}deg)`;
      const full = parseFloat(image.style.width);
      const tall = full / 0.707;
      const scale = Math.max((w + height * TAN * 1.15) / full, height / tall) * 1.03;
      const drift = (slot - pos) * (1 - f) * 7;
      image.style.transform = `translate3d(${w / 2 - full / 2 + drift}px, ${height / 2 - tall / 2 + (tall * scale - height) * 0.32}px, 0) scale(${scale})`;
      tone.style.opacity = 1 - f;
    };

    const used = new Set();
    for (let slot = base, x = start; x < width + slack; slot += 1) {
      const w = widthOf(slot);
      place(slot, x, w);
      used.add(mod(slot, panels.length));
      x += w + GAP;
    }
    for (let slot = base - 1, x = start; x > -slack; slot -= 1) {
      const w = widthOf(slot);
      x -= w + GAP;
      place(slot, x, w);
      used.add(mod(slot, panels.length));
    }
    panels.forEach((panel, index) => { panel.node.style.display = used.has(index) ? '' : 'none'; });
    $('an-discover').style.setProperty('--rush', clamp(Math.abs(speed) / 9, 0, 1).toFixed(3));
  }

  function wake() {
    if (!frame && isOpen()) { last = performance.now(); frame = requestAnimationFrame(tick); }
  }

  function tick(now) {
    frame = 0;
    const step = Math.min(0.032, (now - last) / 1000);
    last = now;
    if (drag) {
      const next = drag.from - (drag.x - drag.startX) / (size.slim + GAP);
      const limited = isLoop() ? next : clamp(next, -0.4, list.length - 0.6);
      speed += ((limited - pos) / Math.max(step, 0.004) - speed) * 0.35;
      pos = limited;
    } else if (Motion.isReduced()) {
      pos = target;
      speed = 0;
    } else {
      speed += ((target - pos) * STIFFNESS - speed * DAMPING) * step;
      pos += speed * step;
    }
    hear();
    const isSettled = !drag && Math.abs(target - pos) < 0.0008 && Math.abs(speed) < 0.01;
    if (isSettled) { pos = target; speed = 0; announced.clear(); }
    draw(now);
    const isReadable = !drag && Math.abs(speed) < CALM && Math.abs(target - pos) < 0.5 && now - introAt > 380;
    $('an-discover').classList.toggle('is-moving', !isReadable);
    if (isReadable) tell(itemAt(target));
    if (!isSettled || now - growAt < 640 || now - introAt < 1500) frame = requestAnimationFrame(tick);
  }

  /** Cada viñeta que pasa por el centro da su nota, como un dedo por las láminas de una kalimba. */
  function hear() {
    const now = Math.round(pos);
    if (now === passed || list[0]?.isBlank) return;
    passed = now;
    if (!announced.delete(now)) window.playTick?.(now);
  }

  function goTo(slot) {
    const next = isLoop() ? slot : clamp(slot, 0, list.length - 1);
    // La de destino suena ya, sin esperar a que la tira llegue
    if (next !== target && next !== passed && window.playTick?.(next)) announced.add(next);
    target = next;
    wake();
  }

  // ---------------------------------------------------------------- lo que se cuenta del anime abierto
  function setTitle(text) {
    const title = $('ad-title');
    title.dataset.size = text.length > 62 ? 's' : text.length > 34 ? 'm' : 'l';
    title.setAttribute('aria-label', text);
    title.replaceChildren(...text.split(/\s+/).flatMap((word, index) => {
      const mask = make('span', 'ad-word');
      mask.setAttribute('aria-hidden', 'true');
      const inner = make('span', '', word);
      inner.style.setProperty('--n', Math.min(index, 9));
      mask.append(inner);
      return [mask, ' '];
    }));
  }

  const DAY = new Intl.DateTimeFormat('es', { weekday: 'long' });

  function whenText(at) {
    const days = Math.round((new Date(at * 1000).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
    if (days < 0) return '';
    return days === 0 ? 'Hoy' : days === 1 ? 'Mañana' : days < 7 ? `El ${DAY.format(at * 1000)}` : `En ${days} días`;
  }

  function bubbleText(item) {
    if (item.why?.length) return ['Porque tienes', item.why.join(' y ')];
    if (item.owned) return ['Es de una serie', 'que ya tienes'];
    const when = item.next && whenText(item.next.at);
    return when ? [when, `sale el episodio ${item.next.episode}`] : null;
  }

  function tell(item) {
    if (!item || item.isBlank || item === shown) return;
    shown = item;
    setTitle(item.title);
    const { score } = Library.parseMeta(item.meta);
    const facts = [
      ['Año', item.year], ['Episodios', item.episodes], ['Nota', score && score.toLocaleString('es', { minimumFractionDigits: 1 })],
      ['Género', item.genres.slice(0, 2).join(', ')]
    ].filter(([, value]) => value);
    $('ad-facts').replaceChildren(...facts.map(([name, value]) => {
      const pair = make('div');
      pair.append(make('dt', '', name), make('dd', '', String(value)));
      return pair;
    }));
    renderActions();
    const words = bubbleText(item);
    const bubble = $('ad-bubble');
    bubble.hidden = !words;
    if (words) bubble.replaceChildren(make('span', '', words[0]), make('b', '', words[1]));
    paint(item);
  }

  /** La página se tiñe con los colores del anime abierto. */
  async function paint(item) {
    const palette = await Library.paletteFor(item.image);
    if (item !== shown) return;
    const page = $('an-discover');
    ['light', 'dark'].forEach(name => {
      if (palette) page.style.setProperty(`--ad-${name}`, palette[name]);
      else page.style.removeProperty(`--ad-${name}`);
    });
  }

  function button(label, className, onClick) {
    const node = make('button', `ad-btn ${className}`, label);
    node.type = 'button';
    node.addEventListener('click', event => onClick(event.detail === 0));
    return node;
  }

  function renderActions() {
    $('ad-actions').replaceChildren(
      button('Abrir su tomo', 'is-main', pick),
      ...(view === 'for_you' ? [button('No me interesa', '', dismiss)] : [])
    );
  }

  function pick(viaKeyboard) {
    const item = shown;
    if (!item) return;
    const box = panels[mod(target, panels.length)].node.getBoundingClientRect();
    const width = Math.min(box.width, box.height * 0.707);
    const rect = new DOMRect(box.left + (box.width - width) / 2, box.top, width, width / 0.707);
    close({ isInstant: viaKeyboard });
    host.choose(item, rect, viaKeyboard);
  }

  /** La viñeta se cae de la página y la siguiente ocupa su hueco. */
  function dismiss() {
    const item = shown;
    const index = list.indexOf(item);
    if (index < 0) return;
    window.playSynth?.('drop');
    window.pyCall('hide_suggestion', item.id, true);
    const old = panels[mod(target, panels.length)].node;
    if (!Motion.isReduced()) {
      const ghost = old.cloneNode(true);
      $('ad-strip').append(ghost);
      ghost.classList.add('is-ghost');
      const from = ghost.style.transform;
      ghost.animate([{ transform: from }, { transform: `translateY(${size.height + 420}px) rotate(13deg) ${from}` }], { duration: 620, easing: 'cubic-bezier(.5, 0, .9, .5)' }).onfinish = () => ghost.remove();
    }
    data[view] = data[view].filter(one => one !== item);
    centred.add(data[view]); // quitar uno no los recoloca
    rebase(data[view], Math.min(index, data[view].length - 1));
    const undo = $('ad-undo');
    undo.hidden = false;
    undo.onclick = () => {
      window.playSynth?.('click');
      window.pyCall('hide_suggestion', item.id, false);
      undo.hidden = true;
      data[view] = [...data[view].slice(0, index), item, ...data[view].slice(index)];
      centred.add(data[view]);
      setState('done');
      rebase(data[view], index);
    };
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undo.hidden = true; }, UNDO_MS);
  }

  function rebase(items, index) {
    if (!items.length) { choose(view); return; }
    list = items.slice();
    pos = target = passed = index;
    speed = 0;
    shown = null;
    panels.forEach(panel => { panel.slot = null; });
    growAt = Motion.isReduced() ? -1e6 : performance.now() + 120;
    wake();
  }

  // ---------------------------------------------------------------- mandos
  function bindStage(stage) {
    stage.addEventListener('pointerdown', event => {
      if (event.button || !list.length || list[0].isBlank) return;
      stage.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, startX: event.clientX, from: pos, moved: false };
      wake();
    });
    stage.addEventListener('pointermove', event => {
      if (!drag) return;
      drag.x = event.clientX;
      if (Math.abs(drag.x - drag.startX) > 5) { drag.moved = true; stage.classList.add('is-dragging'); }
      wake();
    });
    const release = event => {
      if (!drag) return;
      const { moved } = drag;
      drag = null;
      stage.classList.remove('is-dragging');
      if (moved) { goTo(Math.round(pos + clamp(speed, -40, 40) * 0.22)); return; }
      if (event.type === 'pointercancel') { goTo(Math.round(pos)); return; }
      const slot = slotAt(event.clientX, event.clientY);
      if (slot === null) goTo(target);
      else if (slot === target && Math.abs(pos - target) < 0.2) pick(false);
      else goTo(slot);
    };
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      if (list[0]?.isBlank) return;
      wheel += event.deltaY + event.deltaX;
      const steps = Math.trunc(wheel / 80);
      if (steps) { wheel -= steps * 80; goTo(target + steps); }
    }, { passive: false });
  }

  function slotAt(x, y) {
    const box = $('ad-stage').getBoundingClientRect();
    const straight = x - box.left + (y - box.top - size.height / 2) * TAN; // deshace la inclinación
    const hit = panels.find(({ node, slot }) => {
      if (slot === null || node.style.display === 'none' || !itemAt(slot)) return false;
      const left = Number(/translate3d\((-?[\d.]+)px/.exec(node.style.transform)?.[1]);
      return straight >= left && straight <= left + parseFloat(node.style.width);
    });
    return hit ? hit.slot : null;
  }

  function onKey(event) {
    if (event.target.closest('button')) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, PageDown: 5, PageUp: -5 }[event.key];
    if (step) goTo(target + step);
    else if (event.key === 'Enter' && shown) pick(true);
    else return;
    event.preventDefault();
  }

  function init(hooks) {
    host = hooks;
    $('an-discover').addEventListener('keydown', onKey);
    bindStage($('ad-stage'));
    $('ad-views').querySelectorAll('button').forEach(node => node.addEventListener('click', () => {
      window.playSynth?.('sweep');
      if (data) choose(node.dataset.view);
    }));
    $('ad-close').addEventListener('click', event => close({ restoreFocus: event.detail === 0 }));
    $('ad-calendar').addEventListener('click', event => { close({ isInstant: true }); host.openCalendar(event.detail === 0); });
    new ResizeObserver(() => { if (isOpen()) measure(); }).observe($('ad-stage'));
  }

  /** Lo pide sin abrir la página: así ya está listo al entrar y su botón enseña portadas. */
  async function preload() {
    if (isOpen()) return;
    const fresh = await window.pyCall('get_discover', await host.titles());
    if (!fresh || isOpen()) return;
    data = fresh;
    isStale = false;
    host.onData();
  }

  /** Lo que haya cambiado en la carpeta cambia también lo recomendado. */
  function forget() { isStale = true; }

  return { init, open, close, isOpen, forget, preload, sample: () => data?.for_you?.slice(0, 3) || [] };
})();
