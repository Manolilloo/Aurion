/**
 * Aurion - Viñetas del tomo abierto.
 * Empiezan con la ilustración de la serie y pasan a fotogramas de sus episodios según van llegando.
 * La viñeta grande cambia de escena con cada sitio que se señala.
 */
(function () {
  const BIG = 3;                 // las tres primeras son fijas; la grande se turna con el resto
  const SOFT_WIDTH = 600;        // por debajo, en grande se ve borroso: más trama de imprenta
  const OPENING_MS = 1500;       // la ilustración grande pesa: no se pinta con el tomo a medio abrir
  const cache = new Map();       // serie y temporada → promesa con las direcciones
  let shots = [];                // las viñetas, en orden de lectura
  let reel = [];                 // imágenes ya cargadas para la grande
  let visit = 0;
  let wanted = 0;
  let glide = [];                // mueven las escenas con el puntero

  const sceneOf = shot => shot.firstElementChild;

  function picture(url) {
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = url;
    return image;
  }

  /** Pone una escena encima de la que había y retira la vieja cuando ya no se ve. */
  function place(shot, image) {
    const scene = sceneOf(shot);
    if (scene.lastElementChild === image) return;
    const old = [...scene.children];
    image.className = old.length ? 'is-in' : '';
    scene.append(image);
    setTimeout(() => old.forEach(node => node !== scene.lastElementChild && node.remove()), 420);
  }

  /** { art, shots } de una serie. Se pregunta una vez; puede pedirse antes de abrir el tomo. */
  function ask(id, season) {
    if (!Number.isInteger(id) || id <= 0) return Promise.resolve(null);
    const key = `${id}/${season}`;
    if (!cache.has(key)) {
      cache.set(key, Promise.resolve(window.pyCall('get_anime_scenes', id, season)).then(found => {
        if (!found?.shots?.length) cache.delete(key); // quizá no había red
        return found;
      }).catch(() => { cache.delete(key); return null; }));
    }
    return cache.get(key);
  }

  async function open(nodes, art, asking) {
    const mine = ++visit;
    shots = nodes;
    reel = [];
    wanted = 0;
    glide = [];
    shots.forEach(shot => {
      sceneOf(shot).replaceChildren();
      if (art) place(shot, picture(art));
      shot.classList.add('is-art');
    });
    const opened = new Promise(resolve => setTimeout(resolve, OPENING_MS));
    const found = await asking;
    if (mine !== visit || !found) return;
    // La ilustración grande abre su viñeta; las tres fijas se llevan los primeros fotogramas
    const urls = [found.art, ...(found.shots || [])];
    const order = [BIG, 0, 1, 2];
    await Promise.all(urls.map(async (url, index) => {
      if (!url) return;
      const image = picture(url);
      try { await image.decode(); } catch (_) { return; }
      if (!index) await opened;
      if (mine !== visit) return;
      const at = order[index] ?? BIG;
      if (at !== BIG) {
        shots[at].classList.remove('is-art');
        place(shots[at], image);
        return;
      }
      reel[index ? index - order.length + 1 : 0] = image;
      if (!index || !reel[0]) turn(wanted);
    }));
  }

  /** La viñeta grande pasa a la escena de ese sitio. */
  function turn(index) {
    wanted = index;
    const ready = reel.filter(Boolean);
    if (!ready.length) return;
    const image = ready[index % ready.length];
    shots[BIG].classList.remove('is-art');
    shots[BIG].classList.toggle('is-soft', image.naturalWidth < SOFT_WIDTH);
    place(shots[BIG], image);
  }

  /** Las escenas se mueven un poco con el puntero, cada una a su distancia. */
  function follow(x, y) {
    if (!glide.length) {
      const depth = [16, 10, 22, 14];
      glide = shots.map((shot, index) => ['x', 'y'].map(axis => {
        const move = window.gsap.quickTo(sceneOf(shot), axis, { duration: 0.7, ease: 'power3.out' });
        return value => move(-value * depth[index]);
      }));
    }
    glide.forEach(([moveX, moveY]) => { moveX(x); moveY(y); });
  }

  /** Al cerrar se sueltan las imágenes: no hace falta tenerlas en memoria. */
  function close() {
    visit += 1;
    shots.forEach(shot => {
      window.gsap?.killTweensOf(sceneOf(shot));
      sceneOf(shot).replaceChildren();
      sceneOf(shot).removeAttribute('style');
    });
    shots = [];
    reel = [];
    glide = [];
  }

  window.TomeScenes = { ask, open, turn, follow, close };
})();
