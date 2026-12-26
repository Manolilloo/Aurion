/**
 * Aurion - Una serie entera de una web
 *
 * Cada web corta las series a su manera. Python compara ese reparto con el de AniList y aquí se
 * guarda la respuesta: a qué entrega, temporada y número corresponde cada episodio de la web.
 * `web` es { title, layout: [{ season, first, last }] }; un episodio llega con su temporada y su número.
 */
window.SeriesPlan = (function () {
  const RETRY_MS = 60000; // sin respuesta de AniList no se insiste con cada episodio
  const MAX_EPISODES = 3000;
  const known = new Map();

  const nameOf = (web) => `web:${web.title.toLowerCase()}`;
  const slot = (season, episode) => `${season}:${episode}`;

  async function askPython(web, animeId) {
    const episodes = web.layout.flatMap(({ season, first, last }) => Array.from({ length: last - first + 1 }, (_, index) => [season, first + index]));
    if (!episodes.length || episodes.length > MAX_EPISODES) return null;
    const plan = await window.pyCall('plan_episodes', web.title, web.layout, episodes, animeId);
    if (!plan?.entries?.length) return null;
    const places = new Map();
    episodes.forEach(([season, episode], index) => { if (plan.places[index]) places.set(slot(season, episode), plan.places[index]); });
    return { ...plan, list: plan.list || [], places };
  }

  /** El reparto de esa web, o null si AniList no contesta o no conoce la serie. */
  async function ask(web, animeId = null) {
    const key = JSON.stringify([web.title, web.layout, animeId]);
    const last = known.get(key);
    if (last && Date.now() < last.until) return last.answer;
    const answer = Promise.resolve().then(() => askPython(web, animeId)).catch(() => null);
    const entry = { answer, until: Infinity };
    known.set(key, entry);
    if (!(await answer)) entry.until = Date.now() + RETRY_MS;
    return answer;
  }

  /** Dónde va un episodio. Si AniList no llega hasta él, se queda como lo numera la web. */
  function placeOf(plan, season, episode) {
    const [entry, realSeason, realEpisode] = plan.places.get(slot(season, episode)) || [0, season, episode];
    return { entry, season: realSeason, episode: realEpisode };
  }

  /** Los episodios juntos por temporada, en orden: [{ season, entry, links }] */
  function seasonsOf(links) {
    const found = new Map();
    links.forEach((link) => {
      const key = slot(link.place.season, link.place.entry);
      if (!found.has(key)) found.set(key, { season: link.place.season, entry: link.place.entry, links: [] });
      found.get(key).links.push(link);
    });
    const list = [...found.values()].sort((a, b) => a.season - b.season || a.entry - b.entry);
    list.forEach((each) => each.links.sort((a, b) => a.episode - b.episode));
    return list;
  }

  return { ask, nameOf, placeOf, seasonsOf };
})();
