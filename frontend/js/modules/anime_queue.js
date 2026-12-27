/**
 * Aurion - La cola de Anime, con varias series
 *
 * Los episodios de una serie comparten el mismo objeto `series`, que dice en qué carpeta van:
 * { id, title, altTitle, image, banner, meta, color, season, single, own, names }. `own` es la temporada que
 * le corresponde y `names`, cómo la llaman las webs. Cambiar la temporada de una serie mueve todos
 * sus episodios y ninguno de las demás. `volumes` son las temporadas de una serie que AniList guarda
 * entera, como One Piece: [{ season, first, last }]. Las funciones puras se prueban con Node.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AnimeQueue = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  const NO_TITLE = 'Esperando consulta...';

  const coverOf = background => String(background || '').match(/^url\(["']?(https:\/\/[^"')]+)["']?\)$/i)?.[1] || '';
  const episodeOf = title => {
    const match = String(title || '').match(/ - Ep (\d+)/i);
    return match ? parseInt(match[1], 10) : null;
  };

  /** La serie puesta en la caja, o null si no hay ninguna. */
  function active(state) {
    if (!state.title || state.title === NO_TITLE) return null;
    // La que se recupera al arrancar aún no tiene su objeto
    if (state.series?.title !== state.title) {
      state.series = {
        title: state.title, altTitle: state.altTitle || '', image: coverOf(state.bg), banner: '', meta: state.tags || '', color: '',
        season: state.season || 1, single: Boolean(state.singleSeason), own: null, names: []
      };
    }
    return state.series;
  }

  /** La activa y las que tienen episodios en la cola, sin repetir. */
  const all = state => [...new Set([active(state), ...state.queue.map(task => task.series)])].filter(Boolean);

  /** Los episodios juntos por serie, en el orden en que llegó cada una. */
  function groups(queue) {
    const found = new Map();
    queue.forEach(task => {
      if (!found.has(task.series)) found.set(task.series, []);
      found.get(task.series).push(task);
    });
    return [...found].map(([series, tasks]) => ({ series, tasks }));
  }

  /** La misma serie y temporada si ya está puesta o en la cola; si no, una nueva. */
  function enter(state, item, season) {
    const known = all(state).find(series => series.title === item.title && series.season === season);
    if (known) return known;
    return {
      id: item.id || 0, title: item.title, altTitle: item.alt_title || '', image: item.image || '', banner: item.banner || '', meta: item.meta || '', color: item.color || '',
      season, single: season === 1 && Boolean(state.singleSeason), own: null, names: [], volumes: item.volumes || []
    };
  }

  /** La temporada a la que pertenece un episodio numerado de corrido, o 0 si no se sabe. */
  const volumeOf = (volumes, episode) =>
    (volumes || []).find(volume => episode >= volume.first && (!volume.last || episode <= volume.last))?.season || 0;

  /** El episodio 1100 de One Piece va a la temporada 22 aunque en la caja esté puesta otra. */
  function placeIn(state, series, episode) {
    const season = series.single ? 0 : volumeOf(series.volumes, episode);
    if (!season || season === series.season) return series;
    const { altTitle, names, own, ...item } = series;
    const other = enter(state, { ...item, alt_title: altTitle }, season);
    names.forEach(name => { if (!other.names.includes(name)) other.names.push(name); });
    return other;
  }

  /** Averigua las temporadas de una serie larga y las guarda en ella. */
  async function loadVolumes(item) {
    if (Array.isArray(item.volumes)) return item.volumes;
    if (!item.id) return [];
    const found = await Promise.resolve(root.pyCall?.('get_volumes', item.id, item.episodes ?? null)).catch(() => null);
    if (Array.isArray(found)) item.volumes = found; // sin respuesta se vuelve a preguntar
    return item.volumes || [];
  }

  /** Dos episodios de una serie no comparten número: el repetido pasa al siguiente libre. */
  const freeEpisode = (taken, episode) => taken.includes(episode) ? Math.max(...taken) + 1 : episode;

  const episodesIn = (queue, series) => queue.filter(task => task.series === series).map(task => episodeOf(task.title)).filter(number => number !== null);

  /** La temporada que se cambia a mano es la de la serie activa y la de sus episodios. */
  function follow(state) {
    const series = active(state);
    if (series) Object.assign(series, { season: state.season, single: Boolean(state.singleSeason) });
  }

  /** Lo que recibe Python: cada episodio con los datos de su carpeta. */
  const forDownload = tasks => tasks.map(task => !task.series ? task : {
    ...task, series: { id: task.series.id || null, title: task.series.title, season: task.series.season, single: task.series.single, cover: task.series.image }
  });

  /** Pone una serie en la caja sin tocar la cola. */
  function show(series) {
    const state = root.modeStates.anime;
    state.series = series;
    root.expandCenterWorkspace?.();
    root.setStepperValue?.('cfg-season', series.season, 0);
    state.season = series.season;
    state.singleSeason = series.single;
    const single = root.document?.getElementById('cfg-single-season');
    if (single) single.checked = series.single;
    root.document?.body.classList.toggle('is-single-season', series.single);
    root.updatePoster?.(series.image, series.title, series.meta);
    state.title = series.title;
    state.altTitle = series.altTitle;
    root.setUnifiedTitle?.(series.title);
    root.saveCurrentState?.();
  }

  return { episodeOf, active, all, groups, enter, freeEpisode, episodesIn, volumeOf, placeIn, loadVolumes, follow, forDownload, show };
});
