/**
 * Aurion - Qué ha pasado con un episodio que no ha bajado y cómo se arregla
 *
 * Python dice el motivo (core/stream_links.py) y aquí se convierte en una frase y en los botones que
 * de verdad lo resuelven, el más útil primero. Sin pantalla: se prueba con Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AnimeFailures = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const FAILED = new Set(['Error', 'Fallo al descargar', 'Stream inválido']);
  const BY_HAND = 'Queda Filemoon, que pide un clic tuyo: ábrelo en la web, dale a sus dos plays y pulsa Enviar. Cambiará este.';
  const OTHER = 'Ábrelo en la web y envíalo con otro reproductor u otro idioma: cambiará este.';
  const REASONS = {
    missing: ['Enlace caducado', OTHER, ['open', 'retry']],
    offline: ['Sin conexión', 'Internet se ha cortado o la web no contesta. Prueba otra vez.', ['retry', 'open']],
    incomplete: ['Llega incompleto', 'El reproductor corta el vídeo antes del final. Prueba otra vez o usa otro.', ['retry', 'open']],
    not_a_video: ['No era un vídeo', OTHER, ['open', 'retry']],
    different: ['No coincide', `Los reproductores dan vídeos distintos. ${OTHER}`, ['open', 'retry']],
    quota: ['Mega no da más por hoy', OTHER, ['open', 'retry']],
    busy: ['La web pide un descanso', 'Le han llegado demasiadas peticiones. Prueba otra vez en un cuarto de hora.', ['retry', 'open']],
    no_space: ['Disco lleno', 'Libera espacio o guarda los episodios en otro disco.', ['folder', 'retry']]
  };

  const isFailed = (task) => FAILED.has(task.status);
  const listOf = (names) => names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names.join('');
  const isWeb = (url) => /^https?:\/\//i.test(url || '');
  /** La página de la web, donde se elige otro reproductor. */
  const pageOf = (task) => [task.webUrl, task.pageUrl].find(isWeb) || '';

  /** { text: el motivo, why: qué hacer, actions: ['open' | 'retry' | 'folder'] } */
  function explain(task) {
    const [text, why, actions] = REASONS[task.reason] || ['No ha bajado', 'Prueba otra vez. Si sigue igual, usa otro reproductor.', ['retry', 'open']];
    const tried = [...new Set([...(task.tried || []), task.source].filter(Boolean))];
    const isShared = tried.length > 1 && task.reason !== 'no_space';
    const canOpen = Boolean(task.byHand) && !['no_space', 'offline'].includes(task.reason);
    return {
      text,
      why: isShared ? `No va ninguno: ${listOf(tried)}. ${canOpen ? BY_HAND : OTHER}` : canOpen ? BY_HAND : why,
      actions: ((isShared || canOpen) && task.reason !== 'offline' ? ['open', 'retry'] : actions).filter((action) => action !== 'open' || pageOf(task))
    };
  }

  const samePage = (url) => String(url || '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  /** El que falló y salió de esta misma página: lo que se envíe desde ella es para él, se llame como se llame. */
  const fromPage = (queue, url) => (isWeb(url) && queue.find((task) => isFailed(task) && samePage(task.webUrl) === samePage(url))) || null;

  /** El mismo episodio, si había fallado o se canceló: lo nuevo lo sustituye en vez de ir detrás. */
  const replaceable = (queue, series, episode, episodeOf) => queue.find((task) =>
    task.series === series && episodeOf(task.title) === episode && (isFailed(task) || task.status === 'Cancelado')) || null;

  return { isFailed, explain, listOf, pageOf, replaceable, fromPage };
});
