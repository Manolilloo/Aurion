/**
 * Aurion - Sonidos
 *
 * Una sola familia: madera, papel y una kalimba en re mayor. Se dibujan una vez, muestra a muestra,
 * y luego solo se reproducen. Todas las notas casan entre sí: si dos coinciden, suenan a acorde.
 */
window.AurionSounds = (function () {
  const NOTE = { D4: 293.66, A4: 440, D5: 587.33, 'F#5': 739.99, A5: 880 };
  const REPEAT_MS = 55;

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
    } }
  };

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

  const isMuted = type => (type === 'finish'
    ? window.SettingsModule?.getSettings?.()?.notifySound === false
    : !!window.__aurionMuteAudio);

  /** `force` lo hace sonar aunque esté apagado: es el botón de escuchar de Ajustes. */
  function play(type, force = false) {
    if (!RECIPES[type] || (!force && isMuted(type))) return;
    const now = performance.now();
    if (now - (lastAt[type] ?? -Infinity) < REPEAT_MS) return;   // dos avisos del mismo clic
    lastAt[type] = now;
    context ||= new AudioContext();
    if (context.state === 'suspended') context.resume();
    const source = context.createBufferSource();
    source.buffer = bufferOf(type);
    // Ningún toque de madera suena igual que el anterior
    if (type === 'click') source.playbackRate.value = [1, .965, 1.03, .985][turn++ % 4];
    source.connect(context.destination);
    source.start();
    prepare();
  }

  return { play, render, types: Object.keys(RECIPES) };
})();

window.playSynth = window.AurionSounds.play;

// Lo llama Python al terminar bien una cola
window.onBatchFinished = () => window.AurionSounds.play('finish');
