const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/sounds.js"), "utf8");
const LIGHT = ["tick", "key", "leaf", "sweep"]; // acompañan un gesto: van por debajo de los demás
const TYPES = ["click", "origami", "chord", "finish", "on", "off", "drop", "pop", "fail", ...LIGHT];

function load(volumes = {}) {
  const played = [];
  const clock = { now: 1000 };
  class AudioContext {
    constructor() { this.sampleRate = 8000; this.state = "running"; }
    createBuffer(_channels, length, rate) { return { length, rate, copyToChannel() {} }; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBufferSource() {
      return {
        playbackRate: { value: 1 }, connect(level) { this.level = level; },
        start() { played.push({ seconds: this.buffer.length / this.buffer.rate, speed: this.playbackRate.value, gain: this.level.gain.value }); }
      };
    }
  }
  const window = {};
  vm.runInContext(SOURCE, vm.createContext({ window, AudioContext, performance: { now: () => clock.now } }));
  window.AurionSounds.setVolumes(volumes);
  return { window, played, clock, sounds: window.AurionSounds };
}

const peakOf = (samples) => samples.reduce((top, value) => Math.max(top, Math.abs(value)), 0);

/** Fuerza de una frecuencia en un trozo del sonido. */
function level(samples, rate, freq, from, to) {
  let re = 0, im = 0;
  for (let i = Math.round(from * rate); i < to * rate; i++) {
    re += samples[i] * Math.cos(2 * Math.PI * freq * i / rate);
    im += samples[i] * Math.sin(2 * Math.PI * freq * i / rate);
  }
  return Math.hypot(re, im);
}

test("every sound asked for in the app exists", () => {
  const { sounds } = load();
  const root = path.join(__dirname, "../frontend/js");
  const files = fs.readdirSync(root, { recursive: true }).filter((name) => name.endsWith(".js") && !name.includes("vendor"));
  const asked = new Set(files.flatMap((name) => [...fs.readFileSync(path.join(root, name), "utf8").matchAll(/playSynth(?:\?\.)?\(([^;]*?)\);/g)].flatMap((found) => [...found[1].matchAll(/'(\w+)'/g)].map((name) => name[1]))));
  assert.deepEqual([...sounds.types].sort(), [...TYPES].sort());
  asked.forEach((type) => assert.ok(TYPES.includes(type), type));
});

test("the sounds can be heard over music, with no clipping and no snaps at the start or the end", () => {
  const { sounds } = load();
  for (const rate of [44100, 48000]) {
    for (const type of TYPES) {
      const samples = sounds.render(type, rate);
      const peak = peakOf(samples);
      const [low, high] = LIGHT.includes(type) ? [.05, .19] : [.18, .4];
      assert.ok(peak > low && peak < high, `${type}: ${peak}`);
      assert.ok(samples.at(-1) === 0, type);
      assert.ok(Math.abs(samples[0]) < 1e-4 && samples.every(Number.isFinite), type);
      const jump = samples.reduce((top, value, i) => (i ? Math.max(top, Math.abs(value - samples[i - 1])) : 0), 0);
      assert.ok(jump < peak * (LIGHT.includes(type) ? .5 : .3), `${type} salta ${jump}`);
    }
  }
});

test("the end of a download is four rising notes in tune", () => {
  const { sounds } = load();
  const rate = 48000, samples = sounds.render("finish", rate);
  const notes = [440, 587.33, 739.99, 880];
  notes.forEach((freq, i) => {
    const from = i * .12 + .01, here = notes.map((other) => level(samples, rate, other, from, from + .1));
    assert.ok(here[i] > .4 * Math.max(...here), `nota ${i + 1}`);
    if (i < 3) assert.ok(level(samples, rate, notes[i + 1], from, from + .1) < here[i], `la ${i + 2} aún no suena`);
  });
});

test("each volume rules its own sounds, and the general one rules them all", () => {
  const only = load({ touch: 0, move: 0, type: 0 });
  TYPES.forEach((type) => only.window.playSynth(type));
  assert.equal(only.played.length, 2); // solo los avisos de descarga: terminada y fallida

  const noNotice = load({ notice: 0 });
  noNotice.window.onBatchFinished();
  noNotice.window.playSynth("fail");
  noNotice.window.playSynth("click");
  assert.equal(noNotice.played.length, 1);

  const silent = load({ all: 0 });
  TYPES.forEach((type) => assert.equal(silent.window.playSynth(type), false));

  const { window, played, sounds } = load({ all: 80, move: 60 });
  TYPES.forEach((type) => { assert.ok(sounds.channelOf[type], type); window.playSynth(type); });
  const gainOf = (type) => played[TYPES.indexOf(type)].gain;
  assert.ok(gainOf("tick") < gainOf("click") / 2 && gainOf("tick") > 0);
  assert.ok(played.every(({ gain }) => gain > 0 && gain <= 1));
});

test("one press never sounds twice, and repeated clicks vary a little", () => {
  const { window, played, clock } = load();
  window.playSynth("click");
  window.playSynth("click");
  assert.equal(played.length, 1);
  for (let i = 0; i < 3; i++) { clock.now += 100; window.playSynth("click"); }
  assert.equal(new Set(played.map((sound) => sound.speed)).size, 4);
  window.playSynth("no-existe");
  assert.equal(played.length, 4);
});

test("going along a row climbs the scale and comes back down without a jump", () => {
  const { window, played, clock } = load();
  for (let step = -20; step <= 20; step++) { clock.now += 100; window.playTick(step); }
  const speeds = played.map((sound) => sound.speed);
  assert.equal(speeds.length, 41);
  assert.equal(speeds[20], 1);
  speeds.forEach((speed, i) => assert.ok(!i || (speed !== speeds[i - 1] && Math.max(speed / speeds[i - 1], speeds[i - 1] / speed) < 1.21), `paso ${i}`));
});

/** Una ventana mínima que reparte los gestos como el navegador: primero la red general, luego el control. */
function room() {
  const heard = [], hooks = {}, waiting = [], clock = { now: 1000 };
  class AudioContext {
    constructor() { this.sampleRate = 8000; this.state = "running"; }
    createBuffer(_channels, length) { return { length, copyToChannel(samples) { this.samples = samples; } }; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBufferSource() { return { playbackRate: { value: 1 }, connect() {}, start() { heard.push(nameOf(this.buffer.samples)); } }; }
  }
  const document = { activeElement: null };
  const window = { addEventListener: (type, act) => { hooks[type] = act; } };
  vm.runInContext(SOURCE, vm.createContext({
    window, document, AudioContext, performance: { now: () => clock.now }, WeakMap,
    setTimeout: (act) => waiting.push(act), getComputedStyle: (node) => ({ cursor: node.cursor || "auto" })
  }));
  const printOf = (samples) => `${samples.length} ${samples[300]}`;
  const names = Object.fromEntries(TYPES.map((type) => [printOf(window.AurionSounds.render(type, 8000)), type]));
  const nameOf = (samples) => names[printOf(samples)];
  return {
    window, document,
    fire(type, event, own) {
      clock.now += 100;
      heard.length = 0;
      hooks[type]({ isTrusted: true, ...event });
      own?.();
      waiting.splice(0).forEach((act) => act());
      return [...heard];
    }
  };
}

/** Un control de mentira: `is` son los selectores que cumple. */
const control = (is, more = {}) => ({
  matches: (selector) => is.some((one) => selector.split(", ").includes(one)), closest: (selector) => is.some((one) => selector.split(", ").includes(one)) || null, ...more
});

test("a control nobody gave a sound to still sounds, and one with its own sounds once", () => {
  const { window, fire } = room();
  const button = control(["button"]);
  assert.deepEqual(fire("click", { target: button }), ["click"]);
  assert.deepEqual(fire("click", { target: button }, () => window.playSynth("chord")), ["chord"]);
  assert.deepEqual(fire("click", { target: control([], { cursor: "pointer" }) }), ["click"]);
  assert.deepEqual(fire("click", { target: control([]) }), []);
  assert.deepEqual(fire("click", { target: button, isTrusted: false }), []);
});

test("switches, bars, writing and moving with the keyboard sound too", () => {
  const { document, fire } = room();
  const box = control(["input"], { type: "checkbox", checked: true });
  assert.deepEqual(fire("click", { target: box }), []);
  assert.deepEqual(fire("change", { target: box }), ["on"]);
  assert.deepEqual(fire("change", { target: { ...box, checked: false } }), ["off"]);
  const bar = control(["input"], { type: "range", min: "0", max: "100", value: "0" });
  assert.deepEqual(fire("input", { target: bar }), ["tick"]);
  bar.value = "3";
  assert.deepEqual(fire("input", { target: bar }), [], "sin cambiar de nota no repite");
  bar.value = "60";
  assert.deepEqual(fire("input", { target: bar }), ["tick"]);
  assert.deepEqual(fire("input", { target: control(["textarea"], { type: "text" }) }), ["key"]);
  assert.deepEqual(fire("keydown", { key: "ArrowRight" }, () => { document.activeElement = {}; }), ["tick"]);
  assert.deepEqual(fire("keydown", { key: "ArrowRight" }), []);
});
