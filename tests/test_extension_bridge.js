const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/extension_bridge.js"), "utf8");
const QUEUE_SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/anime_queue.js"), "utf8");
const PLAN_SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/series_plan.js"), "utf8");
const FAILURES_SOURCE = fs.readFileSync(path.join(__dirname, "../frontend/js/modules/anime_failures.js"), "utf8");
const KOORI = { title: "Koori no Jouheki", alt_title: "The Ramparts of Ice" };
const KOORI_2 = { title: "Koori no Jouheki 2nd Season", alt_title: "The Ramparts of Ice Season 2" };
const ENTERTAINMENT = { title: "Kimetsu no Yaiba: Yuukaku-hen", alt_title: "Demon Slayer: Entertainment District Arc" };

function createApp(title = "Esperando consulta...", episodes = [], stored = {}) {
  const state = { title, startEp: 1, season: 1, bg: "", queue: [] };
  const app = { state, stored, window: null, calls: [], results: [], sent: 0, shown: null, isBusy: false };
  const window = {
    modeStates: { anime: state },
    currentMode: "anime",
    updatePoster: (_image, newTitle) => { state.title = newTitle; },
    setStepperValue: (id, value) => { if (id === "cfg-season") state.season = value; },
    localStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } },
    pyCall: async (name, ...values) => {
      app.calls.push([name, ...values]);
      if (name === "get_volumes") return app.volumes?.[values[0]] ?? null;
      if (name === "plan_episodes") return app.plan?.(...values) ?? null;
      if (name !== "search_media") return null;
      return typeof app.results === "function" ? app.results(values[1]) : app.results;
    },
    // La ventana real solo pinta y pregunta (arrival_view.js)
    ArrivalView: {
      connect: (hooks) => { app.hooks = hooks; },
      show: (group) => { app.shown = group; },
      refresh: () => {},
      isOpen: () => Boolean(app.shown),
      isBusy: () => app.isBusy
    }
  };
  const context = vm.createContext({ window, URL, console: { log() {}, error: (_text, error) => assert.ifError(error) } });
  vm.runInContext(QUEUE_SOURCE, context);
  vm.runInContext(FAILURES_SOURCE, context);
  vm.runInContext(PLAN_SOURCE, context);
  vm.runInContext(SOURCE, context);
  episodes.forEach((number) => state.queue.push({
    id: `q${number}`, status: "En cola", title: `${title} - Ep ${number}`, url: `https://old.example/${number}`, series: window.AnimeQueue.active(state)
  }));
  app.window = window;
  app.bridge = window.ExtensionBridgeModule;
  app.send = (pageTitle, more = {}) => {
    app.sent += 1;
    return app.bridge.handleLinkReceived({
      page_title: pageTitle, stream_url: `https://cdn.example/${app.sent}.mp4`, page_url: "https://s2.player.example/", ...more
    });
  };
  app.answer = (item, episode) => {
    const group = app.shown;
    if (item) group.item = item;
    if (episode !== undefined) group.links[0].episode = episode;
    app.seal = app.hooks.seasonOf(group);
    app.shown = app.hooks.add(group);
  };
  // Devuelve si ha preguntado; `choice` es la respuesta a la pregunta.
  app.receive = async (pageTitle, choice) => {
    await app.send(pageTitle);
    if (!app.shown) return false;
    if (choice === "no") app.shown = app.hooks.discard(app.shown); else app.answer();
    return true;
  };
  app.titles = () => Array.from(state.queue, (task) => task.title);
  app.folders = () => Array.from(state.queue, (task) => `${task.series.title} T${task.series.season} E${task.title.match(/\d+$/)[0]}`);
  app.asksToFront = () => app.calls.filter(([name]) => name === "bring_forward").length;
  Object.defineProperty(app, "season", { get: () => state.season });
  return app;
}

test("another season keeps its own folder and numbers next to the first one", async () => {
  const app = createApp("Koori no Jouheki", [1, 2, 3]);
  app.results = [KOORI_2];
  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 1"), true);
  assert.deepEqual(app.folders(), ["Koori no Jouheki T1 E1", "Koori no Jouheki T1 E2", "Koori no Jouheki T1 E3", "Koori no Jouheki 2nd Season T2 E1"]);
  assert.equal(app.calls.some(([name]) => name === "cancel_download_task"), false);
  assert.equal(app.season, 2);

  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 2"), false);
  assert.equal(app.titles().at(-1), "Koori no Jouheki 2nd Season - Ep 2");

  app.results = [KOORI, KOORI_2];
  // La primera sigue en la cola: su siguiente episodio entra solo y no cambia la serie puesta
  assert.equal(await app.receive("Koori no Jouheki - Ep 4"), false);
  assert.equal(app.folders().at(-1), "Koori no Jouheki T1 E4");
  assert.equal(app.state.title, KOORI_2.title);
  assert.equal(app.season, 2);
});

const PIECE = { id: 21, title: "ONE PIECE", alt_title: "ONE PIECE", episodes: null };
const PIECE_VOLUMES = [{ season: 1, first: 1, last: 8 }, { season: 21, first: 892, last: 1085 }, { season: 22, first: 1086, last: 1155 }, { season: 23, first: 1156, last: null }];

test("each episode of a long series goes to its own season", async () => {
  const app = createApp();
  app.volumes = { 21: PIECE_VOLUMES };
  app.results = [{ ...PIECE }];
  await app.send("One Piece - Ep 1100");
  await app.send("One Piece - Ep 1085");
  app.answer();
  assert.equal(app.seal, 22);
  assert.equal(app.season, 22);
  assert.deepEqual(app.folders(), ["ONE PIECE T21 E1085", "ONE PIECE T22 E1100"]);

  assert.equal(await app.receive("One Piece - Ep 1101"), false);
  assert.equal(await app.receive("One Piece - Ep 1200"), false);
  assert.deepEqual(app.folders().slice(2), ["ONE PIECE T22 E1101", "ONE PIECE T23 E1200"]);
  assert.equal(app.season, 22);
});

test("a single folder for everything is respected", async () => {
  const app = createApp("ONE PIECE", [1]);
  Object.assign(app.state.queue[0].series, { volumes: PIECE_VOLUMES, single: true });
  assert.equal(await app.receive("One Piece - Ep 1100"), false);
  assert.deepEqual(app.folders(), ["ONE PIECE T1 E1", "ONE PIECE T1 E1100"]);
});

test("without the season guide it works as before", async () => {
  const app = createApp();
  app.results = [{ ...PIECE }];
  await app.receive("One Piece - Ep 1100");
  assert.deepEqual(app.folders(), ["ONE PIECE T1 E1100"]);
});

test("the players of the page reach the queue in order", async () => {
  const app = createApp("Naruto", [1]);
  await app.bridge.handleLinkReceived({ page_title: "Naruto - Ep 2", stream_url: "https://cdn.example/2.mp4", sources: ["VOE", "Mega"], mirrors: [{ name: "VOE", url: "https://voe.sx/e/1" }] });
  assert.deepEqual(Array.from(app.state.queue[1].sources), ["VOE", "Mega"]);
  assert.equal(app.state.queue[1].mirrors.length, 1);
});

test("saying no leaves the queue and the season as they were", async () => {
  const app = createApp("Koori no Jouheki", [1, 2]);
  app.results = [KOORI_2];
  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 1", "no"), true);
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 1", "Koori no Jouheki - Ep 2"]);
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
  assert.deepEqual(app.folders(), ["Aoashi T1 E1", "Aoashi T1 E2", "Aoashi T2 E9"]);
  assert.equal(app.season, 2);
  assert.equal(await app.receive("Ao Ashi Season 2 - Ep 10"), false);
  assert.equal(app.season, 2);
});

test("a different series goes to the same queue with its own folder", async () => {
  const app = createApp("Koori no Jouheki", [1, 2]);
  app.results = [{ title: "Vinland Saga" }];
  assert.equal(await app.receive("Vinland Saga - Ep 1"), true);
  assert.deepEqual(app.folders(), ["Koori no Jouheki T1 E1", "Koori no Jouheki T1 E2", "Vinland Saga T1 E1"]);
});

test("one-word series are real names, not codes from the site", async () => {
  for (const app of [createApp(), createApp("Koori no Jouheki", [1])]) {
    app.results = [{ title: "Naruto" }];
    assert.equal(await app.receive("Naruto - Ep 1"), true);
    assert.equal(app.titles().at(-1), "Naruto - Ep 1");
  }
  const app = createApp("Koori no Jouheki", [1]);
  assert.equal(await app.receive("xK92hsQ_1"), false);
  assert.match(app.titles().at(-1), /^Koori no Jouheki - Ep/);
});

test("picking the first season by hand does not file it under the season the site named", async () => {
  const app = createApp();
  app.results = [KOORI, KOORI_2];
  await app.send("Koori no Jouheki Season 2 - Ep 3");
  assert.equal(app.shown.item.title, KOORI_2.title);
  app.answer(KOORI, 5);
  assert.equal(app.seal, 1);
  assert.equal(app.season, 1);
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 5"]);

  // Los siguientes de esa web van a la misma carpeta, sin volver a preguntar
  assert.equal(await app.receive("Koori no Jouheki Season 2 - Ep 6"), false);
  assert.equal(app.season, 1);
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 5", "Koori no Jouheki - Ep 6"]);
});

test("a series that AniList names differently keeps the season of the site", async () => {
  const app = createApp();
  app.results = [ENTERTAINMENT];
  await app.receive("Kimetsu no Yaiba Season 2 - Ep 1");
  assert.equal(app.season, 2);
  await app.receive("Kimetsu no Yaiba Season 2 - Ep 2");
  assert.equal(app.season, 2);
});

test("no answer from AniList is not taken for an unknown name", async () => {
  const app = createApp();
  app.results = null;
  await app.send("Sousou no Frieren - Ep 1");
  assert.equal(app.shown.noAnswer, true);
  const other = createApp();
  other.results = [];
  await other.send("Zzqxv - Ep 1");
  assert.equal(other.shown.noAnswer, false);
});

const byName = (query) => [KOORI, { title: "Vinland Saga" }, { title: "Naruto" }].filter(({ title }) => title.startsWith(query.split(" ")[0]));

test("episodes of a series waiting for an answer are confirmed together", async () => {
  const app = createApp();
  app.results = [KOORI];
  await app.send("Koori no Jouheki - Ep 5");
  await app.send("Koori no Jouheki - Ep 3");
  await app.send("Koori no Jouheki - Ep 4");
  assert.equal(app.bridge.unconfirmed().length, 1);
  assert.equal(app.asksToFront(), 1); // solo la primera vez
  app.answer();
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 3", "Koori no Jouheki - Ep 4", "Koori no Jouheki - Ep 5"]);
  assert.equal(app.shown, null);
});

test("the last series sent is asked first and none is lost", async () => {
  const app = createApp();
  app.results = byName;
  await app.send("Koori no Jouheki - Ep 1");
  await app.send("Vinland Saga - Ep 7");
  assert.equal(app.shown.item.title, "Vinland Saga");
  assert.equal(app.asksToFront(), 2);
  app.answer();
  assert.equal(app.shown.item.title, "Koori no Jouheki");
  app.answer();
  assert.deepEqual(app.folders(), ["Vinland Saga T1 E7", "Koori no Jouheki T1 E1"]);
});

test("a new series does not replace the question while its name is being typed", async () => {
  const app = createApp();
  app.results = byName;
  await app.send("Koori no Jouheki - Ep 1");
  app.isBusy = true;
  await app.send("Vinland Saga - Ep 7");
  assert.equal(app.shown.item.title, "Koori no Jouheki");
  assert.equal(app.bridge.unconfirmed().length, 2);
});

test("adding everything leaves out what is not recognised", async () => {
  const app = createApp();
  app.results = (query) => query.startsWith("Zzqxv") ? [] : byName(query);
  for (const title of ["Zzqxv - Ep 1", "Koori no Jouheki - Ep 1", "Naruto Season 4 - Ep 2", "Vinland Saga - Ep 7"]) await app.send(title);
  assert.deepEqual(Array.from(app.bridge.unconfirmed(), ({ isSure }) => isSure), [false, true, false, true]);
  app.shown = app.hooks.addAll(app.shown);
  assert.deepEqual(app.folders(), ["Koori no Jouheki T1 E1", "Vinland Saga T1 E7"]);
  assert.equal(app.state.title, "Vinland Saga"); // la que se estaba viendo
  assert.equal(app.bridge.unconfirmed().length, 2);
  assert.equal(app.shown.item.title, "Naruto");
});

test("a later season with its own title is recognised", async () => {
  const app = createApp();
  app.results = [{ title: "Dandadan 2nd Season" }, { title: "Dandadan" }];
  await app.send("Dandadan Season 2 - Ep 2");
  assert.equal(app.shown.item.title, "Dandadan 2nd Season");
  assert.equal(app.shown.isSure, true);
});

test("a film of the same saga is neither taken for sure nor added to another one", async () => {
  const COLEUS = { title: "Tensei Shitara Slime Datta Ken: Coleus no Yume" };
  const app = createApp(COLEUS.title, [1]);
  app.results = [{ title: "Tensei Shitara Slime Datta Ken" }, COLEUS];
  await app.send("Tensei Shitara Slime Datta Ken Movie Guren no Kizuna-hen - Ep 1");
  assert.equal(app.titles().length, 1);
  assert.equal(app.shown.isSure, false);
});

test("what is left unconfirmed is still there after closing Aurion", async () => {
  const app = createApp();
  app.results = [KOORI];
  await app.send("Koori no Jouheki - Ep 1");
  const later = createApp(undefined, [], app.stored);
  assert.equal(later.shown, null);
  later.bridge.resume();
  later.answer();
  assert.deepEqual(later.folders(), ["Koori no Jouheki T1 E1"]);
  assert.equal(createApp(undefined, [], later.stored).bridge.unconfirmed().length, 0);
  assert.equal(createApp(undefined, [], { aurion_unconfirmed: '[{"item":1},null]' }).bridge.unconfirmed().length, 0);
});

test("episodes of the series already set never bring Aurion forward", async () => {
  const app = createApp("Koori no Jouheki", [1]);
  await app.send("Koori no Jouheki - Ep 2");
  assert.equal(app.asksToFront(), 0);
});

test("the same link is not kept twice", async () => {
  const app = createApp();
  app.results = [KOORI];
  await app.send("Koori no Jouheki - Ep 1");
  app.sent -= 1;
  await app.send("Koori no Jouheki - Ep 1");
  assert.equal(app.shown.links.length, 1);
  app.answer();
  app.sent -= 1;
  await app.send("Koori no Jouheki - Ep 1");
  assert.equal(app.titles().length, 1);
});

test("el mismo episodio pedido en otro idioma cambia, no se repite", async () => {
  const app = createApp("Koori no Jouheki", [3]);
  const best = (audio, number = 4) => app.bridge.handleLinkReceived({
    page_title: `Koori no Jouheki - Ep ${number}`, page_url: `https://veranime.ninja/ver/koori-${number}/`, stream_url: `https://voe.sx/e/${audio.toLowerCase()}${number}`,
    best_quality: true, audio, sources: ["VOE"], mirrors: []
  });
  await best("Latino");
  await best("Castellano");
  assert.deepEqual(app.titles(), ["Koori no Jouheki - Ep 3", "Koori no Jouheki - Ep 4"]);
  const [, task] = app.state.queue;
  assert.deepEqual([task.audio, task.url, task.best], ["Castellano", "https://voe.sx/e/castellano4", true]);
  assert.ok(!app.calls.some(([name]) => name === "probe_stream_metadata"), "la calidad se mira al descargar");
  task.status = "Descargando (20%)";
  await best("Latino");
  assert.deepEqual([app.state.queue.length, task.audio], [2, "Castellano"], "lo que ya baja no se toca");
});

// ---------------------------------------------------------------- una serie entera de una web
const SHANGRI = [{ id: 1, title: "Shangri-La Frontier", season: 1 }, { id: 2, title: "Shangri-La Frontier 2nd Season", season: 2 }];
const CUT = [{ season: 1, first: 1, last: 13 }, { season: 2, first: 14, last: 25 }, { season: 3, first: 26, last: 50 }];
const planShangri = (_title, _layout, episodes, id) => (id === 9
  ? { entries: [{ id: 9, title: "Otra serie", season: 1 }], places: episodes.map(([, number]) => [0, 1, number]), isSure: true, list: [] }
  : { entries: SHANGRI, places: episodes.map(([, number]) => (number > 25 ? [1, 2, number - 25] : [0, 1, number])), isSure: true, list: [SHANGRI[0], { id: 9, title: "Otra serie" }] });
const fromWeb = (app, season, episode, extra = {}) => app.bridge.handleLinkReceived({
  page_title: `Shangri-La Frontier Season ${season} - Ep ${episode}`, page_url: `https://veranime.ninja/ver/${episode}/`, stream_url: `https://voe.sx/e/abcdef${episode}${extra.audio || ""}`,
  best_quality: true, audio: "Castellano", series: { title: "Shangri-La Frontier: Kusoge Hunter", season, episode, layout: CUT }, ...extra
});
const allFifty = async (app) => { for (const { season, first, last } of CUT) for (let n = first; n <= last; n++) await fromWeb(app, season, n); };

test("una serie entera pregunta una sola vez y cada episodio va a su temporada de verdad", async () => {
  const app = createApp();
  app.plan = planShangri;
  await allFifty(app);
  assert.equal(app.bridge.unconfirmed().length, 1);
  assert.equal(app.shown.links.length, 50);
  assert.equal(app.hooks.seasonOf(app.shown), "1-2");
  assert.equal(app.asksToFront(), 1);
  assert.equal(app.calls.filter(([name]) => name === "plan_episodes").length, 1);
  app.answer();
  const folders = app.folders();
  assert.equal(folders.length, 50);
  assert.deepEqual([folders[0], folders[24], folders[25], folders[49]], [
    "Shangri-La Frontier T1 E1", "Shangri-La Frontier T1 E25", "Shangri-La Frontier 2nd Season T2 E1", "Shangri-La Frontier 2nd Season T2 E25"]);
  assert.equal(app.bridge.unconfirmed().length, 0);
});

test("de una serie entera se añade solo lo marcado", async () => {
  const app = createApp();
  app.plan = planShangri;
  await fromWeb(app, 1, 1); await fromWeb(app, 1, 2); await fromWeb(app, 3, 26);
  app.shown.links[1].isOff = true;
  app.answer();
  assert.deepEqual(app.folders(), ["Shangri-La Frontier T1 E1", "Shangri-La Frontier 2nd Season T2 E1"]);
});

test("los episodios siguientes de esa serie entran sin preguntar, y repetidos no se duplican", async () => {
  const app = createApp();
  app.plan = planShangri;
  await fromWeb(app, 1, 1); await fromWeb(app, 1, 1, { audio: "Latino" });
  assert.equal(app.shown.links.length, 1);
  app.answer();
  await fromWeb(app, 3, 27); await fromWeb(app, 3, 27, { audio: "Subtitulado" });
  assert.equal(app.shown, null);
  assert.deepEqual(app.folders(), ["Shangri-La Frontier T1 E1", "Shangri-La Frontier 2nd Season T2 E2"]);
  assert.equal(app.state.queue[1].audio, "Subtitulado");
});

test("al elegir otra serie a mano se reparte de nuevo, y se recuerda", async () => {
  const app = createApp();
  app.plan = planShangri;
  await fromWeb(app, 3, 26);
  assert.equal(await app.hooks.change(app.shown, { id: 9, title: "Otra serie" }), true);
  app.answer();
  await fromWeb(app, 3, 27);
  assert.deepEqual(app.folders(), ["Otra serie T1 E26", "Otra serie T1 E27"]);
});

test("si AniList no la conoce, la serie llega como antes", async () => {
  const app = createApp();
  app.results = [KOORI];
  await fromWeb(app, 2, 14); await fromWeb(app, 2, 15);
  assert.equal(app.calls.filter(([name]) => name === "plan_episodes").length, 1, "no insiste con cada episodio");
  assert.equal(app.shown.entries, undefined);
  assert.equal(app.shown.links.length, 2);
});

test("lo pendiente de una serie entera sigue ahí al reabrir Aurion", async () => {
  const app = createApp();
  app.plan = planShangri;
  await fromWeb(app, 1, 3); await fromWeb(app, 3, 50);
  const again = createApp(undefined, [], app.stored);
  assert.equal(again.bridge.unconfirmed().length, 1);
  again.bridge.resume();
  again.answer();
  assert.deepEqual(again.folders(), ["Shangri-La Frontier T1 E3", "Shangri-La Frontier 2nd Season T2 E25"]);
});

test("lo que se vuelve a enviar arregla el episodio que había fallado y se baja solo", async () => {
  const app = createApp("Koori no Jouheki", [7]);
  const retried = [];
  app.window.AnimeView = { retry: (id) => retried.push(id), notify() {} };
  app.state.queue[0].status = "Error";
  app.state.queue[0].tried = ["VOE"];
  await app.send("Koori no Jouheki - Ep 7");
  assert.equal(app.state.queue.length, 1);
  assert.equal(app.state.queue[0].url, "https://cdn.example/1.mp4");
  assert.deepEqual(retried, ["q7"]);
  assert.equal(app.state.queue[0].tried.length, 0);
});

test("lo enviado desde la página de un episodio que falló es ese, aunque la web lo numere distinto", async () => {
  const app = createApp("Shangri-La Frontier 2nd Season", [5]);
  const retried = [];
  app.window.AnimeView = { retry: (id) => retried.push(id), notify() {} };
  const web_url = "https://veranime.ninja/ver/shangri-1x30/";
  Object.assign(app.state.queue[0], { status: "Error", webUrl: web_url, byHand: true });
  await app.send("Shangri-La Frontier - Ep 30", { web_url: `${web_url}#reproductor` });
  assert.deepEqual([app.state.queue.length, retried, app.state.queue[0].title.endsWith("Ep 5")], [1, ["q5"], true]);
  assert.equal(app.bridge.unconfirmed().length, 0);
});
