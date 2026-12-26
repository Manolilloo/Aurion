const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CODE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/tome_scenes.js"), "utf8");

function load({ widths = {}, broken = [], reply } = {}) {
  const asked = [];
  class Image {
    set src(url) { this.url = url; this.naturalWidth = widths[url] ?? 1280; }
    async decode() { if (broken.includes(this.url)) throw new Error("rota"); }
    remove() { this.parent.children = this.parent.children.filter((image) => image !== this); }
  }
  const shot = () => {
    const classes = new Set();
    const scene = { children: [], append(image) { image.parent = scene; scene.children.push(image); }, replaceChildren() { scene.children = []; }, removeAttribute() {}, get lastElementChild() { return scene.children.at(-1); } };
    return { firstElementChild: scene, classes, classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), toggle: (name, isOn) => (isOn ? classes.add(name) : classes.delete(name)) } };
  };
  const window = { pyCall: async (...call) => { asked.push(call.slice(1)); return reply(); } };
  vm.runInNewContext(CODE, { window, Image, setTimeout: (done) => setTimeout(done, 1), console });
  const shots = [shot(), shot(), shot(), shot()];
  return { scenes: window.TomeScenes, shots, asked, seen: () => shots.map((each) => each.firstElementChild.lastElementChild?.url) };
}
const rest = () => new Promise((done) => setTimeout(done, 25));

test("el tomo empieza con la ilustración y pasa a las escenas; la grande cambia con cada sitio", async () => {
  const app = load({ widths: { s4: 400 } });
  await app.scenes.open(app.shots, "arte", Promise.resolve({ art: "grande", shots: ["s1", "s2", "s3", "s4", "s5"] }));
  await rest();
  assert.deepEqual(app.seen(), ["s1", "s2", "s3", "grande"]);
  app.scenes.turn(1);
  assert.equal(app.seen()[3], "s4");
  assert.ok(app.shots[3].classes.has("is-soft"), "un fotograma pequeño lleva más trama");
  app.scenes.turn(2);
  assert.equal(app.seen()[3], "s5");
  assert.ok(!app.shots[3].classes.has("is-soft"));
  app.scenes.turn(3);
  assert.equal(app.seen()[3], "grande");
  app.scenes.close();
  assert.deepEqual(app.seen(), [undefined, undefined, undefined, undefined]);
});

test("sin escenas, o si una no carga, se queda la ilustración", async () => {
  const none = load();
  await none.scenes.open(none.shots, "arte", Promise.resolve(null));
  none.scenes.turn(4);
  assert.deepEqual(none.seen(), ["arte", "arte", "arte", "arte"]);
  const some = load({ broken: ["s2", "grande"] });
  await some.scenes.open(some.shots, "arte", Promise.resolve({ art: "grande", shots: ["s1", "s2"] }));
  await rest();
  assert.deepEqual(some.seen(), ["s1", "arte", "arte", "arte"]);
});

test("lo que llega tarde, con el tomo ya cerrado o en otra serie, no se pinta", async () => {
  const app = load();
  let answer;
  const late = app.scenes.open(app.shots, "vieja", new Promise((done) => { answer = done; }));
  await app.scenes.open(app.shots, "nueva", Promise.resolve(null));
  answer({ art: "a", shots: ["b"] });
  await late;
  assert.deepEqual(app.seen(), ["nueva", "nueva", "nueva", "nueva"]);
});

test("las escenas de una serie se piden una vez, y otra si no hubo respuesta", async () => {
  let isOnline = false;
  const app = load({ reply: () => (isOnline ? { art: "", shots: ["s1"] } : null) });
  assert.equal(await app.scenes.ask(undefined, 1), null);
  await app.scenes.ask(5, 1);
  isOnline = true;
  await Promise.all([app.scenes.ask(5, 1), app.scenes.ask(5, 1)]);
  await app.scenes.ask(5, 1);
  await app.scenes.ask(5, 2);
  assert.deepEqual(app.asked, [[5, 1], [5, 1], [5, 2]]);
});
