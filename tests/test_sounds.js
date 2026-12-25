const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/sounds.js"), "utf8");
const TYPES = ["click", "origami", "chord", "finish"];

function load({ settings = {}, isMuted = false } = {}) {
  const played = [];
  const clock = { now: 1000 };
  class AudioContext {
    constructor() { this.sampleRate = 8000; this.state = "running"; }
    createBuffer(_channels, length, rate) { return { length, rate, copyToChannel() {} }; }
    createBufferSource() {
      return { playbackRate: { value: 1 }, connect() {}, start() { played.push({ seconds: this.buffer.length / this.buffer.rate, speed: this.playbackRate.value }); } };
    }
  }
  const window = { __aurionMuteAudio: isMuted, SettingsModule: { getSettings: () => settings } };
  vm.runInContext(SOURCE, vm.createContext({ window, AudioContext, performance: { now: () => clock.now } }));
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
  const asked = new Set(files.flatMap((name) => [...fs.readFileSync(path.join(root, name), "utf8").matchAll(/playSynth(?:\?\.)?\('(\w+)'/g)].map((found) => found[1])));
  assert.deepEqual([...sounds.types].sort(), [...TYPES].sort());
  asked.forEach((type) => assert.ok(TYPES.includes(type), type));
});

test("the sounds can be heard over music, with no clipping and no snaps at the start or the end", () => {
  const { sounds } = load();
  for (const rate of [44100, 48000]) {
    for (const type of TYPES) {
      const samples = sounds.render(type, rate);
      const peak = peakOf(samples);
      assert.ok(peak > .18 && peak < .4, `${type}: ${peak}`);
      assert.ok(samples.at(-1) === 0, type);
      assert.ok(Math.abs(samples[0]) < 1e-4 && samples.every(Number.isFinite), type);
      const jump = samples.reduce((top, value, i) => (i ? Math.max(top, Math.abs(value - samples[i - 1])) : 0), 0);
      assert.ok(jump < peak * .3, `${type} salta ${jump}`);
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

test("each switch silences its own sounds and the listen button always plays", () => {
  const quiet = load({ isMuted: true });
  TYPES.forEach((type) => quiet.window.playSynth(type));
  assert.equal(quiet.played.length, 1); // solo el aviso de descarga
  quiet.clock.now += 1000;
  quiet.window.playSynth("chord", true);
  assert.equal(quiet.played.length, 2);

  const noNotice = load({ settings: { notifySound: false } });
  noNotice.window.onBatchFinished();
  noNotice.window.playSynth("click");
  assert.equal(noNotice.played.length, 1);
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
