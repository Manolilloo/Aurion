/**
 * Aurion - Actualizaciones
 *
 * La descarga va en segundo plano (core/updater.py). Aquí se avisa cuando la versión está lista,
 * se cuenta atrás solo si no se interrumpe nada, y se reinicia. El número de versión hace de
 * telón: se queda en pantalla al cerrar, sigue ahí al abrir, rueda hasta el nuevo y da paso a
 * las novedades. Este archivo se carga al principio del <body> para que el telón salga ya puesto.
 */
window.AurionUpdates = (function () {
  const COUNTDOWN = 25;        // segundos de aviso antes de reiniciar
  const TICK_MS = 250;
  const CURTAIN_MS = 1500;     // lo que se ve el telón antes de cerrar
  const KINDS = [['new', 'Nuevo'], ['better', 'Mejorado'], ['fixed', 'Arreglado']];
  const OPEN_PANELS = '.modal-backdrop.active, .ext-modal-overlay.active, .history-modal-overlay.active, .an-spread:not([hidden]), .an-saga:not([hidden]), .ap:not([hidden])';
  const $ = id => document.getElementById(id);
  const isReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  let state = { phase: 'idle' };
  let left = COUNTDOWN;
  let timer = 0;
  let isPostponed = false;     // «Al cerrar»: no se vuelve a avisar en esta sesión
  let isLeaving = false;
  let lastKey = 0;
  let opener = null;

  // ---------------------------------------------------------------- telón
  /** Una rueda por cada número de la versión, con el de antes y el de ahora. */
  function setNumber(from, to) {
    const [before, after] = [from, to].map(version => version.split('.'));
    const nodes = [];
    after.forEach((digits, index) => {
      if (index) nodes.push(Object.assign(document.createElement('b'), { textContent: '.' }));
      const wheel = document.createElement('div');
      wheel.className = 'up-wheel';
      const old = before[index] ?? digits;
      wheel.append(...(old === digits ? [digits] : [old, digits]).map(text => Object.assign(document.createElement('span'), { textContent: text })));
      nodes.push(wheel);
    });
    $('up-number').replaceChildren(...nodes);
  }

  /** Lleva el número al centro de la ventana, más grande, o lo deja en su sitio. */
  function centering() {
    const mark = $('up-mark');
    const box = mark.getBoundingClientRect();
    const scale = Math.min(1.7, window.innerWidth * 0.8 / box.width);
    return { x: window.innerWidth / 2 - (box.left + box.width * scale / 2), y: window.innerHeight / 2 - (box.top + box.height / 2), scale };
  }

  function drawCurtain(from, to, kicker) {
    const sheet = $('up-edition');
    $('up-kicker').textContent = kicker;
    setNumber(from, to);
    sheet.classList.add('is-curtain');
    sheet.hidden = false;
    const mark = $('up-mark');
    mark.style.transform = '';
    const { x, y, scale } = centering();
    mark.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  }

  /** Al volver de un reinicio la página se abre con el telón ya puesto y los colores de antes. */
  function raiseFromHash() {
    const hash = new URLSearchParams(location.hash.slice(1));
    const from = hash.get('updated');
    if (!/^\d+\.\d+\.\d+$/.test(from || '')) return;
    history.replaceState(null, '', location.pathname + location.search);
    ['paper', 'ink', 'seal'].forEach(name => {
      if (/^[0-9a-f]{6}$/.test(hash.get(name) || '')) $('up-edition').style.setProperty(`--up-${name}`, `#${hash.get(name)}`);
    });
    drawCurtain(from, from, 'Abriendo Aurion');
    // La letra del número puede llegar un instante después
    document.fonts.load('100px "Dela Gothic One"').then(() => {
      if ($('up-edition').classList.contains('is-curtain')) drawCurtain(from, from, 'Abriendo Aurion');
    });
  }

  function dropCurtain() {
    const sheet = $('up-edition');
    sheet.hidden = true;
    sheet.classList.remove('is-curtain');
    $('up-mark').style.transform = '';
  }

  // ---------------------------------------------------------------- novedades
  function renderList(editions) {
    $('up-list').replaceChildren(...KINDS.map(([kind, title]) => {
      const items = editions.flatMap(edition => edition.items).filter(item => item.kind === kind);
      if (!items.length) return null;
      const group = document.createElement('section');
      group.className = 'up-group';
      const list = document.createElement('ul');
      list.append(...items.map(item => {
        const row = document.createElement('li');
        row.append(
          Object.assign(document.createElement('b'), { textContent: item.title }),
          Object.assign(document.createElement('span'), { textContent: item.text })
        );
        return row;
      }));
      group.append(Object.assign(document.createElement('h3'), { textContent: title }), list);
      return group;
    }).filter(Boolean));
    $('up-list').scrollTop = 0;
  }

  /** Presenta la edición. Si viene de otra versión, primero rueda el número. */
  async function showNews(news, isArrival) {
    const sheet = $('up-edition');
    const gsap = window.gsap;
    const from = isArrival && /^\d+\.\d+\.\d+$/.test(news.from) ? news.from : news.current;
    renderList(news.editions);
    $('up-headline').textContent = news.editions[0].title;
    $('up-enter').textContent = isArrival ? 'Entrar' : 'Cerrar';
    await document.fonts.load('100px "Dela Gothic One"').catch(() => {});
    if (isArrival) drawCurtain(from, news.current, 'Aurion');
    else { $('up-kicker').textContent = 'Aurion'; setNumber(news.current, news.current); sheet.hidden = false; }

    const mark = $('up-mark');
    const wheels = [...document.querySelectorAll('.up-wheel')].filter(wheel => wheel.childElementCount > 1);
    const settle = () => {
      wheels.forEach(wheel => { wheel.replaceChildren(wheel.lastChild); wheel.lastChild.style.transform = ''; wheel.style.width = ''; });
      sheet.classList.remove('is-curtain');
      mark.style.transform = '';
      $('up-enter').focus({ preventScroll: true });
    };
    if (isReduced() || !gsap) {
      settle();
      return;
    }
    const groups = document.querySelectorAll('.up-group');
    const timeline = gsap.timeline();
    if (isArrival) {
      if (wheels.length) {
        timeline.to(wheels.map(wheel => wheel.children), { yPercent: -100, duration: 0.95, ease: 'back.inOut(1.5)', stagger: { amount: 0.16 } }, 0.45);
        wheels.forEach(wheel => {
          const [old, next] = [...wheel.children].map(digit => digit.offsetWidth);
          timeline.fromTo(wheel, { width: old }, { width: next, duration: 0.95, ease: 'expo.inOut' }, 0.45);
        });
        timeline.call(() => window.playSynth?.('chord'), null, 1.1);
      }
      timeline.set(sheet, { className: 'up up-edition' }, '>0.25');
      timeline.to(mark, { x: 0, y: 0, scale: 1, duration: 0.7, ease: 'expo.inOut' }, '<');
    }
    timeline.from('#up-list', { xPercent: 104, duration: 0.7, ease: 'expo.inOut' }, isArrival ? '<' : 0);
    timeline.from(groups, { x: 90, opacity: 0, duration: 0.6, ease: 'expo.out', stagger: 0.08, clearProps: 'all' }, '-=0.28');
    timeline.from('.up-say', { y: 26, opacity: 0, duration: 0.5, ease: 'expo.out', clearProps: 'all' }, '<');
    timeline.eventCallback('onComplete', () => { settle(); gsap.set('#up-list', { clearProps: 'all' }); });
    sheet._timeline = timeline;
  }

  async function closeNews() {
    const sheet = $('up-edition');
    window.playSynth?.('click');
    window.pyCall('mark_news_seen');
    sheet._timeline?.progress(1);
    if (!isReduced() && window.gsap) await window.gsap.to(sheet, { yPercent: -100, duration: 0.6, ease: 'expo.inOut' });
    window.gsap?.set(sheet, { clearProps: 'transform' });
    ['paper', 'ink', 'seal'].forEach(name => sheet.style.removeProperty(`--up-${name}`));
    dropCurtain();
    opener?.focus({ preventScroll: true });
    opener = null;
  }

  // ---------------------------------------------------------------- aviso y cuenta atrás
  /** Reiniciar ahora interrumpiría algo: una cola, una ventana abierta, el tutorial o a quien escribe. */
  function isBusy() {
    const queues = Object.values(window.modeStates || {}).map(mode => mode.queue || []);
    return queues.some(queue => queue.some(task => task.status !== 'Completado'))
      || !document.hasFocus()
      || !!document.querySelector(OPEN_PANELS)
      || $('settings-modal-overlay')?.style.display === 'flex'
      || !!window.AnimeGuide?.isOn() || !!window.Companion?.isOn()
      || !$('up-edition').hidden
      || Date.now() - lastKey < 6000;
  }

  const megas = bytes => (bytes / 1048576).toLocaleString('es', { maximumFractionDigits: bytes < 10485760 ? 1 : 0 });

  function showToast({ title, text, now, later, bar }) {
    $('up-toast-tab').textContent = state.version;
    $('up-toast-title').textContent = title;
    $('up-toast-text').textContent = text;
    $('up-now').hidden = !now;
    $('up-now').textContent = now || '';
    $('up-later').textContent = later;
    $('up-toast-fill').parentElement.hidden = bar === undefined;
    if (bar !== undefined) $('up-toast-fill').style.setProperty('--left', bar);
    $('up-toast').hidden = false;
  }

  function hideToast() { $('up-toast').hidden = true; }

  function renderReady() {
    showToast({
      title: 'Aurion se va a actualizar',
      text: `Ya está descargada. Se reinicia en ${Math.ceil(left)} s.`,
      now: 'Reiniciar ahora', later: 'Al cerrar Aurion', bar: left / COUNTDOWN
    });
  }

  function tick() {
    if (state.phase !== 'ready' || isPostponed || isLeaving) { clearInterval(timer); timer = 0; return; }
    if (isBusy()) { left = COUNTDOWN; hideToast(); return; } // se vuelve a avisar entero cuando quede libre
    if (!$('up-toast').matches(':hover, :focus-within')) left -= TICK_MS / 1000;
    if (left <= 0) { restart(); return; }
    renderReady();
  }

  function startCountdown() {
    left = COUNTDOWN;
    if (!timer) timer = setInterval(tick, TICK_MS);
  }

  /** Color ya calculado, en #rrggbb, para poder pintarlo igual antes de que cargue la serie. */
  function hexOf(name) {
    const probe = document.createElement('i');
    probe.style.color = `var(--up-${name})`;
    $('up-edition').append(probe);
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    context.fillStyle = getComputedStyle(probe).color;
    probe.remove();
    context.fillRect(0, 0, 1, 1);
    return '#' + [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value.toString(16).padStart(2, '0')).join('');
  }

  async function restart() {
    if (isLeaving) return;
    isLeaving = true;
    hideToast();
    window.playSynth?.('chord');
    window.AnimeMusic?.pause?.(600);
    drawCurtain(state.current, state.current, 'Reiniciando Aurion');
    const look = { paper: hexOf('p'), ink: hexOf('i'), seal: hexOf('s') };
    if (!isReduced() && window.gsap) window.gsap.from('#up-edition', { yPercent: 100, duration: 0.7, ease: 'expo.inOut', clearProps: 'transform' });
    await wait(CURTAIN_MS);
    if (await window.pyCall('restart_to_update', look)) return;
    // Ha empezado una descarga justo ahora
    isLeaving = false;
    dropCurtain();
    startCountdown();
  }

  // ---------------------------------------------------------------- estado
  const STATUS = {
    checking: () => 'Buscando…',
    current: () => `Tienes la última versión, la ${state.current}.`,
    waiting: () => `La ${state.version} se descargará cuando acaben tus descargas.`,
    downloading: () => (state.total ? `Descargando la ${state.version}: ${megas(state.done)} de ${megas(state.total)} MB` : `Preparando la ${state.version}…`),
    ready: () => `La ${state.version} está lista. Se pone al reiniciar.`,
    manual: () => `Ha salido la ${state.version}, pero esta copia de Aurion no se actualiza sola.`,
    error: () => `No se ha podido actualizar. ${state.message}`
  };

  function onState(next) {
    const before = state.phase;
    state = next;
    const chip = $('up-chip');
    const text = STATUS[state.phase]?.() || '';
    chip.hidden = !['downloading', 'ready', 'manual'].includes(state.phase);
    chip.dataset.phase = state.phase;
    chip.style.setProperty('--done', state.total ? Math.round(state.done / state.total * 100) : 0);
    chip.title = text;
    chip.setAttribute('aria-label', text);
    $('up-status').textContent = text;
    $('up-check').disabled = ['checking', 'waiting', 'downloading'].includes(state.phase);
    $('up-check').textContent = { ready: 'Reiniciar y actualizar', manual: 'Ver en GitHub' }[state.phase] || 'Buscar actualizaciones';
    if (state.rolled_back && !sessionStorage.getItem('aurion_rolled_back')) {
      sessionStorage.setItem('aurion_rolled_back', '1');
      state = { ...state, version: state.rolled_back };
      showToast({ title: 'La versión nueva no arrancaba', text: `Aurion ha recuperado la ${state.current}, con todo lo tuyo como estaba.`, later: 'Entendido' });
    }
    if (state.phase === 'ready' && before !== 'ready' && !isPostponed) startCountdown();
    if (!$('up-toast').hidden && state.phase === 'downloading') showProgress();
  }

  function showProgress() {
    showToast({ title: 'Descargando la actualización', text: state.total ? `${megas(state.done)} de ${megas(state.total)} MB` : 'Comprobando qué ha cambiado…', later: 'Ocultar', bar: state.total ? state.done / state.total : 0 });
  }

  const openReleases = () => window.pyCall('open_external_browser', 'https://github.com/Manolilloo/Aurion/releases/latest');

  function init() {
    window.onUpdateState = onState;
    document.addEventListener('keydown', () => { lastKey = Date.now(); }, true);
    $('up-chip').addEventListener('click', () => {
      window.playSynth?.('click');
      if (!$('up-toast').hidden) { hideToast(); if (state.phase === 'ready') isPostponed = true; return; }
      if (state.phase === 'downloading') showProgress();
      if (state.phase === 'manual') showToast({ title: 'Hay una versión nueva', text: STATUS.manual(), now: 'Ver en GitHub', later: 'Ahora no' });
      if (state.phase === 'ready') { isPostponed = false; startCountdown(); renderReady(); }
    });
    $('up-now').addEventListener('click', () => { if (state.phase === 'manual') { openReleases(); hideToast(); } else restart(); });
    $('up-later').addEventListener('click', () => {
      window.playSynth?.('click');
      if (state.phase === 'ready') isPostponed = true;
      hideToast();
    });
    $('up-check').addEventListener('click', () => {
      window.playSynth?.('click');
      if (state.phase === 'manual') openReleases();
      else if (state.phase === 'ready') restart();
      else window.pyCall('check_for_updates');
    });
    $('up-news').addEventListener('click', async event => {
      const news = await window.pyCall('get_news');
      if (!news?.editions.length) return;
      opener = event.target;
      showNews(news, false);
    });
    $('up-enter').addEventListener('click', closeNews);
    $('up-edition').addEventListener('keydown', event => {
      event.stopPropagation(); // la barra espaciadora y TAB son atajos de lo que hay detrás
      if (event.key === 'Escape' && !$('up-edition').classList.contains('is-curtain')) closeNews();
      if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === $('up-enter') ? $('up-list') : $('up-enter')).focus(); }
    });
  }

  /** Python ya responde: estado, y novedades si la versión es otra. */
  async function start() {
    const [news, now] = await Promise.all([window.pyCall('get_news'), window.pyCall('get_update_state')]);
    window.pyCall('on_interface_ready');
    if (now) onState(now);
    if (news?.is_new) await showNews(news, true);
    else if (!$('up-edition').hidden) dropCurtain();
  }

  raiseFromHash();
  return { init, start };
})();
