/**
 * Aurion - Movimiento de la sección Anime
 * GSAP se reserva para las secuencias coordinadas (cambio de serie, apertura de resultados,
 * huecos en la cola). Hover, pulsación y estados sencillos viven en css/anime.css.
 */
window.AnimeMotion = (function () {
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const hasGsap = () => typeof window.gsap !== 'undefined';
  const isReduced = () =>
    !hasGsap() || reduceQuery.matches || document.body.classList.contains('perf-mode-active');

  const BOX_TURN = -30; // mismo ángulo que --turn en css/anime.css

  const HOVER_TURN = -14;

  let seriesTimeline = null;
  let tomeTimeline = null;
  let flyingCover = null;

  function stopSeries() {
    // Lleva la secuencia al final en vez de cortarla: nada queda a medio revelar
    seriesTimeline?.progress(1).kill();
    seriesTimeline = null;
    flyingCover?.remove();
    flyingCover = null;
  }

  /**
   * Cambio de serie: la portada viaja de frente hasta su sitio, el tomo gira y enseña el
   * lomo, la faja la envuelve y el obi sale de detrás.
   */
  function enterSeries({ scene, box, title, setup, obi, foot, fromRect = null, src = '', isInstant = false }) {
    stopSeries();
    if (isInstant || isReduced()) return;

    const gsap = window.gsap;
    const target = scene.getBoundingClientRect();
    if (!target.width) return;

    const flies = Boolean(fromRect && fromRect.width && src);
    const landing = flies ? 0.44 : 0;
    const tl = gsap.timeline({
      defaults: { ease: 'expo.out' },
      onComplete: () => { seriesTimeline = null; }
    });
    seriesTimeline = tl;

    if (flies) {
      const clone = document.createElement('img');
      clone.src = src;
      clone.alt = '';
      clone.className = 'an-flying';
      Object.assign(clone.style, {
        left: `${target.left}px`, top: `${target.top}px`,
        width: `${target.width}px`, height: `${target.height}px`
      });
      document.body.appendChild(clone);
      flyingCover = clone;

      tl.set(scene, { visibility: 'hidden' }, 0)
        .fromTo(clone, {
          x: fromRect.left - target.left,
          y: fromRect.top - target.top,
          scaleX: fromRect.width / target.width,
          scaleY: fromRect.height / target.height,
          transformOrigin: '0 0'
        }, { x: 0, y: 0, scaleX: 1, scaleY: 1, duration: 0.46, ease: 'power3.inOut' }, 0)
        .set(scene, { clearProps: 'visibility' }, landing)
        .add(() => { clone.remove(); if (flyingCover === clone) flyingCover = null; }, landing + 0.03);
    } else {
      tl.fromTo(scene, { opacity: 0 }, { opacity: 1, duration: 0.25, ease: 'none', clearProps: 'opacity' }, 0);
    }

    tl.fromTo(box, { rotationY: 0, rotationX: 0 }, { rotationY: BOX_TURN, duration: 0.7, ease: 'power3.out' }, landing)
      .fromTo(box.querySelector('.an-band'), { clipPath: 'inset(-20% 100% -20% 0%)' },
        { clipPath: 'inset(-20% 0% -20% 0%)', duration: 0.45, clearProps: 'clipPath' }, landing + 0.06)
      .fromTo(obi, { x: -90, opacity: 0 }, { x: 0, opacity: 1, duration: 0.5, clearProps: 'transform,opacity' }, landing + 0.16)
      .fromTo(title, { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.45, clearProps: 'opacity,transform' }, landing + 0.02)
      .fromTo([setup, foot], { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'none', clearProps: 'opacity' }, landing + 0.18);
  }

  /** Al señalarlo, el tomo se pone casi de frente, sigue al puntero y entreabre la cubierta (CSS). */
  function bindTilt(scene, box) {
    if (!hasGsap()) return;
    window.gsap.set(box, { rotationY: BOX_TURN, rotationX: 0 });
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    let rotateX = null;
    let rotateY = null;
    let rect = null;
    scene.addEventListener('pointerenter', () => {
      if (isReduced() || seriesTimeline || tomeTimeline) return;
      rect = scene.getBoundingClientRect();
      rotateX = window.gsap.quickTo(box, 'rotationX', { duration: 0.5, ease: 'power3' });
      rotateY = window.gsap.quickTo(box, 'rotationY', { duration: 0.6, ease: 'power3' });
    });
    scene.addEventListener('pointermove', event => {
      if (!rect || seriesTimeline || tomeTimeline) return;
      rotateX(((event.clientY - rect.top) / rect.height - 0.5) * -10);
      rotateY(HOVER_TURN + ((event.clientX - rect.left) / rect.width - 0.5) * 16);
    });
    scene.addEventListener('pointerleave', () => {
      if (!rect) return;
      rect = null;
      rotateX(0);
      rotateY(BOX_TURN);
    });
  }

  /** Postura en la que la página izquierda del tomo abierto coincide con el tomo cerrado. */
  function closedPose(scene, tome) {
    const from = scene.getBoundingClientRect();
    const width = tome.offsetWidth;
    const height = tome.offsetHeight;
    // Con las lengüetas a su derecha, el tomo no está en el centro de la ventana
    const home = tome.parentElement.getBoundingClientRect();
    const left = home.left + tome.offsetLeft;
    const top = home.top + tome.offsetTop;
    const scale = from.width / (width / 2);
    return {
      scale,
      x: from.left + from.width - (left + width / 2),
      y: from.top + from.height / 2 - (top + height / 2),
      rotationY: BOX_TURN
    };
  }

  /** La copia de la cubierta conserva las medidas del tomo cerrado y se amplía entera. */
  function fitFront(scene, tome, front) {
    const width = scene.offsetWidth;
    const height = scene.offsetHeight;
    Object.assign(front.style, { width: `${width}px`, height: `${height}px`, transform: `scale(${tome.offsetWidth / 2 / width}, ${tome.offsetHeight / height})` });
  }

  function stopTome() {
    tomeTimeline?.kill();
    tomeTimeline = null;
  }

  const allOf = ({ tome, cover, back, extras, shots, pages, tabs }) => [tome, cover, back, ...extras, ...shots, ...pages, ...tabs];

  /** Las escenas del tomo abierto siguen un poco al puntero. */
  function followTome(event) {
    if (tomeTimeline || event.pointerType === 'touch' || isReduced()) return;
    window.TomeScenes.follow(event.clientX / innerWidth - 0.5, event.clientY / innerHeight - 0.5);
  }

  /** El tomo viaja a su sitio, pasan las hojas, las viñetas caen en su página y las lengüetas salen disparadas del canto. */
  function openTome(parts) {
    const { scene, tome, cover, front, back, extras, shots, pages, tabs, isInstant } = parts;
    stopTome();
    if (hasGsap()) window.gsap.set(allOf(parts), { clearProps: 'all' });
    tome.closest('.an-spread').onpointermove = followTome;
    if (isInstant || isReduced()) return;
    fitFront(scene, tome, front);
    const gsap = window.gsap;
    const isWide = cover.offsetWidth > 0;
    const [fixed, big] = [shots.slice(0, 3), shots.slice(3)];
    const tl = gsap.timeline({ onComplete: () => { tomeTimeline = null; } });
    tomeTimeline = tl;
    scene.style.visibility = 'hidden';
    tl.fromTo(tome, closedPose(scene, tome), { x: 0, y: 0, scale: 1, rotationY: 0, duration: 0.74, ease: 'power3.inOut', clearProps: 'transform' }, 0)
      .fromTo(back, { opacity: 0 }, { opacity: 1, duration: 0.45, ease: 'none', clearProps: 'opacity' }, 0)
      .fromTo(cover, { rotationY: 0 }, { rotationY: 180, duration: 0.72, ease: 'power2.inOut', clearProps: 'transform' }, 0.16);
    if (isWide) {
      pages.forEach((page, index) => {
        tl.set(page, { display: 'block', rotationY: 0, z: 2 - index }, 0.16)
          .to(page, { rotationY: 180, duration: 0.6, ease: 'power2.inOut' }, 0.34 + index * 0.1)
          .set(page, { clearProps: 'all' }, 1.05);
      });
    }
    tl.fromTo(fixed, { opacity: 0, scale: 1.14 }, { opacity: 1, scale: 1, duration: 0.42, ease: 'expo.out', stagger: 0.075, clearProps: 'opacity,transform' }, 0.62)
      .fromTo(big, { opacity: 0, scale: 1.14 }, { opacity: 1, scale: 1, duration: 0.42, ease: 'expo.out', clearProps: 'opacity,transform' }, 1.05)
      .fromTo(tabs, { opacity: 0 }, { opacity: 1, duration: 0.01, stagger: 0.045, clearProps: 'opacity' }, 0.86)
      .fromTo(tabs, { xPercent: -100 }, { xPercent: 0, duration: 0.62, ease: 'back.out(1.25)', stagger: 0.045, clearProps: 'transform' }, 0.86)
      .fromTo(tabs.map(tab => tab.firstElementChild), { scale: 0, rotation: -50 }, { scale: 1, rotation: 0, duration: 0.5, ease: 'back.out(2.2)', stagger: 0.045, clearProps: 'transform' }, 1.02)
      .fromTo(extras, { opacity: 0 }, { opacity: 1, duration: 0.25, ease: 'none', clearProps: 'opacity' }, 1.08);
  }

  function closeTome(parts) {
    const { scene, tome, cover, front, back, extras, shots, tabs, isInstant, onDone } = parts;
    stopTome();
    const finish = () => { stopTome(); scene.style.visibility = ''; onDone(); };
    if (isInstant || isReduced() || !scene.offsetWidth) { finish(); return; }
    fitFront(scene, tome, front);
    window.gsap.set(tabs, { transition: 'none' });
    window.gsap.set(allOf(parts).filter(node => node.classList.contains('an-flip')), { clearProps: 'all' });
    const tl = window.gsap.timeline({ onComplete: finish });
    tomeTimeline = tl;
    scene.style.visibility = 'hidden';
    if (!window.gsap.getProperty(cover, 'rotationY')) window.gsap.set(cover, { rotationY: 180 });
    tl.to(tabs, { xPercent: -100, duration: 0.2, ease: 'power2.in', stagger: { each: 0.012, from: 'end' } }, 0)
      .to(tabs, { opacity: 0, duration: 0.01 }, 0.27)
      .to(extras, { opacity: 0, duration: 0.12, ease: 'none' }, 0)
      .to(shots, { opacity: 1, duration: 0.1 }, 0)
      .to(cover, { rotationY: 0, duration: 0.46, ease: 'power2.inOut' }, 0.16)
      .to(tome, { ...closedPose(scene, tome), duration: 0.52, ease: 'power3.inOut' }, 0.2)
      .to(back, { opacity: 0, duration: 0.4, ease: 'none' }, 0.28);
  }

  /** Al elegir un sitio, su lengüeta sale de un tirón y la viñeta grande da un golpe. */
  function pullTab(tab, shot) {
    if (isReduced()) return;
    const quick = { duration: 260, easing: 'cubic-bezier(.23, 1, .32, 1)' };
    tab.animate([{ transform: 'translate3d(4px, 0, 0)' }, { transform: 'translate3d(46px, 0, 0)', offset: 0.45 }, { transform: 'translate3d(26px, 0, 0)' }], { ...quick, duration: 420 });
    shot.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.035) rotate(-.5deg)', offset: 0.3 }, { transform: 'scale(1)' }], quick);
  }

  /** Los resultados se abren en abanico desde la izquierda, con separaciones decrecientes. */
  function dealCards(cards) {
    if (isReduced() || !cards.length) return;
    window.gsap.fromTo(cards, { opacity: 0 }, {
      opacity: 1,
      duration: 0.3,
      ease: 'expo.out',
      stagger: { amount: 0.14, ease: 'power2.out' },
      overwrite: true,
      clearProps: 'opacity'
    });
  }

  /** Aplica un cambio de DOM y desliza las filas que han cambiado de sitio. */
  function reflow(container, mutate) {
    if (isReduced()) { mutate(); return; }
    const before = new Map([...container.children].map(el => [el, el.getBoundingClientRect().top]));
    mutate();
    const moves = [...container.children]
      .filter(el => before.has(el))
      .map(el => [el, before.get(el) - el.getBoundingClientRect().top])
      .filter(([, delta]) => Math.abs(delta) > 1);
    moves.forEach(([el, delta]) => {
      window.gsap.fromTo(el, { y: delta }, { y: 0, duration: 0.28, ease: 'power3.out', overwrite: true, clearProps: 'transform' });
    });
  }

  function addRows(rows) {
    if (isReduced() || !rows.length) return;
    window.gsap.fromTo(rows, { opacity: 0, x: 28 }, {
      opacity: 1, x: 0, duration: 0.34, ease: 'expo.out',
      stagger: { amount: Math.min(0.16, rows.length * 0.04), ease: 'power2.out' }, clearProps: 'opacity,transform'
    });
  }

  /** Un episodio recién descargado cae en la estantería. */
  function shelve(spines) {
    if (isReduced() || !spines.length) return;
    window.gsap.fromTo(spines, { opacity: 0, y: -28 }, {
      opacity: 1, y: 0, duration: 0.36, ease: 'power3.out',
      stagger: { amount: Math.min(0.2, spines.length * 0.05) }, clearProps: 'opacity,transform'
    });
  }

  /** Indica dónde falta algo sin mover el resto de la composición. */
  function nudge(el) {
    if (isReduced() || !el) return;
    window.gsap.fromTo(el, { x: 0 }, {
      keyframes: { x: [0, -7, 5, -3, 0] }, duration: 0.28, ease: 'power2.out', overwrite: true, clearProps: 'transform'
    });
  }

  // ---------------------------------------------------------------- tocadiscos
  let introTimeline = null;
  let swapTimeline = null;
  let endIntro = null;

  const piece = (className, ...children) => {
    const node = document.createElement('div');
    node.className = className;
    node.append(...children);
    return node;
  };

  /** Título letra a letra, sin partir palabras. */
  function splitTitle(text) {
    const title = piece('an-drop-title');
    text.split(/\s+/).forEach(word => {
      const mask = piece('an-drop-word');
      mask.append(...[...word].map(char => piece('an-drop-char', char)));
      title.append(mask);
    });
    return title;
  }

  function fitTitle(title) {
    let size = Math.min(180, window.innerWidth * 0.13);
    const fits = () => title.scrollWidth <= title.clientWidth + 1 && title.offsetHeight <= window.innerHeight * 0.44;
    title.style.fontSize = `${size}px`;
    while (!fits() && size > 30) { size *= 0.9; title.style.fontSize = `${size}px`; }
  }

  const rush = () => { if (introTimeline) window.gsap.to(introTimeline, { timeScale: 7, duration: 0.15, overwrite: true }); };

  function stopIntro() { endIntro?.(); }

  /**
   * Presentación del opening: el vinilo sale del tomo, el nombre de la canción cruza la pantalla
   * y el disco vuela hasta su esquina, donde baja la aguja. No bloquea nada: deja pasar los clics,
   * y cualquier clic o tecla la acelera.
   */
  function playIntro({ host, scene, deck, disc, song, cover }) {
    stopIntro();
    const gsap = window.gsap;
    const plate = disc.querySelector('.an-disc-plate');
    const landing = plate.getBoundingClientRect();
    if (isReduced() || !landing.width) { deck.classList.remove('is-arriving'); return; }

    const record = plate.cloneNode(true);
    record.removeAttribute('style');
    [record, ...record.querySelectorAll('[id]')].forEach(node => node.removeAttribute('id'));
    if (cover) record.querySelector('img').src = cover;
    const spinner = piece('an-drop-disc', record);
    const bands = [1, 2, 3].map(n => piece(`an-drop-band is-${n}`));
    const lines = piece('an-drop-lines');
    const veil = piece('an-drop-veil');
    const ghosts = [1, 2].map(n => piece(`an-drop-ghost is-${n}`, `${song.title}\u2002`.repeat(Math.ceil(60 / (song.title.length + 1)) + 1)));
    const tag = piece('an-drop-tag', `${song.kind === 'ED' ? 'Ending' : 'Opening'} ${song.number}`);
    const title = splitTitle(song.title);
    const artist = piece('an-drop-artist', song.artist);
    artist.hidden = !song.artist;
    const copy = piece('an-drop-copy', tag, title, artist);
    const board = piece('an-drop-board', lines, ...bands, ...ghosts, spinner, copy);
    host.replaceChildren(veil, board);
    host.hidden = false;
    fitTitle(title);

    const from = scene.getBoundingClientRect();
    const home = spinner.getBoundingClientRect();
    const middle = rect => [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const [homeX, homeY] = middle(home);
    const [fromX, fromY] = middle(from);
    const [toX, toY] = middle(landing);
    const chars = title.querySelectorAll('.an-drop-char');
    const each = amount => ({ amount: Math.min(amount, chars.length * 0.035) });
    const texts = deck.querySelectorAll('.an-deck-top, .an-deck-title, .an-deck-artist, .an-deck-ctl');
    const shock = piece('an-disc-shock');
    const OUT = 2.35;
    const LAND = OUT + 0.78;

    const tl = gsap.timeline({ delay: seriesTimeline ? 0.5 : 0, onComplete: () => endIntro?.() });
    introTimeline = tl;
    endIntro = () => {
      endIntro = null;
      introTimeline = null;
      document.removeEventListener('pointerdown', rush, true);
      document.removeEventListener('keydown', rush, true);
      gsap.killTweensOf(tl);
      tl.kill();
      gsap.set([plate, ...texts], { clearProps: 'all' });
      shock.remove();
      host.hidden = true;
      host.replaceChildren();
      deck.classList.remove('is-arriving');
    };
    document.addEventListener('pointerdown', rush, true);
    document.addEventListener('keydown', rush, true);

    // Entrada: barridos de tinta, líneas de velocidad y el disco disparado desde el tomo
    tl.fromTo(veil, { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'none' }, 0)
      .fromTo(bands, { xPercent: -130 }, { xPercent: 0, duration: 0.75, ease: 'expo.out', stagger: 0.07 }, 0)
      .fromTo(lines, { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'power2.out' }, 0.05)
      .to(lines, { rotation: 24, scale: 1.25, duration: OUT, ease: 'none' }, 0.5)
      .fromTo(spinner, { x: fromX - homeX, scale: from.width * 0.8 / home.width }, { x: 0, scale: 1, duration: 0.85, ease: 'expo.out' }, 0.06)
      .fromTo(spinner, { y: fromY - homeY }, { y: 0, duration: 0.85, ease: 'back.out(1.7)' }, 0.06)
      .fromTo(spinner, { rotation: -420 }, { rotation: 0, duration: 1.5, ease: 'power3.out' }, 0.06)
      .fromTo(ghosts, { opacity: 0 }, { opacity: 1, duration: 0.4, ease: 'none' }, 0.2)
      .fromTo(ghosts[0], { xPercent: 0 }, { xPercent: -14, duration: OUT + 0.2, ease: 'none' }, 0.2)
      .fromTo(ghosts[1], { xPercent: -18 }, { xPercent: -4, duration: OUT + 0.2, ease: 'none' }, 0.2)
      // Tipografía: las letras saltan desde su línea y la etiqueta cae como un sello
      .fromTo(chars, { yPercent: 125, rotation: 14 }, { yPercent: 0, rotation: 0, duration: 0.62, ease: 'back.out(1.6)', stagger: each(0.34) }, 0.34)
      .fromTo(tag, { opacity: 0, scale: 3, rotation: -18 }, { opacity: 1, scale: 1, rotation: -4, duration: 0.26, ease: 'power4.in' }, 0.72)
      .fromTo(board, { y: 0 }, { keyframes: { y: [0, 10, -6, 3, 0] }, duration: 0.3, ease: 'none' }, 0.98)
      .fromTo(artist, { clipPath: 'inset(0% 100% 0% 0%)', x: -30 }, { clipPath: 'inset(0% 0% 0% 0%)', x: 0, duration: 0.55, ease: 'expo.out' }, 1.02)
      .to(copy, { x: -14, duration: OUT - 1.1, ease: 'none' }, 1.1)
      // Salida: todo se recoge y el disco describe un arco hasta su esquina
      .to(chars, { yPercent: -130, rotation: -8, duration: 0.36, ease: 'power3.in', stagger: each(0.16) }, OUT)
      .to([tag, artist], { opacity: 0, x: -40, duration: 0.26, ease: 'power2.in' }, OUT)
      .to([lines, ...ghosts], { opacity: 0, duration: 0.3, ease: 'none' }, OUT + 0.05)
      .to(bands, { xPercent: 130, duration: 0.62, ease: 'power3.inOut', stagger: 0.05 }, OUT + 0.08)
      .to(veil, { opacity: 0, duration: 0.45, ease: 'none' }, OUT + 0.25)
      .to(spinner, { x: toX - homeX, duration: 0.78, ease: 'power1.inOut' }, OUT)
      .to(spinner, { y: toY - homeY, duration: 0.78, ease: 'back.in(1.15)' }, OUT)
      .to(spinner, { scale: landing.width / home.width, duration: 0.78, ease: 'power2.inOut' }, OUT)
      .to(spinner, { rotation: 540, duration: 0.78, ease: 'power1.in' }, OUT)
      // Aterrizaje: rebote, onda expansiva, baja la aguja (CSS) y aparece la ficha
      .add(() => { spinner.remove(); deck.classList.remove('is-arriving'); disc.append(shock); }, LAND)
      .fromTo(plate, { scale: 1.22 }, { keyframes: { scale: [1.22, 0.92, 1.05, 1] }, duration: 0.5, ease: 'power1.out' }, LAND)
      .fromTo(shock, { scale: 0.7, opacity: 1 }, { scale: 2.3, opacity: 0, duration: 0.6, ease: 'expo.out' }, LAND)
      .fromTo(texts, { x: 46, opacity: 0 }, { x: 0, opacity: 1, duration: 0.5, ease: 'expo.out', stagger: 0.06 }, LAND + 0.04);
  }

  /** Cambio de opening: sale un disco, entra el siguiente y el texto se renueva con él. */
  function swapDisc({ disc, texts, step, onSwap }) {
    swapTimeline?.progress(1).kill();
    if (isReduced()) { onSwap(); return; }
    swapTimeline = window.gsap.timeline({ onComplete: () => { swapTimeline = null; } })
      .to(disc, { x: -34 * step, rotation: -160 * step, scale: 0.55, opacity: 0, duration: 0.2, ease: 'power2.in' }, 0)
      .to(texts, { y: -10, opacity: 0, duration: 0.16, ease: 'power2.in', stagger: 0.02 }, 0)
      .add(onSwap, 0.21)
      .fromTo(disc, { x: 44 * step, rotation: 200 * step, scale: 0.55, opacity: 0 }, { x: 0, rotation: 0, scale: 1, opacity: 1, duration: 0.55, ease: 'back.out(1.5)', immediateRender: false, clearProps: 'all' }, 0.22)
      .fromTo(texts, { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.4, ease: 'expo.out', stagger: 0.05, immediateRender: false, clearProps: 'transform,opacity' }, 0.26);
  }

  return { playIntro, stopIntro, swapDisc, isReduced, stopSeries, enterSeries, dealCards, reflow, addRows, shelve, nudge, bindTilt, openTome, closeTome, pullTab };
})();
