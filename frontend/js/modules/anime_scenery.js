/**
 * Aurion - Fondo vivo de Anime
 * Muestra la ilustración de una serie detrás de la sección y funde a la siguiente cuando
 * cambia. La deriva lenta es CSS (solo transform), así que en reposo no ejecuta JavaScript.
 */
window.AnimeScenery = (function () {
  let host = null;
  let wanted = '';
  let timer = 0;

  function show(url, delay = 0) {
    if (!host || url === wanted) return;
    wanted = url;
    clearTimeout(timer);
    timer = setTimeout(() => swap(url), delay);
  }

  async function swap(url) {
    let image = null;
    if (url) {
      image = new Image();
      image.alt = '';
      image.src = url;
      // Se decodifica antes de entrar para que el fundido no dé tirones
      try { await image.decode(); } catch (_) { return; }
    }
    if (url !== wanted) return;

    [...host.children].forEach(old => {
      old.classList.remove('is-on');
      setTimeout(() => old.remove(), 1300);
    });
    if (!image) return;
    const layer = document.createElement('div');
    layer.className = `an-scenery-art${image.naturalWidth < image.naturalHeight ? ' is-cover' : ''}`;
    layer.append(image);
    host.append(layer);
    void layer.offsetWidth;
    layer.classList.add('is-on');
  }

  return { init(element) { host = element; }, show };
})();
