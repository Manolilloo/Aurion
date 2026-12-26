/*
 * Algunas webs escuchan cualquier clic de la ventana para abrir publicidad, también los que van a la barra.
 * Los que caen en ella se paran antes de que los vean, y el clic se repite ya dentro, donde la web no llega.
 * Para eso hay que apuntarse antes que la página: entra sola al empezar a cargar. Sin barra no hace nada.
 */
globalThis.AurionGuard ??= (() => {
  const bars = new WeakMap();    // la barra → lo que tiene dentro
  const ownClicks = new WeakSet();

  function keepFromPage(event) {
    const root = bars.get(event.target);
    if (!root || !event.isTrusted) return;
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    event.preventDefault();
    // Con el teclado no hay sitio: vale lo que tenga el foco
    const inner = event.detail ? root.elementFromPoint(event.clientX, event.clientY) : root.activeElement;
    if (!inner) return;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, detail: event.detail });
    ownClicks.add(click);
    setTimeout(() => inner.dispatchEvent(click));
  }

  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend', 'click', 'auxclick']) {
    window.addEventListener(type, keepFromPage, { capture: true, passive: type.startsWith('touch') });
  }
  return { bars, isReal: (event) => event.isTrusted || ownClicks.has(event) };
})();
