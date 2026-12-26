/**
 * Deslizar, igual en toda la app: la rueda va suave, se puede arrastrar con el ratón como en un móvil
 * y al soltar sigue un poco. Vale para cualquier zona que se desplace, sin tener que apuntarla.
 *   data-fade     difumina el lado por el que queda algo por ver (por defecto, en filas horizontales)
 *   data-snap     al parar encaja en el elemento más cercano
 *   data-swipe    no se desplaza: avisa con un evento «swipe» (1 o -1) cada tantos píxeles
 *   data-no-drag  no se arrastra desde aquí
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.Glide = api; api.listen(root); }
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const COAST = 0.36;           // segundos: lo que tarda en frenar al soltar
  const WHEEL = 13;             // fuerza con la que se sigue a la rueda
  const FINE_WHEEL = 30;        // panel táctil: ya viene suave de fábrica
  const THRESHOLD = 6;          // píxeles hasta que un clic pasa a ser un arrastre
  const LATCH_MS = 300;         // girando seguido no se salta de una lista a otra
  const NOT_HERE = 'input, textarea, select, [contenteditable="true"], [draggable="true"], [role="slider"], [data-no-drag], .win-grip';

  // ---------------------------------------------------------------- física
  /** Muelle sin rebote: conserva la velocidad que llevaba, así que se puede cambiar de destino a mitad. */
  function step({ pos, v, target, force }, dt) {
    const gap = pos - target;
    const push = (v + force * gap) * dt;
    const fade = Math.exp(-force * dt);
    return { pos: target + (gap + push) * fade, v: (v - force * push) * fade };
  }

  /** Dónde se para lo que se suelta a esa velocidad. Si llega al final frena antes, sin golpe. */
  function coast(pos, v, max, snap = (value) => value) {
    const target = Math.max(0, Math.min(snap(pos + v * COAST), max));
    return { target, force: Math.min(14, Math.max(1 / COAST, Math.abs(v) / Math.max(1, Math.abs(target - pos)))) };
  }

  /** Velocidad de la mano al soltar, en píxeles por segundo. Si se había parado, ninguna. */
  function speedOf(samples, now) {
    const recent = samples.filter(([time]) => now - time < 100);
    if (recent.length < 2 || now - recent.at(-1)[0] > 50) return 0;
    const [from, to] = [recent[0], recent.at(-1)];
    const speed = (to[1] - from[1]) / Math.max(8, to[0] - from[0]) * 1000;
    return Math.abs(speed) < 80 ? 0 : Math.max(-6000, Math.min(6000, speed));
  }

  // ---------------------------------------------------------------- zonas
  const AXES = {
    x: { at: 'scrollLeft', full: 'scrollWidth', view: 'clientWidth', style: 'overflowX', start: 'offsetLeft' },
    y: { at: 'scrollTop', full: 'scrollHeight', view: 'clientHeight', style: 'overflowY', start: 'offsetTop' }
  };
  const maxOf = (el, axis) => el[AXES[axis].full] - el[AXES[axis].view];
  const scrolls = (el, axis) => maxOf(el, axis) > 8 && /auto|scroll/.test(getComputedStyle(el)[AXES[axis].style]);

  /** Lo que rodea a un elemento, de dentro afuera. */
  function* around(node) {
    for (let el = node instanceof Element ? node : node?.parentElement; el && el !== document.body; el = el.parentElement) yield el;
  }

  function snapper(el, axis) {
    if (!('snap' in el.dataset)) return undefined;
    const { start } = AXES[axis];
    const stops = [...el.children].map((child) => child[start] - el.children[0][start]);
    return (value) => (value >= maxOf(el, axis) - 1 ? value : stops.reduce((best, stop) => (Math.abs(stop - value) < Math.abs(best - value) ? stop : best), 0));
  }

  // ---------------------------------------------------------------- movimiento
  const moving = new Map();     // zona → { axis, pos, v, target, force, last }
  let frame = 0;
  let before = 0;
  const isStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  function run(now) {
    const dt = Math.max(0.001, (now - before) / 1000);
    before = now;
    for (const [el, one] of moving) {
      const { at } = AXES[one.axis];
      // Otro lo ha movido (una flecha, el teclado): manda él
      if (!el.isConnected || Math.abs(el[at] - one.last) > 2) { finish(el); continue; }
      Object.assign(one, step(one, dt));
      const isDone = Math.abs(one.target - one.pos) < 0.5 && Math.abs(one.v) < 10;
      if (isDone) one.pos = one.target;
      el[at] = one.pos;
      one.last = el[at];
      if (isDone || Math.abs(one.last - one.pos) > 1.5) finish(el);
    }
    frame = moving.size ? requestAnimationFrame(run) : 0;
  }

  function finish(el) {
    moving.delete(el);
    el.dispatchEvent(new Event('glideend'));
  }

  function send(el, axis, { target, force, v }) {
    const known = moving.get(el);
    const same = known?.axis === axis ? known : null;
    const pos = same ? same.pos : el[AXES[axis].at];
    if (isStill()) { moving.delete(el); el[AXES[axis].at] = target; return; }
    moving.set(el, { axis, pos, v: v ?? same?.v ?? 0, target, force, last: el[AXES[axis].at] });
    if (!frame) { before = performance.now(); frame = requestAnimationFrame(run); }
  }

  /** Lleva una zona a un sitio, con el mismo movimiento que la rueda. */
  function to(el, axis, value) {
    send(el, axis, { target: Math.max(0, Math.min(value, maxOf(el, axis))), force: 11 });
  }

  /** Trae a la vista un hijo de una fila, con un poco del siguiente. */
  function reveal(el, child, peek = 48) {
    if (!child) return;
    const box = el.getBoundingClientRect();
    const its = child.getBoundingClientRect();
    const now = el.scrollLeft;
    if (its.left < box.left + peek) to(el, 'x', now + its.left - box.left - peek);
    else if (its.right > box.right - peek) to(el, 'x', now + its.right - box.right + peek);
  }

  // ---------------------------------------------------------------- rueda
  let latch = { el: null, axis: '', time: 0, timer: 0 };

  function findForWheel(event, dx, dy) {
    if (event.timeStamp - latch.time < LATCH_MS && latch.el?.contains(event.target)) return latch;
    const isSide = Math.abs(dx) > Math.abs(dy);
    for (const el of around(event.target)) {
      if (el.matches('textarea, select')) return null;
      // La rueda normal también mueve lo que solo va de lado
      for (const axis of isSide ? ['x'] : ['y', 'x']) {
        const delta = isSide ? dx : dy;
        const at = moving.get(el)?.target ?? el[AXES[axis].at];
        if (scrolls(el, axis) && (delta > 0 ? at < maxOf(el, axis) - 1 : at > 1)) return { el, axis };
      }
    }
    return null;
  }

  function onWheel(event) {
    // Lo que usa la rueda para otra cosa (un número, el mes) ya la ha atendido
    if (event.defaultPrevented || event.ctrlKey) return;
    const unit = event.deltaMode === 1 ? 34 : event.deltaMode === 2 ? innerHeight * 0.8 : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    const found = findForWheel(event, dx, dy);
    if (!found) return;
    event.preventDefault();
    const { el, axis } = found;
    const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    clearTimeout(latch.timer);
    latch = { el, axis, time: event.timeStamp, timer: 0 };
    const now = moving.get(el);
    const pos = el[AXES[axis].at];
    // Varios giros seguidos se suman; al cambiar de sentido se empieza desde donde está
    const from = now?.axis === axis && Math.sign(now.target - pos) === Math.sign(delta) ? now.target : pos;
    const limit = (value) => Math.max(0, Math.min(value, maxOf(el, axis)));
    send(el, axis, { target: limit(from + delta), force: Math.abs(delta) < 50 ? FINE_WHEEL : WHEEL });
    const snap = snapper(el, axis);
    if (snap) latch.timer = setTimeout(() => send(el, axis, { target: limit(snap(moving.get(el)?.target ?? el[AXES[axis].at])), force: WHEEL }), 150);
  }

  // ---------------------------------------------------------------- arrastrar
  let press = null;             // el botón está abajo: { id, x, y, zones, drag, isCaught }
  let mutedUntil = 0;           // el clic que llega al soltar un arrastre no pulsa nada

  /** Las zonas de cada eje, de dentro afuera. */
  function findForDrag(target) {
    const zones = { x: [], y: [] };
    for (const el of around(target)) {
      // Lo que se mueve con el dedo por su cuenta: una tirilla, un mando, el carrusel
      if (getComputedStyle(el).touchAction === 'none') return zones;
      if (el.dataset.swipe) zones.x.push({ el, size: Number(el.dataset.swipe) });
      for (const axis of ['x', 'y']) if (scrolls(el, axis)) zones[axis].push({ el });
    }
    return zones;
  }

  function onDown(event) {
    press = null;
    if (event.button !== 0 || event.pointerType !== 'mouse' || !(event.target instanceof Element) || event.target.closest(NOT_HERE)) return;
    const { target } = event;
    // La barra de desplazamiento es del navegador
    const box = target.getBoundingClientRect();
    if (event.clientX - box.left - target.clientLeft >= target.clientWidth && target.scrollHeight > target.clientHeight + 1) return;
    if (event.clientY - box.top - target.clientTop >= target.clientHeight && target.scrollWidth > target.clientWidth + 1) return;
    const zones = findForDrag(target);
    if (!zones.x.length && !zones.y.length) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, zones, drag: null, isCaught: false };
    // Tocar lo que se está deslizando lo para, y ese toque no pulsa nada
    for (const { el } of [...zones.x, ...zones.y]) {
      const one = moving.get(el);
      if (!one) continue;
      press.isCaught ||= Math.abs(one.target - one.pos) > 24;
      finish(el);
    }
  }

  function onMove(event) {
    if (!press || event.pointerId !== press.id) return;
    if (!(event.buttons & 1)) { onUp(event); return; }
    if (!press.drag) begin(event);
    const { drag } = press;
    if (!drag) return;
    const hand = drag.axis === 'x' ? event.clientX : event.clientY;
    if (drag.size) {
      const steps = Math.trunc((drag.hand - hand) / drag.size);
      if (steps) { drag.hand -= steps * drag.size; drag.el.dispatchEvent(new CustomEvent('swipe', { detail: Math.sign(steps) })); }
      return;
    }
    drag.el[AXES[drag.axis].at] = drag.from + drag.hand - hand;
    drag.samples.push([event.timeStamp, hand]);
    if (drag.samples.length > 12) drag.samples.shift();
  }

  /** El arrastre empieza cuando la mano va claramente hacia un lado por el que hay algo que mover. */
  function begin(event) {
    const way = { x: press.x - event.clientX, y: press.y - event.clientY };
    const far = { x: Math.abs(way.x), y: Math.abs(way.y) };
    const axis = ['x', 'y'].find((each) => press.zones[each].length && far[each] > THRESHOLD && far[each] >= far[each === 'x' ? 'y' : 'x'] * 0.8);
    if (!axis) return;
    // Una lista que ya está al final deja pasar el gesto a la que la contiene
    const canMove = ({ el, size }) => size || (way[axis] > 0 ? el[AXES[axis].at] < maxOf(el, axis) - 1 : el[AXES[axis].at] > 1);
    const { el, size } = press.zones[axis].find(canMove) || press.zones[axis][0];
    if (!el.isConnected) { press = null; return; }
    press.drag = { el, axis, size, from: el[AXES[axis].at], hand: axis === 'x' ? event.clientX : event.clientY, samples: [] };
    // Con la captura, lo de debajo deja de reaccionar al ratón mientras se arrastra
    try { el.setPointerCapture(press.id); } catch (_) { /* el botón ya no está abajo */ }
    getSelection()?.removeAllRanges();
    if (document.activeElement?.matches('button, a, [tabindex]')) document.activeElement.blur();
    document.documentElement.classList.add('is-gliding');
  }

  function onUp(event) {
    if (!press || event.pointerId !== press.id) return;
    const { drag, isCaught, x, y } = press;
    const isFar = Math.hypot(event.clientX - x, event.clientY - y) > THRESHOLD * 2;
    press = null;
    document.documentElement.classList.remove('is-gliding');
    // Tampoco si ha tirado hacia un lado por el que no había nada que mover
    if (drag || isCaught || isFar) mutedUntil = event.timeStamp + 60;
    if (!drag || drag.size || event.type === 'pointercancel') return;
    const { el, axis } = drag;
    const pos = el[AXES[axis].at];
    const v = isStill() ? 0 : -speedOf(drag.samples, event.timeStamp);
    const snap = snapper(el, axis);
    if (v || snap) send(el, axis, { ...coast(pos, v, maxOf(el, axis), snap), v });
    else el.dispatchEvent(new Event('glideend'));
  }

  function onClick(event) {
    // Con el teclado (detail 0) no hay arrastre que valga
    if (!event.detail || event.timeStamp > mutedUntil) return;
    mutedUntil = 0;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // ---------------------------------------------------------------- bordes
  /** Dice por qué lados quedan cosas; el CSS los difumina. */
  function fade(el) {
    const { scrollLeft: left, scrollTop: top } = el;
    const sides = { left, right: maxOf(el, 'x') - left, top, bottom: maxOf(el, 'y') - top };
    Object.entries(sides).forEach(([side, more]) => el.style.setProperty(`--more-${side}`, more > 2 ? '46px' : '0px'));
  }

  function listen(root) {
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('pointerdown', onDown, true);
    root.addEventListener('pointermove', onMove, true);
    root.addEventListener('pointerup', onUp, true);
    root.addEventListener('pointercancel', onUp, true);
    root.addEventListener('click', onClick, true);
    // Las carátulas y los enlaces no se sacan de la ventana al arrastrar
    root.addEventListener('dragstart', (event) => { if (press && !event.target.closest?.('[draggable="true"]')) event.preventDefault(); }, true);
    root.document.addEventListener('scroll', ({ target }) => { if (target.dataset && 'fade' in target.dataset) fade(target); }, { capture: true, passive: true });
    root.addEventListener('DOMContentLoaded', () => {
      const sizes = new ResizeObserver((entries) => entries.forEach(({ target }) => fade(target)));
      root.document.querySelectorAll('[data-fade]').forEach((el) => {
        sizes.observe(el);
        new MutationObserver(() => fade(el)).observe(el, { childList: true, attributes: true, attributeFilter: ['hidden'] });
      });
    });
  }

  return { listen, to, reveal, fade, isMoving: (el) => moving.has(el) || press?.drag?.el === el, step, coast, speedOf };
});
