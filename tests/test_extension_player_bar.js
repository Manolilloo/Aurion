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
  const files = manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])]);
  const bar = fs.readFileSync(path.join(EXTENSION_DIR, "player_bar.js"), "utf8");
  const fonts = [...bar.matchAll(/'([a-z0-9-]+-normal)'/g)].map((match) => `fonts/${match[1]}.woff2`);
  assert.equal(fonts.length, 3);
  for (const file of [...files, ...fonts, manifest.background.service_worker]) {
    assert.ok(fs.existsSync(path.join(EXTENSION_DIR, file)), file);
  }
});
