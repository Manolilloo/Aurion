/**
 * Aurion - El tocadiscos de la sección Anime
 * Al elegir un tomo suena su opening, o su ending si es lo último que se eligió. Los datos salen de AnimeThemes (core/openings.py); el
 * audio llega por trozos y se une aquí, lo que permite medirlo y mover el vinilo a su ritmo.
 * Las secuencias (presentación, cambio de disco) viven en anime_motion.js.
 */
window.AnimeMusic = (function () {
  const $ = id => document.getElementById(id);
  const Motion = window.AnimeMotion;
  const Library = window.AnimeLibrary;
  const VOLUME_KEY = 'aurion_anime_volume';
  const KIND_KEY = 'aurion_anime_theme';
  const NAMES = { OP: 'Opening', ED: 'Ending' };
  const CHUNK_BYTES = 1024 * 1024;   // igual que en core/openings.py
  const LIKELY_CHUNKS = 4;           // un opening ocupa unos 3 MB: se piden de golpe
  const KEPT_SONGS = 4;
  const FRAME_MS = 15;
  const BARS = 56;
  const ARM_START = 10;
  const ARM_END = 30;

  const el = {};
  const audio = new Audio();
  const songs = new Map();           // audio ya descargado: url -> blob
  let series = null;                 // { title, cover, scene, from }
  let themes = [];                   // openings y endings
  let kind = localStorage.getItem(KIND_KEY) === 'ED' ? 'ED' : 'OP'; // lo que prefiere el usuario
  let tracks = [];                   // los de ese tipo, o los otros si la serie no tiene
  let index = 0;
  let loadId = 0;                    // invalida las esperas al cambiar de serie o de canción
  let state = 'off';                 // off | idle | loading | playing | error
  let context = null;
  let analyser = null;
  let levels = null;
  let frame = 0;
  let lastFrame = 0;
  let bassFloor = 0;
  let beat = 0;
  let waveColor = '';
  let colorAge = 0;
  let volume = readVolume();

  function readVolume() {
    const saved = localStorage.getItem(VOLUME_KEY);
    const value = saved === null ? 0.5 : Number(saved);
    return value >= 0 && value <= 1 ? value : 0.5;
  }

  const isActive = () => document.body.classList.contains('mode-anime');
  const track = () => tracks[index];

  // ---------------------------------------------------------------- audio
  function decode(chunk) {
    const text = atob(chunk.data);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return bytes;
  }

  async function fetchSong(url) {
    if (songs.has(url)) return songs.get(url);
    const ask = position => window.pyCall('get_opening_audio', url, position * CHUNK_BYTES);
    // Los trozos que caen más allá del final vuelven vacíos y se ignoran
    const early = Array.from({ length: LIKELY_CHUNKS }, (_, i) => ask(i).catch(() => null));
    const first = await early[0];
    if (!first?.total) throw new Error('El opening no está disponible');
    const count = Math.ceil(first.total / CHUNK_BYTES);
    const chunks = await Promise.all(Array.from({ length: count }, (_, i) => early[i] || ask(i)));
    if (chunks.some(chunk => !chunk?.data)) throw new Error('El opening ha llegado incompleto');
    const blob = URL.createObjectURL(new Blob(chunks.map(decode), { type: first.type }));
    songs.set(url, blob);
    if (songs.size > KEPT_SONGS) {
      const oldest = [...songs.keys()].find(key => songs.get(key) !== audio.src);
      URL.revokeObjectURL(songs.get(oldest));
      songs.delete(oldest);
    }
    return blob;
  }

  /** El analizador se intercala una sola vez; si falla, la música suena igual, sin ondas. */
  function connect() {
    if (!context) {
      try {
        context = new AudioContext();
        analyser = context.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.78;
        levels = new Uint8Array(analyser.frequencyBinCount);
        const source = context.createMediaElementSource(audio);
        source.connect(analyser);
        analyser.connect(context.destination);
      } catch (_) {
        analyser = null;
      }
    }
    return context?.state === 'suspended' ? context.resume() : null;
  }

  let fade = 0;
  function fadeTo(target, ms, onDone) {
    clearInterval(fade);
    const from = audio.volume;
    const start = performance.now();
    fade = setInterval(() => {
      const step = Math.min(1, (performance.now() - start) / ms);
      audio.volume = from + (target - from) * step;
      if (step === 1) { clearInterval(fade); onDone?.(); }
    }, 30);
  }

  // ---------------------------------------------------------------- estado y textos
  function setState(next) {
    state = next;
    el.deck.dataset.state = next;
    const song = track();
    const name = song ? `${song.title}${song.artist ? `, de ${song.artist}` : ''}` : '';
    el.disc.setAttribute('aria-label', `${next === 'playing' ? 'Pausar' : next === 'error' ? 'Reintentar' : 'Reproducir'} ${name}`);
    el.disc.setAttribute('aria-busy', String(next === 'loading'));
    if (next === 'playing') startMeter(); else stopMeter();
  }

  function showTrack() {
    const song = track();
    const hasBoth = new Set(themes.map(theme => theme.kind)).size > 1;
    const name = NAMES[song.kind];
    const place = tracks.length > 1 ? `${song.number} de ${tracks.at(-1).number}` : '';
    // Con los dos tipos, el nombre ya lo dice el botón marcado
    el.tag.textContent = hasBoth ? place : [name, place].filter(Boolean).join(' ');
    el.kinds.hidden = !hasBoth;
    el.kinds.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.kind === song.kind)));
    el.prev.setAttribute('aria-label', `${name} anterior`);
    el.next.setAttribute('aria-label', `${name} siguiente`);
    el.title.textContent = song.title;
    el.title.title = song.title;
    el.artist.textContent = song.artist;
    el.artist.title = song.artist;
    el.artist.hidden = !song.artist;
    el.prev.hidden = el.next.hidden = tracks.length < 2;
    setProgress(0);
  }

  function setProgress(ratio) {
    el.ring.style.strokeDashoffset = String(1 - ratio);
    el.arm.style.setProperty('--arm', `${ARM_START + (ARM_END - ARM_START) * ratio}deg`);
  }

  function setVolume(value, isSaved = true) {
    volume = value;
    el.volume.value = String(Math.round(value * 100));
    el.volume.style.setProperty('--level', `${value * 100}%`);
    el.mute.setAttribute('aria-pressed', String(value === 0));
    el.mute.setAttribute('aria-label', value === 0 ? 'Activar la música' : 'Silenciar la música');
    el.mute.title = value === 0 ? 'Sin música: los tomos no sonarán al elegirlos' : 'Silenciar';
    if (isSaved) localStorage.setItem(VOLUME_KEY, String(value));
    if (state === 'playing') { clearInterval(fade); audio.volume = value; }
  }

  // ---------------------------------------------------------------- ondas y pulso
  function startMeter() {
    if (frame || Motion.isReduced()) return;
    const draw = now => {
      frame = requestAnimationFrame(draw);
      if (now - lastFrame < FRAME_MS) return;
      lastFrame = now;
      if (audio.duration) setProgress(audio.currentTime / audio.duration);
      if (analyser) drawWave();
    };
    frame = requestAnimationFrame(draw);
  }

  function stopMeter() {
    cancelAnimationFrame(frame);
    frame = 0;
    beat = 0;
    [el.label, el.scenery].forEach(node => { node.style.scale = ''; });
    el.wave.getContext('2d').clearRect(0, 0, el.wave.width, el.wave.height);
  }

  function drawWave() {
    analyser.getByteFrequencyData(levels);
    const bass = (levels[1] + levels[2] + levels[3]) / 765;
    // El golpe es lo que el grave sobresale de su propia media reciente
    beat = Math.max(beat * 0.86, Math.min(1, Math.max(0, bass - bassFloor) * 5));
    bassFloor += (bass - bassFloor) * 0.06;
    el.label.style.scale = String(1 + beat * 0.12);
    el.scenery.style.scale = String(1 + beat * 0.014);
    el.bars.forEach((bar, i) => { bar.style.transform = `scaleY(${0.14 + levels[2 + i * 7] / 300})`; });

    const pen = el.wave.getContext('2d');
    const size = el.wave.width;
    const radius = size * 0.345;
    pen.clearRect(0, 0, size, size);
    if (colorAge-- <= 0) { waveColor = getComputedStyle(el.wave).color; colorAge = 40; } // la portada puede cambiarlo
    pen.strokeStyle = waveColor;
    pen.lineWidth = size * 0.011;
    pen.lineCap = 'round';
    pen.beginPath();
    for (let i = 0; i < BARS; i += 1) {
      const mirrored = i < BARS / 2 ? i : BARS - 1 - i; // simétrica: no se ve el corte de graves a agudos
      const height = size * (0.008 + Math.pow(levels[2 + mirrored * 2] / 255, 1.7) * 0.13);
      const angle = (i + 0.5) / BARS * Math.PI * 2 + Math.PI / 2;
      pen.moveTo(size / 2 + Math.cos(angle) * radius, size / 2 + Math.sin(angle) * radius);
      pen.lineTo(size / 2 + Math.cos(angle) * (radius + height), size / 2 + Math.sin(angle) * (radius + height));
    }
    pen.stroke();
  }

  // ---------------------------------------------------------------- reproducción
  /** `arrival`: 'intro' (presentación a pantalla completa), 'swap' (cambio de disco) o nada. */
  async function start(arrival) {
    const id = ++loadId;
    const song = track();
    if (!song) return;
    if (volume === 0) setVolume(0.5);
    setState('loading');
    try {
      connect(); // sin esperar: un contexto que tarda en despertar no debe frenar la descarga
      const blob = await fetchSong(song.audio);
      if (id !== loadId || !isActive()) { if (id === loadId) setState('idle'); return; }
      if (audio.src !== blob) audio.src = blob;
      audio.volume = 0;
      await audio.play();
      if (id !== loadId) return;
    } catch (_) {
      if (id !== loadId) return;
      el.deck.classList.remove('is-arriving');
      setState('error');
      return;
    }
    fadeTo(volume, 700);
    setState('playing');
    if (arrival === 'intro') {
      Motion.playIntro({ host: el.drop, scene: series.scene, deck: el.deck, disc: el.disc, song, cover: series.cover });
    } else {
      el.deck.classList.remove('is-arriving');
    }
  }

  function pause(ms = 260) {
    loadId += 1;
    Motion.stopIntro();
    if (state !== 'playing') { if (state === 'loading') setState('idle'); return; }
    setState('idle');
    fadeTo(0, ms, () => audio.pause());
  }

  function toggle() {
    if (state === 'playing' || state === 'loading') pause(); else start();
  }

  /** Los de un tipo; si la serie solo tiene del otro, esos. */
  const themesOf = wanted => {
    const mine = themes.filter(theme => theme.kind === wanted);
    return mine.length ? mine : themes;
  };

  /** El que sonaba en ese episodio: al elegir la temporada 22 de One Piece no toca «We Are!». */
  function trackFor(list, episode) {
    if (!episode) return 0;
    const has = ([from, to]) => episode >= from && (to === null || episode <= to);
    const exact = list.findIndex(theme => theme.episodes?.some(has));
    return exact >= 0 ? exact : Math.max(0, list.findLastIndex(theme => theme.episodes?.length && theme.episodes[0][0] <= episode));
  }

  function change(step) {
    if (tracks.length > 1) goTo(tracks, (index + step + tracks.length) % tracks.length, step);
  }

  function setKind(next) {
    if (track()?.kind === next) return;
    kind = next;
    localStorage.setItem(KIND_KEY, next);
    const list = themesOf(next);
    goTo(list, trackFor(list, series.from), next === 'ED' ? 1 : -1);
  }

  function goTo(list, position, step) {
    const wasOn = state === 'playing' || state === 'loading';
    loadId += 1;
    Motion.stopIntro();
    clearInterval(fade);
    audio.pause();
    setState('idle');
    tracks = list;
    index = position;
    Motion.swapDisc({ disc: el.plate, texts: el.texts, step, onSwap: showTrack });
    if (wasOn) start('swap');
  }

  /**
   * Prepara el disco de una serie. Con `isChosen` (el usuario ha elegido el tomo) además suena,
   * salvo que la música esté silenciada.
   */
  async function load({ title, cover, scene, isChosen, from = 0 }) {
    if (!el.deck) return;
    if (series && series.title === title) {
      if (cover) { series.cover = cover; setCover(cover); }
      if (from !== series.from) {
        series.from = from;
        const position = trackFor(tracks, from);
        if (from && tracks.length && position !== index) goTo(tracks, position, position > index ? 1 : -1);
      }
      if (isChosen && volume > 0 && state === 'idle' && tracks.length) start();
      return;
    }
    pause(420);
    const id = ++loadId;
    series = { title, cover, scene, from };
    themes = [];
    tracks = [];
    index = 0;
    el.deck.hidden = true;
    setState('off');
    if (!title) return;
    let found = null;
    try {
      const { id: anilistId } = await Library.detailsFor(title);
      if (anilistId && id === loadId) found = await window.pyCall('get_openings', anilistId);
    } catch (_) { /* sin red: la sección sigue igual, sin tocadiscos */ }
    if (id !== loadId) return;
    if (!found?.length) { if (!found) series = null; return; } // sin respuesta: se reintenta al volver
    themes = found;
    tracks = themesOf(kind);
    index = trackFor(tracks, series.from);
    setCover(cover);
    showTrack();
    setState('idle');
    const plays = isChosen && volume > 0 && isActive();
    const hasIntro = plays && !Motion.isReduced();
    el.deck.classList.toggle('is-arriving', hasIntro);
    el.deck.hidden = false;
    if (plays) start(hasIntro ? 'intro' : '');
  }

  function setCover(cover) {
    el.art.hidden = !cover;
    if (cover) el.art.src = Library.thumbUrl(cover);
  }

  function onKey(event) {
    if (event.key.toLowerCase() !== 'm' || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    if (!isActive() || el.deck.hidden || event.target.closest?.('input:not([type="range"]), textarea, [contenteditable]')) return;
    if (document.querySelector('.modal-backdrop.active, body.settings-open, .ext-modal-overlay.active, .an-ask:not([hidden])')) return;
    window.playSynth?.('click');
    toggle();
  }

  function init() {
    if (el.deck || !$('an-deck')) return;
    Object.assign(el, {
      deck: $('an-deck'), disc: $('an-disc'), plate: $('an-disc-plate'), label: $('an-disc-label'), art: $('an-disc-art'), wave: $('an-disc-wave'),
      ring: $('an-disc-ring'), arm: $('an-disc-arm'), tag: $('an-deck-tag'), kinds: $('an-deck-kinds'), title: $('an-deck-title'), artist: $('an-deck-artist'),
      prev: $('an-deck-prev'), next: $('an-deck-next'), mute: $('an-deck-mute'), volume: $('an-deck-volume'), drop: $('an-drop'), scenery: $('an-scenery')
    });
    el.texts = [el.tag, el.title, el.artist];
    el.bars = [...el.deck.querySelectorAll('.an-eq i')];
    setVolume(volume, false);
    el.disc.addEventListener('click', toggle);
    el.prev.addEventListener('click', () => change(-1));
    el.next.addEventListener('click', () => change(1));
    el.kinds.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button) { window.playSynth?.('click'); setKind(button.dataset.kind); }
    });
    el.volume.addEventListener('input', () => setVolume(el.volume.value / 100));
    el.mute.addEventListener('click', () => {
      if (volume > 0) { setVolume(0); pause(); } else { setVolume(0.5); start(); }
    });
    audio.addEventListener('ended', () => {
      if (tracks.length > 1) { change(1); start('swap'); return; }
      setState('idle');
      setProgress(0);
    });
    // Sin ondas (movimiento reducido) el avance se marca igualmente
    audio.addEventListener('timeupdate', () => { if (!frame && audio.duration && state === 'playing') setProgress(audio.currentTime / audio.duration); });
    document.addEventListener('keydown', onKey);
    // YouTube tiene su propio sonido
    new MutationObserver(() => { if (!isActive()) pause(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  return { init, load, pause };
})();
