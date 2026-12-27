/**
 * Aurion - Lo que sale en Discord
 *
 * Una tarjeta que sale del borde derecho cuando hay algo que contestar: si se enseña, y si el anime es el que
 * parece. Contestado, se guarda en una pestaña junto a la de Opciones, que se aparta para hacerle sitio.
 * Python mira qué se está viendo y lo manda (core/presence.py); aquí solo se pinta y se contesta.
 */
window.DiscordCard = (function () {
  const Library = window.AnimeLibrary;
  const $ = id => document.getElementById(id);
  const say = (id, text) => { const node = $(id); if (node.textContent !== text) node.textContent = text; };
  const MAX_RESULTS = 12;

  let host = null;
  let state = null;
  let isPicking = false;       // buscando el anime a mano
  let readAt = 0;              // cuándo llegó la última posición
  let ticking = 0;
  let search = { timer: 0, request: 0 };
  const asked = new Set();     // lo que ya se ha preguntado: cerrar la tarjeta no la vuelve a abrir

  const isOpen = () => $('dc').classList.contains('is-open');

  /** Lo que hay que preguntar ahora, o '' si nada. */
  function question({ answer, playing } = state) {
    if (!playing || answer === false || playing.status === 'hidden') return '';
    if (answer === null) return playing.status === 'looking' ? '' : 'share';
    return playing.status === 'confirm' || playing.status === 'unknown' ? `which:${playing.key}` : '';
  }

  // ---------------------------------------------------------------- abrir y guardar
  function toggle(open, { restoreFocus = false, isSilent = false } = {}) {
    if (open === isOpen()) return;
    const card = $('dc');
    if (open) host.beforeOpen();
    else isPicking = false;
    if (!isSilent) window.playSynth?.(open ? 'sweep' : 'origami');
    card.inert = !open;
    card.classList.toggle('is-open', open);
    $('dc-tab').setAttribute('aria-expanded', String(open));
    placeTab();
    paint();
    clearInterval(ticking);
    if (open) ticking = setInterval(paintTime, 1000);
    else if (restoreFocus) $('dc-tab').focus({ preventScroll: true });
  }

  /** La pestaña está mientras haya algo que enseñar; con la tarjeta fuera, se esconde debajo. */
  function placeTab() {
    const has = !!state?.isReady && state.answer !== false && (state.answer === true || !!state.playing) && !isOpen();
    $('dc-tab').inert = !has;
    $('anime-stage').classList.toggle('has-discord', has);
  }

  // ---------------------------------------------------------------- pintar
  const clock = seconds => {
    const total = Math.max(0, Math.floor(seconds)), pad = n => String(n).padStart(2, '0');
    const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  };

  function paintTime() {
    const playing = state?.playing;
    const hasTime = typeof playing?.position === 'number' && playing.duration > 0;
    $('dc-time').hidden = !hasTime;
    if (!hasTime) return;
    const at = Math.min(playing.duration, playing.position + (playing.paused ? 0 : (performance.now() - readAt) / 1000));
    $('dc-bar').style.setProperty('--at', playing.paused ? 1 : at / playing.duration);    // en pausa Discord la enseña parada y llena
    say('dc-at', clock(at));
    say('dc-end', clock(playing.paused ? at : playing.duration));
  }

  function heading(playing) {
    if (isPicking) return ['¿Qué anime es?', 'Escribe su nombre y elige la temporada. Aurion se acordará.'];
    if (!playing) return ['Nada en marcha', 'Abre un episodio de tu carpeta y saldrá aquí.'];
    if (playing.isAdult) return ['Esto no se enseña', 'El contenido para adultos nunca sale en Discord.'];
    if (playing.status === 'hidden') return ['Esta serie no se enseña', 'Me pediste que no saliera en Discord.'];
    if (playing.status === 'looking') return ['Buscando el anime', 'AniList no ha contestado todavía. Lo intento otra vez en un momento.'];
    if (playing.status === 'unknown') return ['¿Qué estás viendo?', `No reconozco «${playing.file}».${state.answer === null ? ' Dime cuál es y te pregunto si enseñarlo en Discord.' : ''}`];
    if (state.answer === null) return ['¿Lo enseño en Discord?', 'Quien mire tu perfil verá qué anime estás viendo. Solo cuentan los de tu carpeta.'];
    if (playing.status === 'confirm') return ['¿Es este anime?', 'Dímelo una vez y no te lo pregunto más.'];
    return {
      on: ['Sale en tu perfil', 'Así lo ven tus amigos: la imagen abre AniList y los botones, Aurion. Discord no te enseña a ti tus propios botones.'],
      closed: ['Discord no está abierto', 'En cuanto lo abras, saldrá en tu perfil.'],
      refused: ['Discord no lo acepta', 'Mira en Discord, Ajustes, Privacidad de actividad, que esté permitido compartirla.']
    }[state.discord] || ['Preparando la tarjeta', 'Sale en unos segundos.'];
  }

  function paint() {
    if (!state) return;
    const { answer, playing } = state;
    const isKnown = !!playing && playing.status !== 'unknown';
    const status = playing?.status;
    const [title, text] = heading(playing);
    say('dc-title', title);
    say('dc-text', text);
    $('dc').classList.toggle('is-live', status === 'ok' && answer === true && state.discord === 'on');
    $('dc-look').hidden = !isKnown || isPicking;
    $('dc-look').classList.toggle('is-off', status === 'hidden');
    if (!isKnown) $('dc-picture').hidden = true;
    else {
      say('dc-name', playing.title);
      say('dc-below', playing.below);
      say('dc-third', playing.third || '');
      const hasScene = !!playing.scene && !isPicking && status !== 'hidden';
      $('dc-picture').hidden = !hasScene;
      document.querySelector(`input[name="dc-picture"][value="${state.picture || 'both'}"]`).checked = true;
      const image = !hasScene ? playing.image : { cover: playing.image, scene: playing.scene }[state.picture] || playing.art;
      if ($('dc-cover').getAttribute('src') !== image) { if (image) $('dc-cover').src = image; else $('dc-cover').removeAttribute('src'); }
    }
    paintTime();

    const isAsking = !isPicking && (answer === null || status === 'confirm') && isKnown && status !== 'hidden' && status !== 'looking';
    $('dc-answers').hidden = !isAsking;
    say('dc-yes', answer === null ? 'Sí, enseñarlo' : 'Sí, es este');
    say('dc-no', answer === null ? 'No, gracias' : 'No, es otro');
    $('dc-find').hidden = !(isPicking || status === 'unknown');
    $('dc-foot').hidden = isAsking && answer !== null;
    $('dc-other').hidden = !isKnown || playing.isAdult || status === 'looking';
    say('dc-other', isPicking ? 'Volver' : status === 'hidden' ? 'Enseñarla' : 'Es otro anime');
    $('dc-hide').hidden = answer === null || !playing || playing.isAdult || status === 'hidden' || status === 'looking';
    $('dc-off').hidden = answer === null && status !== 'unknown';
    say('dc-off', answer === null ? 'No preguntar más' : 'Apagar');
  }

  // ---------------------------------------------------------------- contestar
  async function share(isOn) {
    if (!state) return;
    state.answer = isOn;
    if (!isOn) toggle(false, { isSilent: true });
    window.SettingsModule.saveSettings({ discordPresence: isOn });
    placeTab();
    paint();
    await window.pyCall?.('set_presence', isOn);
  }

  async function yes() {
    const { answer, playing } = state;
    window.playSynth?.('on');
    // Con el anime en duda, decir que sí a enseñarlo es también decir que es ese
    const isDone = playing.status !== 'confirm' || await window.pyCall?.('choose_presence', playing.key, playing.id);
    if (answer === null) await share(true);
    if (!isDone) { say('dc-text', 'No he podido guardarlo. Inténtalo otra vez.'); return; }
    playing.status = 'ok';
    toggle(false, { isSilent: true });
  }

  async function no() {
    if (state.answer !== null) { pick(true); return; }
    window.playSynth?.('off');
    await share(false);
    window.showAurionToast?.('No enseñaré nada. Si cambias de idea, está en Ajustes, Aurion.');
  }

  function pick(isOn) {
    isPicking = isOn;
    paint();
    if (!isOn) return;
    $('dc-q').value = state.playing?.title || '';
    $('dc-q').focus();
    $('dc-q').select();
    ask();
  }

  async function choose(id, entry = null) {
    const { playing } = state;
    const isDone = await window.pyCall?.('choose_presence', playing.key, id);
    if (!isDone) { say('dc-text', 'No he podido guardarlo. Inténtalo otra vez.'); return; }
    isPicking = false;
    playing.status = id === null ? 'hidden' : 'ok';
    // Decir qué anime es no es dar permiso: queda por contestar si se enseña
    if (state.answer === null && id !== null) {
      if (entry) Object.assign(playing, { id, title: entry.title, image: entry.image, art: entry.image, scene: '', third: '' });
      paint();
      $('dc-yes').focus();
      return;
    }
    toggle(false);
  }

  function ask() {
    clearTimeout(search.timer);
    const query = $('dc-q').value.trim(), request = ++search.request;
    if (query.length < 2) { $('dc-results').replaceChildren(); return; }
    $('dc-find').setAttribute('aria-busy', 'true');
    search.timer = setTimeout(async () => {
      const groups = await Promise.resolve(window.pyCall?.('search_anime', query)).catch(() => null);
      if (request !== search.request) return;
      $('dc-find').removeAttribute('aria-busy');
      renderResults(groups);
    }, 350);
  }

  function renderResults(groups) {
    const note = text => { const node = document.createElement('p'); node.textContent = text; return node; };
    if (!Array.isArray(groups)) { $('dc-results').replaceChildren(note('AniList no contesta. Prueba en un momento.')); return; }
    const entries = groups.slice(0, 4).flatMap(group => group.entries.map(entry => ({ entry, name: group.title }))).slice(0, MAX_RESULTS);
    if (!entries.length) { $('dc-results').replaceChildren(note('No encuentro ninguno con ese nombre.')); return; }
    $('dc-results').replaceChildren(...entries.map(({ entry }) => {
      const button = document.createElement('button');
      button.type = 'button';
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = Library.thumbUrl(entry.image);
      const words = document.createElement('span'), title = document.createElement('b'), more = document.createElement('i');
      title.textContent = entry.title;
      more.textContent = [entry.label, entry.year].filter(Boolean).join(', ');
      words.append(title, more);
      button.append(image, words);
      button.addEventListener('click', () => { window.playSynth?.('on'); choose(entry.id, entry); });
      return button;
    }));
    $('dc-results').scrollTop = 0;
  }

  // ---------------------------------------------------------------- arranque
  function receive(next) {
    if (!next) return;
    const isOther = next.playing?.key !== state?.playing?.key;
    state = next;
    readAt = performance.now();
    if (isOther) isPicking = false;
    const pending = question();
    if (pending && !asked.has(pending)) {
      asked.add(pending);
      if (!isOpen()) { toggle(true); return; }
    }
    if (next.answer === false && isOpen()) toggle(false);
    placeTab();
    paint();
  }

  function init(hooks) {
    host = hooks;
    const click = (id, act) => $(id).addEventListener('click', act);
    click('dc-tab', async () => { const fresh = await window.pyCall?.('get_presence'); if (fresh) receive(fresh); toggle(true); });
    click('dc-close', event => toggle(false, { restoreFocus: event.detail === 0 }));
    click('dc-yes', yes);
    click('dc-no', no);
    click('dc-other', () => { if (state.playing.status === 'hidden') choose(state.playing.id); else pick(!isPicking); });
    click('dc-hide', () => choose(null));
    click('dc-off', () => { window.playSynth?.('off'); share(false); });
    $('dc-picture').addEventListener('change', event => {
      state.picture = event.target.value;
      paint();
      window.pyCall?.('set_presence_picture', state.picture);
    });
    $('dc-q').addEventListener('input', ask);
    $('dc').addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (isPicking) pick(false);
      else toggle(false, { restoreFocus: true });
    });
    window.onPresence = receive;
    window.pyCall?.('get_presence')?.then?.(receive);
  }

  return { init, share, close: options => toggle(false, options), isOpen, isReady: () => !!state?.isReady };
})();
