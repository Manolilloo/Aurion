const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({ Map, URL, AbortSignal });
vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/artwork.js"), "utf8"), context);
const { paletteOf, toneOf } = context.AurionArtwork;
const dots = (...groups) => groups.flatMap(([count, ...rgb]) => Array.from({ length: count }, () => [...rgb, 255]).flat());
const hue = (color) => Number(color.match(/([\d.]+)\)$/)[1]);

test("los dos tonos que más ocupan, el claro y el oscuro", () => {
  const { light, dark } = paletteOf(dots([500, 20, 40, 120], [300, 250, 190, 60], [200, 0, 0, 0]));
  assert.ok(Math.abs(hue(dark) - 266) < 12, dark);
  assert.ok(Math.abs(hue(light) - 85) < 12, light);
});

test("una portada de un solo color o en blanco y negro repite el tono", () => {
  const one = paletteOf(dots([900, 200, 30, 40]));
  assert.equal(one.light, one.dark);
  const gray = paletteOf(dots([500, 0, 0, 0], [500, 255, 255, 255]));
  assert.equal(gray.light, gray.dark);
  assert.equal(paletteOf([]), null);
});

test("solo lee imágenes de https", async () => {
  for (const url of ["http://a.example/x.jpg", "file:///C:/x.jpg", "", null, `https://a.example/${"x".repeat(3000)}`]) assert.equal(await toneOf(url), null);
});
