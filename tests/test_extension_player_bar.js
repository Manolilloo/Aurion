const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION_DIR = path.join(__dirname, "../extension");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIR, "player_bar.js"), "utf8"), context);
const describe = (media) => [...context.AurionPlayerBar.describeMedia(media)];

test("the bar shows only what is really known about the video", () => {
  const mb = 1048576;
  assert.deepEqual(describe({ source: "MP4UPLOAD", protocol: "http", resolution: "1080p", bytes: 220 * mb }), ["Mp4upload", "1080p", "220 MB"]);
  assert.deepEqual(describe({ source: "HLS STREAM", protocol: "hls", resolution: "720p", bytes: 1536 * mb }), ["720p", "unos 1,5 GB"]);
  assert.deepEqual(describe({ source: "DIRECT MP4", protocol: "http", resolution: "Auto", bytes: 0 }), []);
  assert.deepEqual(describe({ source: "MEGA", protocol: "http", resolution: "Auto", bytes: 0 }), ["MEGA"]);
});

test("every file the extension declares or loads exists", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));
  // Lo único que se carga solo es el guardián de los clics, en las webs de anime, y el botón de YouTube
  const sites = vm.createContext({ URL });
  vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIR, "sites.js"), "utf8"), sites);
  assert.deepEqual(manifest.content_scripts[0], {
    matches: ["https://*/*"], include_globs: [...sites.AurionSites.ANIME_SITES].map((name) => `https://*${name}*`), js: ["guard.js"], run_at: "document_start"
  });
  assert.deepEqual(manifest.content_scripts.slice(1), [{ matches: ["https://www.youtube.com/*"], js: ["sites.js", "youtube.js"] }]);
  const background = fs.readFileSync(path.join(EXTENSION_DIR, "worker.js"), "utf8");
  const popup = fs.readFileSync(path.join(EXTENSION_DIR, "popup.html"), "utf8");
  const files = [...background.matchAll(/["']([\w-]+\.js)["']/g), ...popup.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(files.length >= 10);
  const bar = fs.readFileSync(path.join(EXTENSION_DIR, "player_bar.js"), "utf8");
  const fonts = [...bar.matchAll(/'([a-z0-9-]+-normal)'/g)].map((match) => `fonts/${match[1]}.woff2`);
  assert.equal(fonts.length, 3);
  for (const file of [...files, ...fonts, manifest.background.service_worker]) {
    assert.ok(fs.existsSync(path.join(EXTENSION_DIR, file)), file);
  }
});

test("an invisible ad over the whole window is never taken for the player", () => {
  const node = (width, height, position = "static", parentElement = null) => ({ position, parentElement, getBoundingClientRect: () => ({ width, height }) });
  const player = node(810, 457);
  const adInPage = node(1284, 755, "static", node(1284, 755, "fixed"));
  const adOutside = node(1284, 755);
  const wide = node(1284, 755);
  const page = { frames: [], inside: [] };
  const dom = vm.createContext({
    innerWidth: 1284, innerHeight: 755, getComputedStyle: ({ position }) => ({ position, visibility: "visible" }),
    document: { querySelectorAll: () => page.frames, body: { contains: (frame) => page.inside.includes(frame) } }
  });
  vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIR, "player_bar.js"), "utf8"), dom);
  const find = (frames, inside) => { Object.assign(page, { frames, inside }); return dom.AurionPlayerBar.findPlayer({ contains: () => false }); };
  assert.equal(find([player, adInPage, adOutside], [player, adInPage]), player);
  assert.equal(find([adInPage], [adInPage]), null);
  assert.equal(find([player, wide], [player, wide]), wide, "a big player that is part of the page still counts");
});

test("a click on the bar never reaches the page, and is repeated inside the bar", async () => {
  const listeners = [];
  const got = [];
  class MouseEvent { constructor(type, init) { Object.assign(this, { type, isTrusted: false }, init); } }
  const context = vm.createContext({ MouseEvent, setTimeout, window: { addEventListener: (type, run, options) => { assert.ok(options.capture); listeners.push([type, run]); } } });
  const guard = () => vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIR, "guard.js"), "utf8"), context);
  guard();
  const size = listeners.length;
  guard();
  assert.equal(listeners.length, size, "it only signs up once");
  const host = {};
  const button = { dispatchEvent: (event) => got.push(context.AurionGuard.isReal(event)) };
  context.AurionGuard.bars.set(host, { elementFromPoint: () => button, activeElement: button });
  const send = (type, target, isTrusted = true) => {
    const event = { type, target, isTrusted, detail: 1, clientX: 5, clientY: 5, isStopped: false, stopImmediatePropagation() { this.isStopped = true; }, preventDefault() {} };
    listeners.filter(([name]) => name === type).forEach(([, run]) => run(event));
    return event.isStopped;
  };
  assert.deepEqual(["pointerdown", "mousedown", "click"].map((type) => send(type, host)), [true, true, true]);
  assert.equal(send("click", {}), false, "the rest of the page is left alone");
  assert.equal(send("click", host, false), false, "a click faked by the page is not repeated");
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(got, [true]);
  assert.equal(context.AurionGuard.isReal({ isTrusted: false }), false);
});
