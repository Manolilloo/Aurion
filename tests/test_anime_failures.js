const test = require("node:test");
const assert = require("node:assert/strict");
const Failures = require("../frontend/js/modules/anime_failures.js");
const Time = require("../frontend/js/modules/anime_time.js");
const Library = require("../frontend/js/modules/anime_library.js");

const failed = (extra) => ({ status: "Error", title: "Alfa - Ep 7", pageUrl: "https://veranime.ninja/ver/x/", ...extra });
const number = (title) => Number(title.match(/\d+$/)[0]);

test("cada motivo trae primero el botón que lo arregla", () => {
  assert.deepEqual(Failures.explain(failed({ reason: "no_space" })).actions, ["folder", "retry"]);
  assert.deepEqual(Failures.explain(failed({ reason: "offline" })).actions, ["retry", "open"]);
  assert.equal(Failures.explain(failed({ reason: "missing" })).actions[0], "open");
  assert.deepEqual(Failures.explain(failed({ reason: "busy" })).actions, ["retry", "open"]);
  assert.equal(Failures.explain(failed({ reason: "algo nuevo" })).text, "No ha bajado");
});

test("si han fallado todos los reproductores los nombra y propone la web", () => {
  const { why, actions } = Failures.explain(failed({ reason: "incomplete", source: "VOE", tried: ["Mega", "VOE", "Mp4upload"] }));
  assert.match(why, /^No va ninguno: Mega, VOE y Mp4upload\./);
  assert.deepEqual(actions, ["open", "retry"]);
});

test("si queda Filemoon explica que hay que abrirlo a mano, salvo que el problema sea otro", () => {
  const { why, actions } = Failures.explain(failed({ reason: "missing", byHand: true, source: "VOE", tried: ["Mega", "VOE"] }));
  assert.match(why, /^No va ninguno: Mega y VOE\. Queda Filemoon/);
  assert.equal(actions[0], "open");
  assert.doesNotMatch(Failures.explain(failed({ reason: "no_space", byHand: true })).why, /Filemoon/);
});

test("sin página que abrir no ofrece abrirla, y la de la web va antes que la del reproductor", () => {
  assert.deepEqual(Failures.explain(failed({ reason: "missing", pageUrl: "" })).actions, ["retry"]);
  assert.equal(Failures.pageOf({ webUrl: "https://web.example/ep-7", pageUrl: "https://player.example/" }), "https://web.example/ep-7");
  assert.equal(Failures.pageOf({ webUrl: "javascript:alert(1)", pageUrl: "file:///c:/x" }), "");
});

test("lo que se vuelve a enviar solo sustituye al mismo episodio de la misma serie, y si falló", () => {
  const a = {}, b = {};
  const queue = [{ ...failed(), series: a }, { status: "Completado", title: "Alfa - Ep 8", series: a }];
  assert.equal(Failures.replaceable(queue, a, 7, number), queue[0]);
  assert.equal(Failures.replaceable(queue, a, 8, number), null);
  assert.equal(Failures.replaceable(queue, b, 7, number), null);
});

test("el tiempo sale de lo que falta y de la velocidad media", () => {
  const clock = Time.createClock(), MB = 1048576;
  const tasks = [{ bytes: 400 * MB, progress: 50 }, { bytes: 0, progress: 0 }];
  assert.equal(clock.left(tasks, 20, 0, 1000), null, "nada más empezar no se sabe");
  let left;
  for (let now = 2000; now <= 30000; now += 1000) left = clock.left(tasks, 20, 0, now);
  assert.ok(Math.abs(left - 30) < 0.5, "200 + 400 MB a 20 MB/s"); // el que no dice su tamaño pesa como los demás
  assert.ok(clock.left(tasks, 0, 0, 31000) < 33, "un instante parado casi no lo cambia");
  clock.reset();
  assert.equal(clock.left(tasks, 20, 0, 32000), null);
});

test("sin velocidad o sin tamaños no se inventa un tiempo", () => {
  const clock = Time.createClock();
  for (let now = 1000; now < 20000; now += 1000) assert.equal(clock.left([{ bytes: 5, progress: 0 }], 0, 0, now), null);
  const other = Time.createClock();
  for (let now = 1000; now < 20000; now += 1000) assert.equal(other.left([{ bytes: 0 }], 9, 0, now), null);
  assert.deepEqual([null, 20, 60, 725, 3600, 4830].map(Time.textOf), ["", "menos de 1 min", "1 min", "unos 12 min", "1 h", "1 h 20 min"]);
});

test("la estantería junta las temporadas de un anime y separa los distintos", () => {
  const names = ["Overlord II", "Overlord", "Shangri-La Frontier 2nd Season", "Shangri-La Frontier", "Kimetsu no Yaiba: Yuukaku-hen", "Re:Zero kara Hajimeru Isekai Seikatsu", "Shingeki no Kyojin: The Final Season Part 2", "86", "Kaiju No. 8", "Mob Psycho 100 III"];
  assert.deepEqual(names.map(Library.familyName), ["Overlord", "Overlord", "Shangri-La Frontier", "Shangri-La Frontier", "Kimetsu no Yaiba", "Re:Zero kara Hajimeru Isekai Seikatsu", "Shingeki no Kyojin", "86", "Kaiju No. 8", "Mob Psycho 100"]);
  const group = (title, season) => ({ title, season, label: title });
  const list = Library.families([group("Overlord II", 2), group("Naruto", 1), group("Overlord", 1)]);
  assert.deepEqual(list.map((family) => [family.title, family.groups.map((each) => each.season)]), [["Overlord", [1, 2]], ["Naruto", [1]]]);
});
