/**
 * Aurion - La línea de YouTube
 *
 * Lleva los muelles de todo lo que la línea sabe hacer: apoyar el buscador, recortar por las
 * puntas, partirse en un tramo por vídeo, enroscarse para el audio y llenarse al descargar.
 * youtube_tube.js la dibuja; aquí se decide su grosor, su color y por dónde pasa.
 */
window.YouTubeLine = (function () {
  const Tube = window.YouTubeTube;
  const SPEED = { a: 40, b: 40, p: 12, coil: 9, split: 10, h: 16, busy: 14 };
  const calmQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const MANY = 90;   // a partir de aquí los tramos ya no caben con hueco entre ellos

  const now_ = { h: 12, a: 0, b: 1, p: 0, coil: 0, split: 0, busy: 0 };
  const goal = { ...now_ };
  const speed = {};
  const pluckState = { value: 0, speed: 0, x: 0 };
  const pointer = { x: 0, y: 0, cx: 0, cy: 0 };
  let canvases = [], back = null, front = null, colours = null;
  let isShown = false;
  let onFlat = () => {};
  let size = { width: 0, height: 0, scale: 1 };
  let rail = { x: 44, y: 300, w: 800 };
  let segments = [];
  let pulses = [];
  let phase = 0, spin = 0, frame = 0, last = 0, rested = 0, moving = true;
  let searching = false, nextPulse = 0;
  let awake = false;
  let onFrame = () => {};

  /** `flatCallback` avisa si este equipo no puede dibujar el tubo. */
  function init(backCanvas, frontCanvas, frameCallback, flatCallback) {
    canvases = [backCanvas, frontCanvas];
    onFrame = frameCallback;
    onFlat = flatCallback;
    whenSmooth(build);
  }

  /**
   * Crear el tubo obliga a esperar a la tarjeta gráfica, y al abrir Aurion está ocupada pintando
   * la ventana: se hace cuando ya van varios fotogramas seguidos a tiempo.
   */
  function whenSmooth(action) {
    const started = performance.now();
    let previous = started, steady = 0;
    requestAnimationFrame(function look(time) {
      steady = time - previous < 26 ? steady + 1 : 0;
      previous = time;
      if (time - started > 700 && steady > 12 || time - started > 4000) action();
      else requestAnimationFrame(look);
    });
  }

  function build() {
    if (back || !canvases.length) return;
    try {
      back = Tube.make(canvases[0], 0, Tube.POINTS - 1);
      front = Tube.make(canvases[1], Tube.FIRST, Tube.LAST);
      kick();
    } catch (error) { giveUp(error); }
  }

  function giveUp(error) {
    console.warn('[YouTube] Sin tubo en 3D:', error);
    back = front = null;
    canvases = [];
    onFlat();
  }

  function kick() {
    moving = true;
    if (!frame && awake) { last = performance.now(); frame = requestAnimationFrame(tick); }
  }

  function tick(time) {
    frame = requestAnimationFrame(tick);
    if (document.hidden) { last = time; return; }
    if (!moving && time - rested < 30) return;   // en reposo basta con la mitad de fotogramas
    rested = time;
    const calm = calmQuery.matches;
    const dt = Math.min(.034, (time - last) / 1000);
    last = time;
    let alive = Tube.step(dt, time, calm);

    for (const key in SPEED) {
      const stiff = SPEED[key], damping = key === 'h' ? .5 : 1;
      let v = speed[key] || 0;
      for (let i = 0; i < 4; i++) {
        v += (stiff * stiff * (goal[key] - now_[key]) - 2 * damping * stiff * v) * dt / 4;
        now_[key] += v * dt / 4;
      }
      speed[key] = v;
      if (calm || (Math.abs(v) < .004 && Math.abs(goal[key] - now_[key]) < .001)) { now_[key] = goal[key]; speed[key] = 0; }
      else alive = true;
    }
    for (const part of segments) {
      for (const [key, target] of [['on', part.goalOn], ['up', part.goalUp], ['p', part.goalP]]) {
        if (part[key] === target) continue;
        part[key] += (target - part[key]) * Math.min(1, dt * 14);
        if (calm || Math.abs(target - part[key]) < .004) part[key] = target;
        else alive = true;
      }
    }
    if (calm) { pluckState.value = pluckState.speed = 0; }
    else {
      pluckState.speed += (-pluckState.value * 900 - pluckState.speed * 9) * dt;
      pluckState.value += pluckState.speed * dt;
      if (Math.abs(pluckState.value) > .05 || Math.abs(pluckState.speed) > 1) alive = true;
      else pluckState.value = pluckState.speed = 0;
      phase += dt * .5;
      if (goal.coil) { spin += dt * (goal.busy ? 7 : 1.6); alive = true; }
      pointer.cx += (pointer.x - pointer.cx) * Math.min(1, dt * 5);
      pointer.cy += (pointer.y - pointer.cy) * Math.min(1, dt * 5);
      if (searching && time > nextPulse) { nextPulse = time + 300; pulses.push({ u: .02, v: 1.05, big: true }); }
      if (goal.busy && !searching && Math.random() < dt * 3) pulses.push({ u: 0, v: .75 });
    }
    pulses = pulses.filter(pulse => (pulse.u += dt * pulse.v) < 1.1);
    if (pulses.length) alive = true;
    if (!render()) alive = true;   // el tubo aún se está preparando
    moving = alive;
    onFrame(now_, goal, rail);
    if (calm && !alive) { cancelAnimationFrame(frame); frame = 0; }
  }

  const cap = (distance, r, least) => (distance >= r ? r : Math.max(least, r * Math.sqrt(Math.max(0, 1 - (1 - Math.max(0, distance) / r) ** 2))));

  function render() {
    if (!colours || !back) return true;   // init() lo crea en cuanto puede
    const { x, w } = rail;
    const L = now_;
    const turns = Math.max(8, Math.round(w / 36));
    const base = L.h / 2;
    const tight = segments.length > MANY;
    let index = 0, covered = 0;

    Tube.pack((u, f, share, out) => {
      if (f == null) {
        const grow = Math.min(1, share * 7), ease = share * share * (3 - 2 * share), sway = Math.min(1, share * 4);
        out[0] += Math.sin(phase * 1.1 + u * 9) * 16 * sway;
        out[1] += Math.cos(phase * .9 + u * 8) * 14 * sway;
        out[2] += Math.sin(phase * .7 + u * 6) * 46 * sway;
        out[3] = base * (1 - grow) * (1 - L.coil * .5) + grow * (12 + 26 * Math.min(1, ease * 2.4));
        out[4] = Math.max(0, 1 - share * 16) * (L.busy > .5 ? 0 : 1);
      } else {
        let r = base * (1 - L.coil * .55), tone = 1;
        if (L.coil > .002) {
          const angle = f * turns * 6.2832 + spin, reach = 17 * L.coil * Math.min(1, f * 26, (1 - f) * 26);
          out[1] += Math.sin(angle) * reach;
          out[2] += Math.cos(angle) * reach;
        }
        if (L.split > .01 && segments.length) {
          while (index < segments.length - 1 && f > covered + segments[index].f) covered += segments[index++].f;
          const part = segments[index];
          const gap = tight ? 0 : Math.min(7, part.f * w * .3);
          const edge = tight ? 99 : Math.min((f - covered) * w, (covered + part.f - f) * w) - gap / 2;
          r = r * (1 - L.split) + L.split * cap(edge, r * (.2 + .8 * part.on) + part.up * 7, 0);
          out[1] -= part.up * 8 * L.split;
          out[2] += part.up * 30;
          tone = part.on < .5 ? 2 - part.on : 1 + (1 - part.on);
          if (L.busy > .01) tone = part.goalOn && f - covered <= part.f * part.p ? 1 : 1 + L.busy;
        } else {
          const inside = Math.min((f - L.a) * w, (L.b - f) * w);
          const whole = L.a < .001 && L.b > .999;
          const untouched = (L.a < .001 && f < .5) || (L.b > .999 && f > .5);
          if (!whole) {
            r = inside > 0 ? cap(untouched ? 99 : inside, r, 2.6) : 2.6;
            tone = inside > 0 ? 1 : 2;
          }
          if (L.busy > .01 && inside >= 0) tone = f <= L.a + (L.b - L.a) * L.p ? 1 : 1 + L.busy;
        }
        if (pluckState.value) {
          const bend = pluckState.value * Math.exp(-(((x + f * w - pluckState.x) / 150) ** 2));
          out[1] += bend;
          out[2] += bend * 1.5;
        }
        out[3] = r;
        out[4] = tone;
      }
      for (const pulse of pulses) {
        const near = Math.exp(-(((u - pulse.u) / .011) ** 2));
        if (near <= .01) continue;
        out[3] += near * (f == null ? 13 : pulse.big ? 11 : 4 + base * .25);
        if (pulse.big && f != null) out[4] = 1;
      }
    });
    const density = Math.min(devicePixelRatio, 1.5) * size.scale;
    const camera = [pointer.cx * .11, pointer.cy * .07];
    try {
      const isDone = back.paint(size.width, size.height, density, colours, camera) & front.paint(size.width, size.height, density, colours, camera);
      if (isDone && !isShown) { isShown = true; canvases.forEach(canvas => canvas.classList.add('is-on')); }
      return !!isDone;
    } catch (error) { giveUp(error); return true; }
  }

  /** Las vueltas que da por detrás en cada pantalla. En el inicio dibuja un triángulo de play. */
  function tails(view) {
    const { y } = rail, W = size.width, H = size.height;
    const play = (a, b, s, z) => [[-.5, .3], [-.52, -.44], [-.36, -.56], [.46, -.1], [.54, 0], [.46, .1], [-.36, .56], [-.52, .44], [-.5, -.2]].map(([i, j]) => [a + i * s, b + j * s, z]);
    if (view === 'home') return [
      [[-70, y + 40, -60], [-60, y + 260, -240], [W * .24, H * .93, -330], [W * .5, H * .72, -420], [W * .78, H * 1.02, -330], [W * 1.25, H * .8, -400]],
      [[W + 60, y - 50, -80], [W + 30, y - 250, -230], [W * .92, H * .06, -330], ...play(W * .77, H * .31, Math.min(W * .42, H * .6), -260), [W * .5, H * -.1, -430], [W * .1, H * .1, -470], [-W * .3, H * .3, -500]]
    ];
    if (view === 'video') return [
      [[-60, y - 50, -70], [-50, H * .4, -230], [W * .08, H * .1, -300], [W * .34, H * .03, -330], [W * .62, H * .12, -400], [W * .7, H * .42, -470], [W * .5, H * .62, -430], [W * .44, H * .3, -500], [W * .8, H * -.2, -500]],
      [[W + 60, y - 60, -70], [W + 40, H * .4, -230], [W * .9, H * .12, -300], [W * .66, H * .08, -360], [W * .6, H * .5, -420], [W * .86, H * .7, -360], [W * 1.3, H * .5, -420]]
    ];
    if (view === 'list') return [
      [[-70, y + 40, -80], [-40, H * .7, -250], [W * .3, H * .95, -330], [W * .6, H * .6, -430], [W * .4, H * .4, -470], [W * .1, H * .7, -430], [W * .3, H * 1.3, -400]],
      [[W + 60, y - 50, -80], [W * .98, H * .12, -240], [W * .78, H * .05, -300], [W * .6, H * .22, -360], [W * .74, H * .4, -400], [W * 1.02, H * .32, -380], [W * 1.3, H * .9, -400]]
    ];
    if (view === 'channel') return [
      [[-60, y - 40, -70], [-30, H * .2, -170], [130, H * .1, -190], [280, H * .2, -150], [250, H * .37, -170], [110, H * .38, -230], [30, H * .24, -280], [W * .3, H * .04, -330], [W * .7, H * .2, -380], [W * 1.3, H * .1, -420]],
      [[W + 60, y + 60, -80], [W * .95, H * .6, -240], [W * .5, H * .66, -340], [W * .1, H * .86, -380], [W * .6, H * 1.3, -400]]
    ];
    return [
      [[-60, y - 30, -80], [-20, H * .03, -220], [W * .3, H * .02, -330], [W * .52, H * .3, -420], [W * .2, H * .5, -470], [-W * .3, H * .4, -480]],
      [[W + 60, y + 60, -80], [W * .97, H * .42, -240], [W * .62, H * .52, -330], [W * .2, H * .64, -380], [W * .06, H * .88, -380], [W * .5, H * .96, -340], [W * 1.2, H * .8, -380]]
    ];
  }

  /** Lleva la línea a su sitio en una pantalla. */
  function aim(view, nextRail, target, snap) {
    rail = nextRail;
    Object.assign(goal, { a: 0, b: 1, p: 0, coil: 0, split: 0, busy: 0 }, target);
    if (snap) { Object.assign(now_, goal); for (const key in speed) speed[key] = 0; }
    Tube.aim(rail.x, rail.w, rail.y, ...tails(view), snap);
    kick();
  }

  return {
    init,
    aim,
    kick,
    get rail() { return rail; },
    set(target) { Object.assign(goal, target); kick(); },
    resize(width, height, scale) { size = { width, height, scale }; },
    colour(next) { colours = next; kick(); },
    /** [{ f: parte del total, on: elegido }] */
    split(parts) {
      segments = parts.map(part => ({ f: part.f, on: +part.on, goalOn: +part.on, up: 0, goalUp: 0, p: 0, goalP: 0 }));
      kick();
    },
    part(index, change) {
      const target = segments[index];
      if (!target) return;
      if ('on' in change) target.goalOn = +change.on;
      if ('up' in change) target.goalUp = +change.up;
      if ('p' in change) target.goalP = change.p;
      kick();
    },
    partAt(f) {
      for (let i = 0; i < segments.length; i++) if ((f -= segments[i].f) < 0) return i;
      return -1;
    },
    pluck(x, force) { pluckState.x = x; pluckState.speed = Math.max(-900, Math.min(1400, pluckState.speed + force)); kick(); },
    swell(force) { speed.h = force; kick(); },
    pulse(options) { if (!calmQuery.matches) pulses.push(options); kick(); },
    search(on) { searching = on; nextPulse = 0; kick(); },
    point(x, y) { pointer.x = x; pointer.y = y; },
    wake() { awake = true; kick(); },
    sleep() {
      awake = false;
      cancelAnimationFrame(frame);
      frame = 0;
      back?.shrink();
      front?.shrink();
    }
  };
})();
