/**
 * Aurion - Sonidos
 *
 * Una sola familia: madera, papel y una kalimba en re mayor. Se dibujan una vez, muestra a muestra,
 * y luego solo se reproducen. Todas las notas casan entre sí: si dos coinciden, suenan a acorde.
 *
 * Quien tiene un gesto propio pide su sonido. Lo demás lo recoge `listen`: ningún botón, interruptor,
 * barra ni casilla de texto se queda mudo aunque a nadie se le ocurriera ponérselo.
 */
window.AurionSounds = (function () {
  const NOTE = { D4: 293.66, A4: 440, D5: 587.33, 'F#5': 739.99, A5: 880 };
  const REPEAT_MS = 55;
  // Pentatónica de re: se puede recorrer deprisa y en cualquier orden sin que nada desafine
  const SCALE = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2, 9 / 4, 5 / 2];

  /** Suma a `out` una lámina golpeada: cada armónico [múltiplo, fuerza, segundos] se apaga a su ritmo. */
  function strike(out, rate, { at = 0, freq, gain, attack, partials }) {
    const start = Math.round(at * rate);
    for (const [ratio, level, decay] of partials) {
      const step = 2 * Math.PI * freq * ratio / rate;
      const end = Math.min(out.length, start + Math.round(decay * 7 * rate));
      for (let i = start; i < end; i++) {
        const t = (i - start) / rate;
        const rise = t < attack ? .5 - .5 * Math.cos(Math.PI * t / attack) : 1;
        out[i] += gain * level * rise * Math.exp(-t / decay) * Math.sin(step * (i - start));
      }
    }
  }

  /** Suma a `out` un roce: ruido sin graves ni agudos que entra y sale como una hoja al pasar. */
  function brush(out, rate, { at = 0, seconds, gain, low, high }) {
    const start = Math.round(at * rate), length = Math.round(seconds * rate);
    const soft = 1 - Math.exp(-2 * Math.PI * high / rate), deep = 1 - Math.exp(-2 * Math.PI * low / rate);
    let seed = 7, a = 0, b = 0, floor = 0;
    for (let i = 0; i < length && start + i < out.length; i++) {
      seed = (seed * 16807) % 2147483647;   // siempre el mismo roce
      a += soft * (seed / 1073741823.5 - 1 - a);
      b += soft * (a - b);
      floor += deep * (b - floor);
      out[start + i] += gain * (b - floor) * Math.sin(Math.PI * Math.sqrt(i / length)) ** 2;
    }
  }

  /** Una sala pequeña: cuatro ecos cruzados y apagados, muy por debajo de las notas. */
  function room(out, rate, amount) {
    const dry = out.slice();
    for (const [ms, back] of [[29.7, .62], [37.1, .6], [41.1, .58], [43.7, .56]]) {
      const size = Math.round(ms * rate / 1000), line = new Float32Array(size);
      let damp = 0;
      for (let i = 0; i < out.length; i++) {
        const heard = line[i % size];
        damp += .35 * (heard - damp);
        line[i % size] = dry[i] + damp * back;
        out[i] += heard * amount;
      }
    }
  }

  const kalimba = decay => [[1, 1, decay], [2, .16, decay * .5], [5.4, .05, .035]];
  const wood = [[1, 1, .03], [2.7, .3, .011], [5.1, .08, .004]];

  const RECIPES = {
    // Un toque de yema sobre madera
    click: { seconds: .16, draw(out, rate) {
      strike(out, rate, { freq: NOTE.A4, gain: .27, attack: .0025, partials: wood });
    } },
    // Pasar página o cerrar: el roce del papel y un golpe más grave
    origami: { seconds: .3, draw(out, rate) {
      brush(out, rate, { seconds: .13, gain: .34, low: 450, high: 1900 });
      strike(out, rate, { at: .035, freq: NOTE.D4, gain: .15, attack: .004, partials: [[1, 1, .038], [2.7, .16, .012]] });
    } },
    // Abrir, empezar, cambiar de sección: dos notas que suben
    chord: { seconds: 1.1, draw(out, rate) {
      strike(out, rate, { freq: NOTE.D5, gain: .17, attack: .004, partials: kalimba(.13) });
      strike(out, rate, { at: .075, freq: NOTE.A5, gain: .13, attack: .004, partials: kalimba(.15) });
      room(out, rate, .07);
    } },
    // Descarga terminada: cuatro notas, la última se queda sonando
    finish: { seconds: 2.4, draw(out, rate) {
      [['A4', .17, .2], ['D5', .165, .22], ['F#5', .15, .24], ['A5', .155, .42]].forEach(([name, gain, decay], i) => {
        strike(out, rate, { at: i * .12, freq: NOTE[name], gain, attack: .005, partials: kalimba(decay) });
      });
      room(out, rate, .11);
    } },
    // Pasar de una cosa a la siguiente: una lámina rozada, más aguda cuanto más lejos
    tick: { seconds: .3, draw(out, rate) {
      strike(out, rate, { freq: NOTE.D5, gain: .115, attack: .003, partials: [[1, 1, .045], [2, .12, .02], [5.4, .03, .008]] });
    } },
    // Escribir: la uña en la madera
    key: { seconds: .09, draw(out, rate) {
      strike(out, rate, { freq: NOTE.D5, gain: .075, attack: .002, partials: [[1, 1, .012], [2.7, .3, .006]] });
    } },
    // Un interruptor: sube al encender y baja al apagar
    on: { seconds: .3, draw(out, rate) {
      strike(out, rate, { freq: NOTE.A4, gain: .19, attack: .0025, partials: wood });
      strike(out, rate, { at: .06, freq: NOTE.D5, gain: .19, attack: .003, partials: kalimba(.04) });
    } },
    off: { seconds: .3, draw(out, rate) {
      strike(out, rate, { freq: NOTE.D5, gain: .17, attack: .0025, partials: wood });
      strike(out, rate, { at: .06, freq: NOTE.A4, gain: .19, attack: .003, partials: kalimba(.035) });
    } },
    // Arrancar la hoja de un día
    leaf: { seconds: .16, draw(out, rate) {
      brush(out, rate, { seconds: .11, gain: .3, low: 900, high: 3200 });
    } },
    // Pasar algo grande: un mes, una tanda de portadas
    sweep: { seconds: .42, draw(out, rate) {
      brush(out, rate, { seconds: .3, gain: .42, low: 350, high: 1700 });
      strike(out, rate, { at: .17, freq: NOTE.A4, gain: .1, attack: .005, partials: [[1, 1, .05], [2.7, .12, .012]] });
    } },
    // Quitar o descartar: dos notas que caen
    drop: { seconds: .5, draw(out, rate) {
      strike(out, rate, { freq: NOTE.A4, gain: .17, attack: .003, partials: kalimba(.05) });
      strike(out, rate, { at: .085, freq: NOTE.D4, gain: .2, attack: .004, partials: kalimba(.07) });
    } },
    // Sacar del tomo la lengüeta de una web
    pop: { seconds: .16, draw(out, rate) {
      const length = Math.round(.09 * rate);
      for (let i = 0, phase = 0; i < length; i++) {
        const t = i / length;
        phase += 2 * Math.PI * (NOTE.D4 + (NOTE.A5 - NOTE.D4) * t * t) / rate;
        out[i] += .24 * Math.sin(Math.PI * t) ** 1.5 * Math.sin(phase);
      }
    } },
    // Una descarga que falla: avisa sin asustar
    fail: { seconds: 1, draw(out, rate) {
      strike(out, rate, { freq: NOTE['F#5'], gain: .15, attack: .006, partials: kalimba(.11) });
      strike(out, rate, { at: .16, freq: NOTE.A4, gain: .19, attack: .006, partials: kalimba(.16) });
      room(out, rate, .08);
    } }
  };
  // Qué volumen de Ajustes manda en cada uno
  const CHANNELS = {
    touch: ['click', 'on', 'off', 'pop', 'drop', 'chord'], move: ['origami', 'tick', 'leaf', 'sweep'],
    type: ['key'], notice: ['finish', 'fail']
  };
  const channelOf = Object.fromEntries(Object.entries(CHANNELS).flatMap(([channel, types]) => types.map(type => [type, channel])));

  /** El sonido como muestras, con el final llevado a cero para que no chasquee. */
  function render(type, rate) {
    const { seconds, draw } = RECIPES[type];
    const out = new Float32Array(Math.round(seconds * rate));
    draw(out, rate);
    const fade = Math.round(.03 * rate);
    for (let i = 1; i <= fade; i++) out[out.length - i] *= (i - 1) / fade;
    return out;
  }

  let context = null;
  let turn = 0;
  let asked = 0;   // cuántas veces se ha pedido un sonido, suene o no
  const buffers = {};
  const lastAt = {};

  function bufferOf(type) {
    if (!buffers[type]) {
      const samples = render(type, context.sampleRate);
      buffers[type] = context.createBuffer(1, samples.length, context.sampleRate);
      buffers[type].copyToChannel(samples, 0);
    }
    return buffers[type];
  }

  /** Con el primer sonido se preparan los demás, de uno en uno y cuando no hay nada que hacer. */
  function prepare() {
    const next = Object.keys(RECIPES).find(type => !buffers[type]);
    if (next) window.requestIdleCallback?.(() => { bufferOf(next); prepare(); });
  }

  let volumes = { all: 100, touch: 100, move: 100, type: 100, notice: 100 };
  const setVolumes = next => { volumes = { ...volumes, ...next }; };

  /** El oído no nota la mitad de fuerza como la mitad de volumen: la curva lo compensa. */
  const gainOf = type => (volumes.all / 100 * volumes[channelOf[type]] / 100) ** 1.5;

  /** Sube por la escala y vuelve a bajar: una tira sin fin nunca salta de golpe de aguda a grave. */
  function pitchOf(step) {
    const lap = 2 * (SCALE.length - 1), at = ((Math.round(step) % lap) + lap) % lap;
    return SCALE[Math.min(at, lap - at)];
  }

  /** Dice si ha sonado. */
  function play(type, speed = 0) {
    asked += 1;
    if (!RECIPES[type] || !gainOf(type)) return false;
    // Al pasar el ratón sin haber tocado nada aún, el navegador guarda los sonidos y los soltaría juntos
    if (type === 'tick' && window.navigator?.userActivation?.hasBeenActive === false) return false;
    const now = performance.now();
    if (now - (lastAt[type] ?? -Infinity) < REPEAT_MS) return false;   // dos avisos del mismo clic
    lastAt[type] = now;
    context ||= new AudioContext();
    if (context.state === 'suspended') context.resume();
    const source = context.createBufferSource();
    source.buffer = bufferOf(type);
    // Ningún toque de madera suena igual que el anterior
    if (speed) source.playbackRate.value = speed;
    else if (type === 'click' || type === 'key') source.playbackRate.value = [1, .965, 1.03, .985][turn++ % 4];
    const level = context.createGain();
    level.gain.value = gainOf(type);
    source.connect(level);
    level.connect(context.destination);
    source.start();
    prepare();
    return true;
  }

  /** La nota del lugar por el que se pasa: `step` es su puesto en la fila. */
  const tick = step => play('tick', pitchOf(step));

  // ---------------------------------------------------------------- lo que nadie ha pedido
  const BUTTONS = 'button, a[href], summary, select, [role="button"], [role="tab"], [role="option"]';
  const isText = node => !!node?.matches?.('textarea, input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"])');

  /** Cuando los demás ya han atendido el gesto, y solo si ninguno ha pedido un sonido. */
  function ifSilent(act) {
    const before = asked;
    setTimeout(() => { if (asked === before) act(); });
  }

  function listen() {
    window.addEventListener('click', event => {
      const { target } = event;
      // Un clic dado por programa no es del usuario, y las casillas suenan al cambiar
      if (!event.isTrusted || !target?.closest || isText(target) || target.closest('label, input')) return;
      if (target.closest(BUTTONS) || getComputedStyle(target).cursor === 'pointer') ifSilent(() => play('click'));
    }, true);

    window.addEventListener('change', event => {
      const { target } = event;
      if (!event.isTrusted) return;
      if (target.type === 'checkbox') ifSilent(() => play(target.checked ? 'on' : 'off'));
      else if (target.type === 'radio' || target.matches?.('select')) ifSilent(() => play('click'));
    }, true);

    const places = new WeakMap();
    window.addEventListener('input', event => {
      const { target } = event;
      if (!event.isTrusted) return;
      if (isText(target)) { ifSilent(() => play('key')); return; }
      if (target.type !== 'range' || target.dataset?.ownSound !== undefined) return;
      // Una barra recorre la escala de punta a punta
      const low = Number(target.min || 0), high = Number(target.max || 100);
      const place = Math.round((target.value - low) / (high - low || 1) * (SCALE.length - 1));
      if (places.get(target) === place) return;
      places.set(target, place);
      ifSilent(() => tick(place));
    }, true);

    // Moverse con el teclado: suena si el foco ha cambiado de sitio
    let walked = 0;
    window.addEventListener('keydown', event => {
      if (!event.isTrusted || !/^(Tab|Arrow|Home$|End$)/.test(event.key)) return;
      const from = document.activeElement, way = event.shiftKey || /Left|Up|Home/.test(event.key) ? -1 : 1;
      ifSilent(() => { if (document.activeElement !== from) tick(walked += way); });
    }, true);
  }
  if (window.addEventListener) listen();

  return { play, tick, render, setVolumes, channelOf, types: Object.keys(RECIPES) };
})();

window.playSynth = window.AurionSounds.play;
window.playTick = window.AurionSounds.tick;

// Lo llama Python al terminar bien una cola
window.onBatchFinished = () => window.AurionSounds.play('finish');
