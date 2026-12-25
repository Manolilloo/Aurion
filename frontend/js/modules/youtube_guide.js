/**
 * Aurion - Tutorial de YouTube
 *
 * Lo cuenta la propia línea: sale de la nota, va hasta la pieza de la que se habla y la rodea.
 * Acompaña una descarga de verdad; cada paso avanza solo cuando se ha hecho.
 */
window.YouTubeGuide = (function () {
  const { $, calm } = window.YouTubeKit;
  const TICK_MS = 140;
  const EDGE = 18;
  const GAP = 54;
  const DRAW_MS = 760;

  const view = () => window.YouTubeSection.view();
  const isBusy = () => window.YouTubeDownloads.isRunning();
  const isOpened = () => ['video', 'list'].includes(view());

  /**
   * target: pieza que rodea la línea. mark: valor que cambia al hacer el paso.
   * isDone: ya está hecho y se salta. canShow: si no se cumple, el paso no toca ahora.
   */
  const STEPS = [
    { target: () => '#yt-q', title: 'Escribe sobre la línea', text: 'Un título, un canal o un enlace de YouTube. Con un enlace se abre solo.', isDone: () => view() !== 'home', prepare: () => $('yt-q').focus({ preventScroll: true }) },
    { target: () => '#yt-grid .yt-card', title: 'Elige un vídeo', text: 'Al pasar por encima ves tres momentos. La barra de debajo es lo que dura.', isDone: isOpened, canShow: () => view() === 'results' },
    { target: () => '#yt-rail-video', title: 'Recorta por las puntas', text: 'Coge un extremo de la línea y arrástralo. Si lo quieres entero, no toques nada.', mark: () => window.YouTubeVideo.clipOf(), canShow: () => view() === 'video' && !isBusy() },
    { target: () => '#yt-rail-list', title: 'Un tramo por vídeo', text: 'Pulsa un tramo, o su fila, para quitarlo de la descarga.', mark: () => $('yt-list-go').textContent, canShow: () => view() === 'list' && !isBusy() },
    { target: () => (view() === 'list' ? '#yt-list-qualities' : '#yt-qualities'), title: 'Elige la calidad', text: 'Cuanto más gruesa, más calidad y más ocupa. Las tachadas no existen en este vídeo.', mark: () => window.modeStates.youtube.res + window.modeStates.youtube.format, canShow: () => isOpened() && !isBusy() },
    { target: () => `#yt-${view()} .yt-change`, title: 'Elige dónde guardarlo', text: 'Aurion recuerda la carpeta para la próxima vez.', isDone: () => !!window.modeStates.youtube.dir, canShow: isOpened },
    { target: () => `#yt-${view()}-go`, title: 'Descarga', text: 'La línea se llena según baja. Puedes irte a otra pantalla: sigue sola.', isDone: isBusy, canShow: isOpened },
    { target: () => '', title: 'Ya sabes usarla', text: 'Con «Solo audio» sale un MP3. Pulsa el nombre de un canal para ver todos sus vídeos y / para volver a buscar.' }
  ];

  let index = -1;
  let base;
  let timer = 0;
  let drawn = '';
  let aimedAt = null;

  const isOn = () => index >= 0;
  const isLast = () => index === STEPS.length - 1;

  function start() {
    if (!isOn()) timer = setInterval(tick, TICK_MS);
    $('yt-guide').hidden = false;
    go(next(-1));
    $('yg-next').focus({ preventScroll: true });
    STEPS[index].prepare?.();
  }

  function stop() {
    if (!isOn()) return;
    clearInterval(timer);
    index = -1;
    aimedAt = null;
    $('yt-guide').hidden = true;
  }

  /** Siguiente paso que tiene sentido ahora. Si aún no toca ninguno de los que faltan, el que lo desbloquea. */
  function next(from) {
    for (let i = from + 1; i < STEPS.length; i++) {
      if (STEPS[i].isDone?.()) continue;
      if (STEPS[i].canShow?.() === false) continue;
      return i;
    }
    return STEPS.length - 1;
  }

  function go(to) {
    index = to;
    base = STEPS[to].mark?.();
    drawn = '';
    $('yg-title').textContent = STEPS[to].title;
    $('yg-text').textContent = STEPS[to].text;
    $('yg-next').textContent = isLast() ? 'Terminar' : 'Saltar';
    $('yt-guide').style.setProperty('--done', to / (STEPS.length - 1));
    const card = $('yg-card');
    card.getAnimations().forEach(animation => animation.cancel());
    if (!calm.matches) $('yg-say').animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
    tick();
  }

  function advance() {
    window.playSynth?.('click');
    go(next(index));
  }

  function tick() {
    if (!isOn()) return;
    const step = STEPS[index], guide = $('yt-guide');
    const isCovered = window.currentMode !== 'youtube' || !!document.querySelector('.modal-backdrop.active, .ext-modal-overlay.active, .history-modal-overlay.active') || $('settings-modal-overlay')?.style.display === 'flex';
    guide.classList.toggle('is-away', isCovered);
    if (isCovered) return;
    if (step.isDone?.() || (step.mark && base !== undefined && step.mark() !== base && !document.querySelector('.yt-knob.is-held'))) return advance();
    // Se ha ido atrás: se retoma por donde toque
    if (step.canShow?.() === false) return go(next(-1));
    if (step.mark && base === undefined) base = step.mark();
    place(document.querySelector(step.target() || 'none'));
  }

  /** Pone la nota donde no tape la pieza y lleva la línea hasta rodearla. */
  function place(node) {
    const card = $('yg-card'), W = innerWidth, H = innerHeight, w = card.offsetWidth, h = card.offsetHeight;
    const isSeen = !!node?.checkVisibility({ visibilityProperty: true }) && !node.closest('[inert]');
    const box = isSeen ? node.getBoundingClientRect() : null;
    const key = [box && [box.left, box.top, box.width, box.height].map(Math.round), W, H, w, h].join();
    if (key === drawn) return;
    drawn = key;
    if (!box) {
      move(card, W - w - EDGE * 2, H - h - EDGE * 2);
      $('yg-line').setAttribute('hidden', '');
      aimedAt = null;
      return;
    }
    const pad = 12, ring = { l: Math.max(8, box.left - pad), t: Math.max(8, box.top - pad), r: Math.min(W - 8, box.right + pad), b: Math.min(H - 8, box.bottom + pad) };
    const midX = (ring.l + ring.r) / 2, midY = (ring.t + ring.b) / 2;
    const clampX = x => Math.max(EDGE, Math.min(W - w - EDGE, x)), clampY = y => Math.max(EDGE, Math.min(H - h - EDGE, y));
    const spots = [
      ['above', clampX(midX - w * .62), ring.t - GAP - h, ring.t - GAP - h >= EDGE],
      ['below', clampX(midX - w * .62), ring.b + GAP, ring.b + GAP + h <= H - EDGE],
      ['right', ring.r + GAP, clampY(midY - h / 2), ring.r + GAP + w <= W - EDGE],
      ['left', ring.l - GAP - w, clampY(midY - h / 2), ring.l - GAP - w >= EDGE]
    ];
    const [side, x, y] = spots.find(spot => spot[3]) || ['above', clampX(W), EDGE];
    move(card, x, y);
    $('yg-line').removeAttribute('hidden');
    draw(ring, side, { x, y, w, h }, node !== aimedAt);
    aimedAt = node;
  }

  function move(card, x, y) { card.style.translate = `${Math.round(x)}px ${Math.round(y)}px`; }

  /** Un solo trazo: sale de la nota con una curva, entra en el contorno y da la vuelta entera. */
  function draw({ l, t, r, b }, side, card, isNew) {
    const radius = Math.min(26, (b - t) / 2, (r - l) / 2), across = side === 'above' || side === 'below';
    const inX = Math.max(l + radius + 1, Math.min(r - radius - 1, card.x + card.w * .5 + (across ? 46 : 0)));
    const inY = (t + b) / 2;
    const corner = (x, y) => `A${radius} ${radius} 0 0 1 ${x} ${y}`;
    // Contorno en el sentido del reloj, empezando en cada lado por donde entra la línea
    const loops = {
      above: `H${r - radius}${corner(r, t + radius)}V${b - radius}${corner(r - radius, b)}H${l + radius}${corner(l, b - radius)}V${t + radius}${corner(l + radius, t)}H${inX - 4}`,
      below: `H${l + radius}${corner(l, b - radius)}V${t + radius}${corner(l + radius, t)}H${r - radius}${corner(r, t + radius)}V${b - radius}${corner(r - radius, b)}H${inX + 4}`,
      right: `V${b - radius}${corner(r - radius, b)}H${l + radius}${corner(l, b - radius)}V${t + radius}${corner(l + radius, t)}H${r - radius}${corner(r, t + radius)}V${inY - 4}`,
      left: `V${t + radius}${corner(l + radius, t)}H${r - radius}${corner(r, t + radius)}V${b - radius}${corner(r - radius, b)}H${l + radius}${corner(l, b - radius)}V${inY + 4}`
    };
    const from = { above: [card.x + card.w * .5, card.y + card.h - 6], below: [card.x + card.w * .5, card.y + 6], right: [card.x + 6, card.y + card.h * .5], left: [card.x + card.w - 6, card.y + card.h * .5] }[side];
    const to = { above: [inX, t], below: [inX, b], right: [r, inY], left: [l, inY] }[side];
    const bend = { above: [`${from[0]} ${from[1] + 34}`, `${to[0] - 44} ${t}`], below: [`${from[0]} ${from[1] - 34}`, `${to[0] + 44} ${b}`], right: [`${from[0] - 34} ${from[1]}`, `${r} ${inY - 44}`], left: [`${from[0] + 34} ${from[1]}`, `${l} ${inY + 44}`] }[side];
    const path = `M${from.join(' ')}C${bend.join(' ')} ${to.join(' ')}${loops[side]}`;
    for (const node of $('yg-line').children) {
      node.setAttribute('d', path);
      node.getAnimations().forEach(animation => animation.cancel());
      if (isNew && !calm.matches) node.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: DRAW_MS, easing: 'cubic-bezier(.45,0,.15,1)', fill: 'backwards' });
    }
  }

  function init() {
    $('yg-next').addEventListener('click', () => { if (isLast()) stop(); else advance(); });
    $('yg-close').addEventListener('click', stop);
  }

  return { init, start, stop, isOn };
})();
