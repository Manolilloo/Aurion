const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/extension_bridge.js"), "utf8");
const KOORI = { title: "Koori no Jouheki", alt_title: "The Ramparts of Ice" };
const KOORI_2 = { title: "Koori no Jouheki 2nd Season", alt_title: "The Ramparts of Ice Season 2" };
const ENTERTAINMENT = { title: "Kimetsu no Yaiba: Yuukaku-hen", alt_title: "Demon Slayer: Entertainment District Arc" };

function createApp(title = "Esperando consulta...", episodes = [], mode = "anime") {
  const elements = {};
  const getElementById = (id) => (elements[id] ??= {
    classes: new Set(),
    handlers: {},
    style: {},
    classList: {
      add: (name) => elements[id].classes.add(name),
      remove: (name) => elements[id].classes.delete(name)
    },
    addEventListener: (type, handler) => { elements[id].handlers[type] = handler; }
  });
  const state = {
    title,
    startEp: 1,
    queue: episodes.map((number) => ({
      id: `q${number}`, status: "En cola", title: `${title} - Ep ${number}`, url: `https://old.example/${number}`
    }))
  };
  const app = { state, cancelled: [], season: 1, results: [], sent: 0 };
  const window = {
    modeStates: { [mode]: state },
    currentMode: mode,
    updatePoster: (_image, newTitle) => { state.title = newTitle; },
    setStepperValue: (id, value) => { if (id === "cfg-season") app.season = value; },
    pyCall: async (name, ...values) => {
      if (name === "cancel_download_task") app.cancelled.push(values[0]);
      return name === "search_media" ? app.results : null;
    }
  };
  vm.runInNewContext(SOURCE, {
    window, URL, setTimeout, clearTimeout, document: { getElementById }, console: { log() {}, error: assert.ifError }
  });
  window.ExtensionBridgeModule.init();

  // Devuelve si ha preguntado; `choice` es la respuesta a la pregunta.
  app.receive = async (pageTitle, choice) => {
    app.sent += 1;
    await window.ExtensionBridgeModule.handleLinkReceived({
      page_title: pageTitle, stream_url: `https://cdn.example/${app.sent}.mp4`, page_url: "https://s2.player.example/"
    });
    const asked = getElementById("match-modal-backdrop").classes.has("active");
    if (asked) getElementById(choice === "no" ? "modal-btn-dismiss" : "modal-btn-confirm").handlers.click();
    return asked;
  };
  app.titles = () => Array.from(state.queue, (task) => task.title);
  app.warning = () => getElementById("modal-prop-warning");
  return app;
}

test("another season starts its own series, with its own folder and episode numbers", async () => {
  const app = createApp("Koori no Jouheki", [1, 2, 3]);
  app.state.queue[0].status = "Completado";
  app.results = [KOORI_2];
  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 1"), true);
  assert.match(app.warning().textContent, /2 episodios sin terminar de Koori no Jouheki\./);
  assert.deepEqual(app.titles(), ["Koori no Jouheki 2nd Season - Ep 1"]);
  assert.deepEqual(app.cancelled, ["q2", "q3"]);
  assert.equal(app.season, 2);

  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 2"), false);
  assert.equal(app.titles().at(-1), "Koori no Jouheki 2nd Season - Ep 2");

  app.results = [KOORI, KOORI_2];
  assert.equal(await app.receive("Koori no Jouheki - Ep 4"), true);
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 4"]);
  assert.equal(app.season, 1);
});

test("saying no leaves the queue and the season as they were", async () => {
  const app = createApp("Koori no Jouheki", [1, 2]);
  app.results = [KOORI_2];
  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 1", "no"), true);
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 1", "Koori no Jouheki - Ep 2"]);
  assert.deepEqual(app.cancelled, []);
  assert.equal(app.season, 1);
});

test("the same season is recognised however each site writes it", async () => {
  for (const [active, incoming] of [
    ["Koori no Jouheki 2nd Season", "Koori no Jouheki Temporada 2"],
    ["Overlord II", "Overlord Season 2"],
    ["Jian Wangchao 2", "Jian Wangchao 2"],
    ["Tantei wa Mou, Shindeiru. Season 2", "Tantei wa Mō, Shindeiru. Temporada 2"],
    ["Chitose-kun wa Ramune Bin no Naka Part 2", "Chitose-kun wa Ramune Bin no Naka Part 2"],
    ["86 2nd Season", "86 Season 2"],
    ["Mob Psycho 100", "Mob Psycho 100"]
  ]) {
    const app = createApp(active, [1]);
    assert.equal(await app.receive(`${incoming} - Ep 2`), false, incoming);
    assert.equal(app.titles().at(-1), `${active} - Ep 2`);
  }
});

test("a confirmed series is not asked again even if AniList names it differently", async () => {
  const app = createApp();
  app.results = [ENTERTAINMENT];
  assert.equal(await app.receive("Kimetsu no Yaiba Season 2 - Ep 1"), true);
  assert.equal(await app.receive("Kimetsu no Yaiba Season 2 - Ep 2"), false);
  assert.deepEqual(app.titles(), [`${ENTERTAINMENT.title} - Ep 1`, `${ENTERTAINMENT.title} - Ep 2`]);
  assert.equal(app.season, 2);
  assert.equal(await app.receive("Kimetsu no Yaiba Season 3 - Ep 1", "no"), true);
});

test("the right season is proposed when AniList names it by its arc", async () => {
  // Respuestas reales de AniList
  const cases = [
    ["Tougen Anki Season 2", "Tougen Anki: Nikko・Kegon no Taki-hen", [
      { title: "Tougen Anki: Nikko・Kegon no Taki-hen", synonyms: ["Tougen Anki Season 2"] },
      { title: "Tougen Anki: Nikko・Kegon no Taki-hen Part 2", synonyms: ["Tougen Anki Season 2 Part 2"] }
    ]],
    ["Kimetsu no Yaiba Season 2", "Kimetsu no Yaiba: Mugen Ressha-hen (TV)", [
      { title: "Kimetsu no Yaiba: Mugen Ressha-hen (TV)", synonyms: ["Demon Slayer: Kimetsu no Yaiba season 2"] },
      { title: "Kimetsu no Yaiba: Mugenjou-hen Movie 2", alt_title: "Demon Slayer: Kimetsu no Yaiba Infinity Castle Part 2" }
    ]]
  ];
  for (const [incoming, expected, results] of cases) {
    const app = createApp();
    app.results = results;
    assert.equal(await app.receive(`${incoming} - Ep 1`), true);
    assert.deepEqual(app.titles(), [`${expected} - Ep 1`]);
    assert.equal(app.season, 2);
  }
});

test("a second part keeps the folder of its season", async () => {
  const app = createApp();
  app.results = [{ title: "Tougen Anki: Nikko・Kegon no Taki-hen Part 2", synonyms: ["Tougen Anki Season 2 Part 2"] }];
  await app.receive("Tougen Anki Season 2 Part 2 - Ep 1");
  assert.equal(app.season, 2);
  assert.equal(await app.receive("Tougen Anki Season 2 Part 2 - Ep 2"), false);
  assert.equal(app.season, 2);
});

test("a season that AniList does not list apart still gets its own folder", async () => {
  const app = createApp("Aoashi", [1, 2]);
  app.results = [{ title: "Aoashi" }];
  assert.equal(await app.receive("Ao Ashi Season 2 - Ep 9"), true);
  assert.deepEqual(app.titles(), ["Aoashi - Ep 9"]);
  assert.equal(app.season, 2);
  assert.equal(await app.receive("Ao Ashi Season 2 - Ep 10"), false);
  assert.equal(app.season, 2);
});

test("a different series does not join the previous queue", async () => {
  const app = createApp("Koori no Jouheki", [1, 2]);
  app.results = [{ title: "Vinland Saga" }];
  assert.equal(await app.receive("Vinland Saga - Ep 1"), true);
  assert.deepEqual(app.titles(), ["Vinland Saga - Ep 1"]);
});

test("one-word series are real names, not codes from the site", async () => {
  for (const app of [createApp(), createApp("Koori no Jouheki", [1])]) {
    app.results = [{ title: "Naruto" }];
    assert.equal(await app.receive("Naruto - Ep 1"), true);
    assert.deepEqual(app.titles(), ["Naruto - Ep 1"]);
  }
  const app = createApp("Koori no Jouheki", [1]);
  assert.equal(await app.receive("xK92hsQ_1"), false);
  assert.match(app.titles().at(-1), /^Koori no Jouheki - Ep/);
});

test("films keep their queue", async () => {
  const app = createApp("Dune", [], "movie");
  app.state.queue.push({ id: "m1", status: "En cola", title: "Dune", url: "https://old.example/dune" });
  app.results = [{ title: "Arrival" }];
  assert.equal(await app.receive("Arrival of the ship"), true);
  assert.deepEqual(app.cancelled, []);
});
