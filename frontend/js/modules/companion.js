/**
 * Aurion - Tarjeta flotante
 *
 * Los pasos que se hacen en el navegador encogen Aurion a una tarjeta por encima de todo:
 * las instrucciones siguen a la vista. Al terminar, la ventana vuelve a su tamaño.
 */
window.Companion = (function () {
  let owner = '';   // quién la ha pedido: el asistente o el tutorial
  let turn = 0;

  const isOn = () => !!owner;

  function show(who, width, height) {
    if (owner === who) return;
    owner = who;
    turn += 1;
    document.body.classList.add('is-companion');
    window.pyCall('enter_companion', width, height);
  }

  async function hide(who) {
    if (owner !== who) return;
    owner = '';
    const mine = ++turn;
    // La tarjeta sigue pintada hasta que la ventana ha crecido: así no se ve la aplicación apretada
    try { await window.pyCall('leave_companion'); } catch (error) { console.warn('[Aurion] No se pudo restaurar la ventana:', error); }
    if (mine === turn) document.body.classList.remove('is-companion');
  }

  /** Convierte una zona en asa para mover la ventana; los botones que tenga dentro siguen funcionando. */
  function bindHandle(node) {
    node?.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('button, a, input, select, [data-no-drag]')) return;
      window.pyCall('move_window');
    });
  }

  return { show, hide, isOn, bindHandle };
})();
