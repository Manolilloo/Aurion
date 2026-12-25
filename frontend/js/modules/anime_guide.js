/**
 * Aurion - Tutorial de Anime
 *
 * No enseña una demostración: acompaña la primera descarga de verdad. Señala una cosa cada
 * vez, deja usar la aplicación con normalidad y avanza solo cuando el paso se ha hecho.
 * Cada paso deja a la vista la pantalla que necesita; el que se hace en el navegador se
 * queda en una tarjeta flotante por encima de él.
 */
window.AnimeGuide = (function () {
  const NO_TITLE = 'Esperando consulta...';
  const TICK_MS = 140;
  const GAP = 20;
  const EDGE = 16;
  const CARD = [400, 330];
  const $ = id => document.getElementById(id);

  const state = () => window.modeStates.anime;
  const hasSeries = () => !!state().title && state().title !== NO_TITLE;
  const isTomeOpen = () => !$('an-spread').hidden;
  const isRunning = () => ['running', 'done'].includes($('an-obi').dataset.state);

  /**
   * mark: valor que cambia al hacer el paso; isDone: ya está hecho, se salta al llegar.
   * needs: paso al que se vuelve si deja de cumplirse lo que este necesita.
   * canShow: si no se cumple, el paso no tiene sentido y se pasa de largo.
   */
  const STEPS = [
    {
      id: 'search', target: '#an-search', title: 'Busca tu anime',
      text: 'Escribe su nombre y elige la portada que toque.',
      mark: () => state().title, isDone: hasSeries
    },
    {
      id: 'extension', target: '#btn-extension-helper', title: 'Conecta tu navegador',
      text: 'La extensión manda a Aurion el episodio que abras. Se pone una vez y ya está.',
      mark: () => window.ExtensionSetup.isReady(), isDone: () => window.ExtensionSetup.isReady(),
      action: ['Conectar', () => window.openExtensionModal()]
    },
    {
      id: 'tome', target: '#an-scene', title: 'Abre el tomo',
      text: 'Pulsa la caja de la serie. Dentro están las webs donde ver sus episodios.',
      mark: isTomeOpen, isDone: isTomeOpen, canShow: hasSeries
    },
    {
      id: 'site', target: '#an-sites', title: 'Revienta una burbuja',
      text: 'Cada una es una web y se abrirá buscando esta serie. Si no la tiene, vuelve y prueba otra.',
      mark: () => visits, needs: () => isTomeOpen() || 'tome', canShow: hasSeries, isInTome: true
    },
    {
      id: 'catch', target: '', title: 'Dale al play en la web',
      text: 'Bajo el vídeo saldrá esta barra. Pulsa su botón y el episodio llegará aquí.',
      mark: () => state().queue.length, isDone: () => state().queue.length > 0, waiting: 'Esperando el episodio'
    },
    {
      id: 'download', target: '#an-obi', title: 'Descárgalo',
      text: 'Cuando tengas episodios en la cola, pulsa Descargar o la barra espaciadora. Puedes juntar varios.',
      mark: isRunning, isDone: isRunning
    },
    { id: 'end', target: '', title: 'Ya sabes usar Aurion', text: 'Para cuando quieras más, esto es lo que queda:' }
  ];

  const EXTRAS = [
    ['Temporadas', '#an-seasons', 'Todas las entregas del anime, en orden. Pulsa una para pasar a ella.'],
    ['Estantería', '#an-shelf', 'Los episodios que hay en tu carpeta. Pulsa uno para verlo.'],
    ['Opciones', '#an-options-toggle', 'Formato, calidad de la descarga y cuántos episodios bajan a la vez.'],
    ['Opening', '#an-deck', 'La música de la serie elegida. El disco la pone y la para.']
  ];

  let index = -1;
  let base;
  let visits = 0;
  let hasVisited = false; // ya ha ido a una web durante este recorrido
  let timer = 0;
  let extra = '';          // pieza señalada desde el último paso
  let drawn = '';

  const isOn = () => index >= 0;
  const isVisible = node => !!node?.checkVisibility?.({ visibilityProperty: true }) && node.getBoundingClientRect().width > 0;
  // Temporadas ocupa la pantalla y los resultados tapan casi todo: el tutorial espera a que se cierren
  const isElsewhere = () => window.AnimeSaga.isOpen() || window.AnimeDiscover.isOpen() || window.AnimeCalendar.isOpen()
    || (!$('an-results').hidden && !['search', 'extension', 'catch'].includes(STEPS[index]?.id));
  const isCovered = () => !document.body.classList.contains('mode-anime')
    || !!document.querySelector('.modal-backdrop.active, .ext-modal-overlay.active, .history-modal-overlay.active')
    || !$('an-ask').hidden
    || isElsewhere()
    || (isTomeOpen() && !!STEPS[index]?.target && !['tome', 'site'].includes(STEPS[index].id)) // lo señalado quedaría detrás
    || $('settings-modal-overlay')?.style.display === 'flex';

  function start() {
    if (!isOn()) timer = setInterval(tick, TICK_MS);
    hasVisited = false;
    const first = STEPS.findIndex(step => !step.isDone?.() && step.canShow?.() !== false);
    go(first);
    $('an-guide').hidden = false;
    $('gd-next').focus({ preventScroll: true });
  }

  function stop() {
    if (!isOn()) return;
    clearInterval(timer);
    index = -1;
    window.Companion.hide('guide');
    $('an-guide').hidden = true;
    if ($('an-guide').contains(document.activeElement)) document.activeElement.blur();
  }

  function go(next) {
    index = Math.max(0, Math.min(STEPS.length - 1, next));
    const step = STEPS[index];
    setRoom(step);
    base = step.mark?.();
    extra = '';
    render();
    tick();
  }

  /** Abre o cierra el tomo, los resultados y las opciones para que se vea lo que se va a señalar. */
  function setRoom(step) {
    if (step.isInTome) window.AnimeView.showTome();
    else window.AnimeView.showHome({ keepResults: step.id === 'search' });
    if (step.id === 'catch' && hasVisited) window.Companion.show('guide', ...CARD);
    else window.Companion.hide('guide');
  }

  /** Siguiente paso pendiente: los que ya están hechos no se repiten. */
  function advance() {
    let next = index + 1;
    while (STEPS[next] && (STEPS[next].isDone?.() || STEPS[next].canShow?.() === false)) next += 1;
    window.playSynth?.('click');
    go(next);
  }

  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  function render() {
    const step = STEPS[index];
    const isLast = index === STEPS.length - 1;
    const card = $('gd-card');
    card.dataset.step = step.id;
    setText($('gd-title'), step.title);
    setText($('gd-text'), step.text);
    setText($('gd-count'), isLast ? 'Fin' : `${index + 1} de ${STEPS.length - 1}`);
    $('gd-bar').hidden = step.id !== 'catch';
    $('gd-wait').hidden = !step.waiting;
    setText($('gd-wait-text'), step.waiting || '');
    $('gd-extras').hidden = !isLast;
    $('gd-do').hidden = !step.action;
    if (step.action) setText($('gd-do'), step.action[0]);
    $('gd-prev').hidden = index === 0;
    setText($('gd-next'), isLast ? 'Terminar' : 'Saltar');
    $('gd-next').classList.toggle('is-main', isLast);
    [...$('gd-dots').children].forEach((dot, i) => {
      dot.classList.toggle('is-now', i === index);
      dot.classList.toggle('is-past', i < index || isLast);
    });
    [...$('gd-extras').children].forEach(node => {
      node.setAttribute('aria-pressed', String(node.dataset.target === extra));
      node.hidden = !isVisible(document.querySelector(node.dataset.target));
    });
    card.classList.remove('is-new');
    void card.offsetWidth;
    card.classList.add('is-new');
    drawn = '';
  }

  function tick() {
    if (!isOn()) return;
    const isAway = isCovered();
    if (!isAway && $('an-guide').classList.contains('is-away')) render(); // al volver puede haber cambiado lo que se ve
    $('an-guide').classList.toggle('is-away', isAway);
    $('an-guide').inert = isAway;
    // Aurion pregunta algo al llegar el episodio: hace falta la ventana entera para contestar
    if (isAway) window.Companion.hide('guide');
    const step = STEPS[index];
    const need = step.needs?.();
    if (typeof need === 'string' && step.mark() === base) { go(STEPS.findIndex(item => item.id === need)); return; }
    if (step.mark && step.mark() !== base) {
      // Cerrar el tomo o vaciar la cola también cambia la marca, pero no es avanzar
      if (!step.isDone || step.isDone()) { advance(); return; }
      base = step.mark();
    }
    if (!isAway && !document.body.classList.contains('is-companion')) place();
  }

  /** Coloca el foco sobre la pieza y el bocadillo a su lado, donde quepa sin taparla. */
  function place() {
    const selector = extra || STEPS[index].target;
    const results = $('an-results');
    const isChoosing = STEPS[index].id === 'search' && !results.hidden;
    const inCorner = isChoosing || STEPS[index].id === 'catch'; // no tapa ni las portadas ni las burbujas
    const node = selector && !isChoosing ? document.querySelector(selector) : null;
    const target = isVisible(node) ? node.getBoundingClientRect() : null;
    const card = $('gd-card');
    const [w, h, W, H] = [card.offsetWidth, card.offsetHeight, window.innerWidth, window.innerHeight];
    const key = [target && [target.left, target.top, target.width, target.height].map(Math.round), w, h, W, H, isChoosing].join();
    if (key === drawn) return;
    drawn = key;

    const guide = $('an-guide');
    guide.classList.toggle('has-target', !!target);
    if (!target) {
      card.dataset.side = 'none';
      move(card, inCorner ? W - w - EDGE * 2 : (W - w) / 2, inCorner ? H - h - EDGE * 2 : Math.max(EDGE, (H - h) / 2));
      return;
    }
    const pad = 8;
    const box = {
      left: Math.max(4, target.left - pad), top: Math.max(4, target.top - pad),
      right: Math.min(W - 4, target.right + pad), bottom: Math.min(H - 4, target.bottom + pad)
    };
    const ring = $('gd-ring');
    move(ring, box.left, box.top);
    ring.style.width = `${box.right - box.left}px`;
    ring.style.height = `${box.bottom - box.top}px`;

    const midX = (box.left + box.right) / 2;
    const midY = (box.top + box.bottom) / 2;
    const clampX = x => Math.max(EDGE, Math.min(W - w - EDGE, x));
    const clampY = y => Math.max(EDGE, Math.min(H - h - EDGE, y));
    const spots = {
      right: [box.right + GAP, clampY(midY - h / 2), W - box.right - GAP - EDGE >= w],
      bottom: [clampX(midX - w / 2), box.bottom + GAP, H - box.bottom - GAP - EDGE >= h],
      top: [clampX(midX - w / 2), box.top - GAP - h, box.top - GAP - EDGE >= h],
      left: [box.left - GAP - w, clampY(midY - h / 2), box.left - GAP - EDGE >= w]
    };
    const side = Object.keys(spots).find(name => spots[name][2]);
    card.dataset.side = side || 'none';
    const [x, y] = side ? spots[side] : [clampX(W), clampY(H)];
    const isAcross = side === 'top' || side === 'bottom';
    const tail = isAcross ? Math.max(34, Math.min(w - 34, midX - x)) : Math.max(34, Math.min(h - 34, midY - y));
    card.style.setProperty('--tail', `${tail}px`);
    move(card, x, y);
  }

  function move(node, x, y) { node.style.translate = `${Math.round(x)}px ${Math.round(y)}px`; }

  /** Con TAB se pasa del bocadillo a la pieza señalada, no a lo que haya detrás en la página. */
  function onTab(event) {
    if (event.key !== 'Tab') return;
    const items = [...$('gd-card').querySelectorAll('button')].filter(isVisible);
    const isLeaving = document.activeElement === items[event.shiftKey ? 0 : items.length - 1];
    if (!isLeaving) return;
    const target = document.querySelector(extra || STEPS[index].target || '#an-stage');
    const focusable = 'button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]';
    const next = target?.matches(focusable) ? target : [...(target?.querySelectorAll(focusable) || [])].find(isVisible);
    event.preventDefault();
    (next || items[0]).focus({ preventScroll: true });
  }

  function init() {
    $('gd-card').addEventListener('keydown', onTab);
    $('gd-dots').replaceChildren(...STEPS.slice(0, -1).map(() => document.createElement('i')));
    $('gd-extras').replaceChildren(...EXTRAS.map(([name, target, text]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gd-extra';
      button.dataset.target = target;
      const title = document.createElement('b');
      title.textContent = name;
      const more = document.createElement('span');
      more.textContent = text;
      button.append(title, more);
      button.addEventListener('click', () => {
        extra = extra === target ? '' : target;
        [...$('gd-extras').children].forEach(node => node.setAttribute('aria-pressed', String(node.dataset.target === extra)));
        tick();
      });
      return button;
    }));
    $('gd-next').addEventListener('click', () => { if (index >= STEPS.length - 1) stop(); else advance(); });
    $('gd-prev').addEventListener('click', () => {
      let previous = index - 1;
      while (previous > 0 && STEPS[previous].canShow?.() === false) previous -= 1;
      window.playSynth?.('click');
      go(previous);
    });
    window.Companion.bindHandle($('gd-card'));
    $('gd-do').addEventListener('click', () => STEPS[index].action?.[1]());
    $('gd-close').addEventListener('click', () => { window.playSynth?.('click'); stop(); });
  }

  /** La vista avisa cuando se abre una web de verdad. */
  function onVisit() {
    visits += 1;
    hasVisited = true;
    if (isOn() && STEPS[index].id === 'catch') setRoom(STEPS[index]);
  }

  return { init, start, stop, onVisit, isOn };
})();
