/**
 * Aurion - Panel de opciones de Anime
 * Dibuja el «taller»: cuántos tomos bajan a la vez, en cuántos trozos y cómo quedará
 * guardado el episodio. Solo pinta; elegir una opción sigue pasando por la cabina.
 */
window.AnimeOptions = (function () {
  const WORDS = {
    fmt: { mkv: 'Varios audios y subtítulos', mp4: 'Compatible con casi todo' },
    simul: { 1: 'De una en una', 4: 'Varias', 8: 'Muchas' },
    threads: { 4: 'Pocos', 8: 'Medio', 16: 'Muchos' }
  };
  const $ = id => document.getElementById(id);
  const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  let drawn = '';

  function span(className, text) {
    const node = document.createElement('span');
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function dress(key, button) {
    const { value } = button.dataset;
    button.className = 'an-choice';
    button.setAttribute('aria-label', `${key === 'fmt' ? value.toUpperCase() : value}. ${WORDS[key][value]}`);
    button.title = WORDS[key][value];
    button.replaceChildren(span('an-choice-main', key === 'fmt' ? value.toUpperCase() : value), span('an-choice-note', WORDS[key][value]));
  }

  /** Un tomo por descarga; las líneas de cada uno son sus fragmentos. */
  function drawPress(simul, threads, fmt) {
    const key = `${simul}|${threads}|${fmt}`;
    if (key === drawn) return;
    drawn = key;
    const row = $('an-press-row');
    row.dataset.simul = simul;
    row.style.setProperty('--parts', threads);
    row.replaceChildren(...Array.from({ length: Number(simul) || 1 }, (_, index) => {
      const book = span('an-press-book');
      book.style.setProperty('--i', index);
      const pages = span('an-press-pages');
      pages.append(document.createElement('i'));
      book.append(pages, span('an-press-tag', fmt.toUpperCase()));
      return book;
    }));
  }

  const safeName = title => title.replace(/[<>:"/\\|?*]/g, '').replace(/\s+/g, ' ').trim();

  function render(data, { running, disk, averageBytes }) {
    drawPress(data.simul, data.threads, data.fmt);
    set($('an-press-text'), running
      ? 'Podrás cambiarlo cuando termine la descarga.'
      : `${data.simul === '1' ? '1 episodio a la vez' : `${data.simul} episodios a la vez`}, cada uno en ${data.threads} trozos`);

    const name = safeName(data.title || 'Serie');
    const season = String(data.season).padStart(2, '0');
    set($('an-tree-folder'), data.single ? name : `${name} › Temporada ${data.season}`);
    set($('an-tree-file'), `${name} - S${season}E01`);
    set($('an-tree-ext'), `.${data.fmt}`);
    $('an-tree').classList.toggle('has-cover', data.saveCover);

    const free = $('an-disk-more');
    const fits = disk && data.dir && averageBytes > 0 ? Math.floor(disk.free_gb * 1073741824 / averageBytes) : 0;
    set(free, fits ? `Caben unos ${fits.toLocaleString('es')} episodios como los tuyos` : '');

    const isReady = localStorage.getItem('aurion_extension_configured') === 'true';
    $('an-ext-row').classList.toggle('is-ready', isReady);
    const linked = window.ExtensionSetup.names();
    set($('an-ext-state'), linked.length ? `Puesta en ${linked.join(' y ')}` : isReady ? 'Lista para traer episodios' : 'Sin configurar todavía');
    set($('an-ext'), isReady ? 'Navegadores' : 'Conectar');
  }

  return { dress, render };
})();
