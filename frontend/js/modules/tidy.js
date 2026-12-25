/**
 * Aurion - Limpieza de memoria
 *
 * El navegador interno acumula imágenes y restos mientras le sobre memoria. Cuando se deja de
 * tocar Aurion unos segundos se le pide que los suelte, así no se nota.
 */
(function () {
  const QUIET_MS = 7000;
  const EVERY_MS = 20000;
  let timer = 0, last = -EVERY_MS, isDirty = false;

  async function tidy() {
    if (document.hidden) return;   // minimizado, de eso ya se encarga la ventana
    const wait = last + EVERY_MS - performance.now();
    if (wait > 0) { timer = setTimeout(tidy, wait); return; }
    last = performance.now();
    isDirty = false;
    await window.pyCall?.('trim_memory');
    window.gc?.({ type: 'major', execution: 'async' });
  }

  function touched() {
    isDirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => isDirty && tidy(), QUIET_MS);
  }

  for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) addEventListener(name, touched, { passive: true, capture: true });
  touched();   // también al terminar de abrirse
})();
