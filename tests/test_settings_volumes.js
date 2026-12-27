const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/settings.js"), "utf8");

function load(saved) {
  const store = {}, sent = [], heard = [];
  const window = { pyCall: (name, data) => sent.push([name, data]), AurionSounds: { setVolumes: (volumes) => heard.push(volumes) } };
  const document = { body: { classList: { toggle() {}, contains: () => false } }, documentElement: { style: { setProperty() {} } } };
  const localStorage = { getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = value; } };
  vm.runInContext(SOURCE, vm.createContext({ window, document, localStorage, structuredClone }));
  window.SettingsModule.loadSettings(saved);
  return { Settings: window.SettingsModule, sent, heard, now: () => JSON.parse(JSON.stringify(window.SettingsModule.getSettings())) };
}

test("whoever had a switch off starts with those sounds at zero", () => {
  assert.deepEqual(load({}).now().soundVolumes, { all: 80, touch: 100, move: 60, type: 60, notice: 100 });
  assert.deepEqual(load({ sound_effects: false }).now().soundVolumes, { all: 80, touch: 0, move: 0, type: 0, notice: 100 });
  assert.deepEqual(load({ notify_sound: false }).now().soundVolumes, { all: 80, touch: 100, move: 60, type: 60, notice: 0 });
});

test("volumes are kept, broken ones go back to normal and the old switches follow them", () => {
  const { Settings, sent, heard, now } = load({ sound_effects: false, sound_volumes: { all: 50, touch: 30, move: 900, type: "x" } });
  assert.deepEqual(now().soundVolumes, { all: 50, touch: 30, move: 60, type: 60, notice: 100 });
  assert.equal(now().soundEffects, true);
  Settings.saveSettings({ soundVolumes: { ...now().soundVolumes, all: 0 } });
  const { settings } = sent.at(-1)[1];
  assert.deepEqual([settings.sound_effects, settings.notify_sound, settings.sound_volumes.all, heard.at(-1).all], [false, false, 0, 0]);
});
