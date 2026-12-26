const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (name) => fs.readFileSync(path.join(__dirname, "../extension", name), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const SITE = "https://veranime.ninja";
const KEY = "a1b2c3";
const mix = (url) => btoa([...url].map((letter, i) => String.fromCharCode(letter.charCodeAt(0) ^ KEY.charCodeAt(i % KEY.length))).join(""));
const VOE = "https://voe.sx/e/f4kgb9d3ks3k";
const MP4 = "https://www.mp4upload.com/embed-vx1hi9qggcr9.html";
const MOON = "https://bysekoze.com/e/g4akha9irq88";
const LULU = "https://lplaygo.com/e/f4rmurgfoymz";
const MEGA_KEY = "K".repeat(43);

/** Página de servidores como la que enseña VerAnime. */
const serversPage = (lists) => `<script>var c={"pk":"${KEY}"}</script>`
  + Object.keys(lists).map((name, i) => `<button class="msp-lang" title="${name}" data-lang="${i + 1}"></button>`).join("")
  + Object.values(lists).map((urls, i) => `<ul class="msp-list" data-lang="${i + 1}">${urls.map((url) => `<li><button class="msp-server" data-url="${url}"></button></li>`).join("")}</ul>`).join("");

/** Lo justo de un documento: cada selector devuelve lo que se le diga. */
const node = (text = "", extra = {}) => ({ textContent: text, dataset: {}, getAttribute: () => extra.href, querySelector: () => null, ...extra });
const fakePage = (map) => ({ hidden: false, readyState: "complete", querySelector: (name) => map[name]?.[0] || null, querySelectorAll: (name) => map[name] || [] });
const row = (numbers, href) => ({ querySelector: (name) => (name === ".numerando" ? node(numbers) : node("", { href })) });
const seriesPage = (rows, title = "Oshi no Ko") => fakePage({ ".sheader h1, h1": [node(title)], "ul.episodios li": rows.map((each) => row(...each)) });
const option = (post) => node("", { dataset: { type: "tv", post: String(post), nume: "1" } });
const episodePage = (heading, post = 7) => fakePage({ ".sheader h1, h1": [node(heading)], h1: [node("VerAnime"), node(heading)], ".dooplay_player_option": [option(post)] });

function loadReader() {
  const context = vm.createContext({ URL, atob });
  vm.runInContext(read("series.js"), context);
  return context.AurionSeries;
}

test("lee los servidores de cada idioma y descarta los que Aurion no abre", () => {
  const { readServers } = loadReader();
  const found = plain(readServers(serversPage({
    Latino: [mix(VOE), mix(MP4), mix(VOE), mix("https://hgcloud.to/e/abcdefgh"), "%%%", mix(LULU), mix(MOON)],
    Castellano: [mix(`https://mega.nz/embed/#!QvVFWRSC!${MEGA_KEY}`), mix(`https://mega.nz/embed/QvVFWRSC#${MEGA_KEY}`)],
    Portugues: [mix("https://filemoon.sx/e/i4svmqf8c7nr")],
    Subtitulado: [mix("javascript:alert(1)"), mix("https://voe.sx.malo.example/e/f4kgb9d3ks3k"), mix("https://malo.example/filemoon.sx/e/g4akha9irq88")]
  })));
  assert.deepEqual(found, [
    { name: "Latino", players: [VOE, MP4, LULU], byHand: [MOON] },
    { name: "Castellano", players: [`https://mega.nz/embed/QvVFWRSC#${MEGA_KEY}`], byHand: [] },
    { name: "Portugues", players: [], byHand: ["https://filemoon.sx/e/i4svmqf8c7nr"] }
  ]);
  assert.deepEqual(plain(readServers("<html>mantenimiento</html>")), []);
  assert.deepEqual(plain(readServers(null)), []);
});

test("los episodios salen por temporadas, en orden y solo los de la propia web", () => {
  const { readPage } = loadReader();
  const page = plain(readPage(seriesPage([
    ["2 - 2", "/ver/oshi-2x2/"], ["2 - 1", "/ver/oshi-2x1/"], ["1 - 1", `${SITE}/ver/oshi-1x1/`], ["1 - 1", `${SITE}/ver/oshi-1x1/`],
    ["1 - 2", "https://otra.example/ver/x/"], ["1 - 3", "/anime/otra/"], ["Especial", "/ver/especial/"]
  ]), `${SITE}/anime/oshi-no-ko/`));
  assert.equal(page.kind, "series");
  assert.deepEqual(page.seasons.map((season) => [season.number, season.episodes.map((episode) => episode.name)]), [
    [1, ["Oshi no Ko - Ep 1"]], [2, ["Oshi no Ko Season 2 - Ep 1", "Oshi no Ko Season 2 - Ep 2"]]
  ]);
  assert.equal(page.seasons[1].episodes[0].url, `${SITE}/ver/oshi-2x1/`);
});

test("un episodio, una película y lo que no es ninguna de las dos cosas", () => {
  const { readPage } = loadReader();
  const names = (page, address) => plain(readPage(page, SITE + address))?.seasons[0].episodes.map((episode) => episode.name) ?? null;
  assert.deepEqual(names(episodePage("Kusuriya no Hitorigoto: 3x10"), "/ver/kusuriya-10/"), ["Kusuriya no Hitorigoto Season 3 - Ep 10"]);
  assert.deepEqual(names(episodePage("LOOK BACK"), "/pelicula/look-back/"), ["LOOK BACK"]);
  assert.equal(names(episodePage("Otra cosa"), "/ver/otra/"), null);
  assert.equal(names(seriesPage([]), "/anime/vacia/"), null);
  assert.equal(names(seriesPage([["1 - 1", "/ver/x/"]]), "/horario/"), null);
});

/** Enciende series_page.js en una página. `servers`: lo que contesta cada episodio (función o lista). */
async function open({ page, address, servers, saved, isAlive = () => true, others = {}, host = "veranime.ninja", seasons = null, onEnqueue = () => ({ ok: true }) }) {
  const app = { stored: saved ? { seriesLanguage: saved } : {}, sent: [], asked: [], checked: [], isListOpen: false, refreshed: 0, atOnce: 0, most: 0, hidden: 0 };
  let posts = new Map();
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, atob, console, clearInterval, setInterval: () => 0,
    setTimeout: (done) => setTimeout(done, 1),
    location: { href: SITE + address, hostname: host, pathname: address },
    document: page,
    DOMParser: class { parseFromString(text) { return others[text] || episodePage("x", text); } },
    fetch: async (url, options) => {
      app.atOnce += 1;
      app.most = Math.max(app.most, app.atOnce);
      await new Promise((done) => setTimeout(done, 2));
      app.atOnce -= 1;
      if (options?.method === "POST") {
        const target = posts.get(options.body.get("post")) || SITE + address;
        return { ok: true, text: async () => JSON.stringify({ embed_url: `https://marco.example/?u=${target}` }) };
      }
      if (others[url]) return { ok: true, text: async () => url };
      const post = String(100 + posts.size);
      posts.set(post, url);
      return { ok: true, text: async () => post };
    },
    chrome: {
      runtime: {
        id: "x",
        sendMessage: async (message) => {
          if (message.type === "AURION_ENQUEUE") { app.sent.push(plain(message.payload)); return onEnqueue(message.payload); }
          if (message.type === "AURION_ALIVE") { app.checked.push(plain(message.players)); return { ok: true, isAlive: isAlive(message.players) }; }
          if (message.type === "AURION_SEASONS") { app.guided = plain(message); return seasons ? seasons(message) : { ok: false }; }
          const url = message.url.split("?u=")[1];
          app.asked.push(url);
          const languages = await servers(url);
          return languages ? { ok: true, languages } : { ok: false };
        }
      },
      storage: { local: { get: async () => app.stored, set: async (values) => { Object.assign(app.stored, values); } } }
    }
  });
  context.AurionPage = { refresh: () => { app.refreshed += 1; }, sendWatched: async () => { app.watchedSent = (app.watchedSent || 0) + 1; return { state: "sent", message: "" }; } };
  context.AurionPlayerBar = {
    describeMedia: (media) => [media.source],
    create: (hooks) => {
      app.hooks = hooks;
      return { render: (view) => { app.view = plain(view); }, renderEpisodes: (groups, marked, more) => { app.groups = plain(groups).map(({ label, number, episodes }) => [label || number, episodes.length]); app.urls = [...marked]; app.marked = marked.size; app.more = { ...more, problems: plain([...more.problems]), own: plain([...more.own]) }; }, isListOpen: () => app.isListOpen, openEpisodes: () => { app.isListOpen = true; }, show() {}, place() {}, hide: () => { app.hidden += 1; } };
    }
  };
  for (const name of ["players.js", "series.js", "series_sites.js", "series_page.js"]) vm.runInContext(read(name), context);
  app.play = (media) => context.AurionSeriesPage.onMedia(media);
  app.isActive = () => context.AurionSeriesPage?.isActive();
  app.until = async (isReady) => {
    for (let i = 0; i < 400 && !isReady(); i++) await new Promise((done) => setTimeout(done, 5));
    assert.ok(isReady(), JSON.stringify(app.view));
  };
  await app.until(() => app.hooks || !app.isActive());
  if (app.hooks) await app.until(() => app.view.state !== "looking" || !app.isActive());
  return app;
}

const three = () => seriesPage([["1 - 1", "/ver/e1/"], ["1 - 2", "/ver/e2/"], ["2 - 1", "/ver/e3/"]]);
const both = [{ name: "Latino", players: [VOE, MP4] }, { name: "Subtitulado", players: [MP4] }];

test("al entrar ofrece idiomas y todos los episodios marcados sin enviar nada", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: () => both });
  assert.deepEqual(app.view.choices, [{ label: "Latino", isChosen: true }, { label: "Subtitulado", isChosen: false }]);
  assert.equal(app.view.action, "Descargar 3");
  assert.equal(app.hooks.isFloating, true);
  assert.equal(app.hooks.needsPlayer, false, "hay webs que no ponen el reproductor hasta darle al play");
  assert.deepEqual(app.asked.sort(), [`${SITE}/ver/e1/`, `${SITE}/ver/e3/`], "solo mira el primero y el último");
  assert.equal(app.sent.length, 0);
});

test("descargar manda los marcados en orden, en el idioma elegido, y lo recuerda", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: () => both });
  app.hooks.onChoose(1);
  app.hooks.onMark([`${SITE}/ver/e2/`], false);
  assert.equal(app.view.action, "Descargar 2");
  await app.hooks.onSend();
  assert.equal(app.view.state, "sent");
  assert.deepEqual(app.sent.map((each) => [each.page_title, each.audio, each.best_quality, each.players]), [
    ["Oshi no Ko - Ep 1", "Subtitulado", true, [MP4]], ["Oshi no Ko Season 2 - Ep 1", "Subtitulado", true, [MP4]]
  ]);
  assert.equal(app.stored.seriesLanguage, "Subtitulado");
  const later = await open({ page: three(), address: "/anime/oshi/", servers: () => both, saved: "Subtitulado" });
  assert.equal(later.view.choices[1].isChosen, true);
});

test("un episodio sin el idioma se para antes de enviar, se explica y se puede pedir en otro", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: (url) => (url.endsWith("/e2/") ? [both[1]] : both) });
  await app.hooks.onSend();
  assert.equal(app.sent.length, 0);
  assert.deepEqual([app.view.state, app.view.message, app.view.action, app.isListOpen], ["idle", "El 1x2 no está en Latino", "Descargar 2", true]);
  assert.deepEqual(app.more.problems, [[`${SITE}/ver/e2/`, { text: "El 1x2 no está en Latino", others: ["Subtitulado"] }]]);
  app.hooks.onPick([`${SITE}/ver/e2/`], "Subtitulado");
  assert.deepEqual([app.view.action, app.view.message, app.more.problems.length], ["Descargar 3", "", 0]);
  await app.hooks.onSend();
  assert.deepEqual(app.sent.map((each) => each.audio), ["Latino", "Subtitulado", "Latino"]);
});

test("con los problemas ya vistos, descargar otra vez envía el resto", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: (url) => (url.endsWith("/e2/") ? [] : both) });
  await app.hooks.onSend();
  assert.equal(app.more.problems[0][1].text, "El 1x2 no tiene ningún reproductor que Aurion sepa abrir");
  await app.hooks.onSend();
  assert.deepEqual([app.view.state, app.sent.map((each) => each.page_url)], ["sent", [`${SITE}/ver/e1/`, `${SITE}/ver/e3/`]]);
});

test("abrir la lista comprueba lo marcado sin enviar nada, y al cambiar de idioma lo mira otra vez", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: () => both, isAlive: (players) => players.length < 2 });
  app.isListOpen = true;
  app.hooks.onList();
  assert.match(app.view.facts[0], /^Comprobando 0 de 3$/);
  await app.until(() => app.more.problems.length === 3 && !app.view.facts[0].startsWith("Comprobando"));
  assert.deepEqual(app.more.problems[0][1], { text: "El 1x1 en Latino no funciona: sus reproductores están caídos", others: ["Subtitulado"] });
  assert.equal(app.view.isBlocked, true);
  app.hooks.onChoose(1);
  await app.until(() => !app.view.facts[0].startsWith("Comprobando"));
  assert.deepEqual([app.more.problems.length, app.view.action, app.sent.length], [0, "Descargar 3", 0]);
});

test("cada episodio dice de qué serie sale y cómo la reparte la web", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: () => both });
  await app.hooks.onSend();
  const layout = [{ season: 1, first: 1, last: 2 }, { season: 2, first: 1, last: 1 }];
  assert.deepEqual(app.sent[2].series, { title: "Oshi no Ko", season: 2, episode: 1, layout });
  assert.equal(app.sent[2].web_url, `${SITE}/ver/e3/`);
  // Desde un episodio suelto, el reparto está en la página de su serie
  const one = episodePage("Oshi no Ko: 2x1");
  const list = one.querySelectorAll;
  one.querySelectorAll = (name) => (name.startsWith(".pag_episodes") ? [node("", { href: "/anime/oshi/" })] : list(name));
  const alone = await open({ page: one, address: "/ver/e3/", servers: () => both, others: { [`${SITE}/anime/oshi/`]: three() } });
  await alone.hooks.onSend();
  assert.deepEqual(alone.sent[0].series, { title: "Oshi no Ko", season: 2, episode: 1, layout });
});

test("un episodio suelto caído se avisa nada más entrar y dice en qué idioma sí va", async () => {
  const app = await open({ page: episodePage("Oshi no Ko: 1x2"), address: "/ver/e2/", servers: () => both, isAlive: (players) => players.length < 2 });
  await app.until(() => app.view.state === "error");
  assert.equal(app.view.message, "Este episodio en Latino no funciona: sus reproductores están caídos. Prueba en Subtitulado");
  app.hooks.onChoose(1);
  await app.until(() => app.view.state === "idle");
  await app.hooks.onSend();
  assert.deepEqual([app.view.state, app.sent[0].audio], ["sent", "Subtitulado"]);
});

test("un episodio que no contesta se reintenta, se dice y se puede volver a pedir", async () => {
  let isDown = true;
  const app = await open({ page: three(), address: "/anime/oshi/", servers: (url) => (isDown && url.endsWith("/e2/") ? null : both) });
  await app.hooks.onSend();
  assert.equal(app.view.message, "2 de 3. Sin respuesta: 1x2");
  assert.equal(app.asked.filter((url) => url.endsWith("/e2/")).length, 2);
  isDown = false;
  await app.hooks.onSend();
  assert.equal(app.view.message, "");
  assert.equal(app.sent.length, 5);
});

test("consulta la web de dos en dos y con series enormes solo marca la primera temporada", async () => {
  const rows = Array.from({ length: 120 }, (_, i) => [`${i < 12 ? 1 : 2} - ${i < 12 ? i + 1 : i - 11}`, `/ver/largo-${i}/`]);
  const app = await open({ page: seriesPage(rows), address: "/anime/largo/", servers: () => both });
  assert.equal(app.view.action, "Descargar 12");
  app.most = 0;
  await app.hooks.onSend();
  assert.equal(app.sent.length, 12);
  assert.ok(app.most <= 2, String(app.most));
});

/** Lo que contesta Aurion: `sizes`, cuántos episodios tiene cada temporada. */
const guideOf = (sizes, marked, isChosen) => async () => ({
  ok: true, guide: { groups: sizes.map((_, at) => ({ label: `Temporada ${at + 1}`, season: at + 1 })), places: sizes.flatMap((size, at) => Array(size).fill(at)), marked, isChosen }
});
const naruto = () => seriesPage(Array.from({ length: 220 }, (_, i) => [`1 - ${i + 1}`, `/ver/n${i + 1}/`]));

test("la temporada puesta en Aurion es la que sale marcada, y la lista va por temporadas", async () => {
  const app = await open({ page: naruto(), address: "/anime/naruto/", servers: () => both, seasons: guideOf([35, 48, 48, 48, 41], [1], true) });
  assert.deepEqual(app.groups, [["Temporada 1", 35], ["Temporada 2", 48], ["Temporada 3", 48], ["Temporada 4", 48], ["Temporada 5", 41]]);
  assert.deepEqual([app.view.action, app.urls[0], app.urls.at(-1)], ["Descargar 48", `${SITE}/ver/n36/`, `${SITE}/ver/n83/`]);
  assert.deepEqual([app.guided.title, app.guided.layout, app.guided.episodes.length], ["Oshi no Ko", [{ season: 1, first: 1, last: 220 }], 220]);
});

test("una serie corta sale entera salvo que en Aurion haya una temporada puesta", async () => {
  const start = (isChosen) => open({ page: three(), address: "/anime/oshi/", servers: () => both, seasons: guideOf([2, 1], [1], isChosen) });
  assert.equal((await start(false)).marked, 3);
  assert.deepEqual((await start(true)).urls, [`${SITE}/ver/e3/`]);
});

test("si Aurion no sabe las temporadas o contesta algo raro, se queda como en la web", async () => {
  const wrong = [async () => ({ ok: false }), async () => { throw new Error("cerrado"); }, guideOf([5, 5], [0], true), async () => ({ ok: true, guide: { places: Array(220).fill(0) } })];
  for (const seasons of wrong) {
    const app = await open({ page: naruto(), address: "/anime/naruto/", servers: () => both, seasons });
    assert.deepEqual([app.groups.length, app.groups[0], app.view.action], [5, ["1-50", 50], "Descargar 50"]);
  }
});

test("si Aurion tarda, lo que ya se ha marcado a mano no se cambia", async () => {
  let answer;
  const late = new Promise((done) => { answer = done; });
  const app = await open({ page: naruto(), address: "/anime/naruto/", servers: () => both, seasons: () => late });
  app.hooks.onMark(app.urls.slice(1), false);
  answer(await guideOf([35, 185], [1], true)());
  await app.until(() => app.groups.length === 2);
  assert.deepEqual([app.view.action, app.marked], ["Descargar 1", 1]);
});

test("con Aurion cerrado avisa y deja repetir", async () => {
  let isOpen = false;
  const app = await open({ page: three(), address: "/anime/oshi/", servers: () => both, onEnqueue: () => (isOpen ? { ok: true } : { ok: false, offline: true }) });
  await app.hooks.onSend();
  assert.deepEqual([app.view.state, app.view.message, app.sent.length], ["error", "Abre Aurion y prueba otra vez", 1]);
  isOpen = true;
  await app.hooks.onSend();
  assert.equal(app.view.state, "sent");
});

test("si no entiende la página deja la barra de siempre, y en otras webs no hace nada", async () => {
  const strange = await open({ page: fakePage({}), address: "/ver/raro/", servers: () => both });
  assert.deepEqual([strange.isActive(), strange.refreshed], [false, 1]);
  const empty = await open({ page: episodePage("Uzumaki: 1x1"), address: "/ver/uzumaki-1/", servers: () => [] });
  assert.deepEqual([empty.isActive(), empty.refreshed], [false, 1]);
  const other = await open({ page: three(), address: "/anime/oshi/", servers: () => both, host: "otra.example" });
  assert.equal(other.hooks, undefined);
});

const onlyMoon = [{ name: "Castellano", players: [VOE], byHand: [MOON] }, { name: "Latino", players: [MP4], byHand: [] }];
const isMoonOrMp4 = (players) => !players.includes(VOE);

test("si solo queda Filemoon lo pide, y lo que se pone a mano se envía", async () => {
  const app = await open({ page: episodePage("Shangri-La: 2x5"), address: "/ver/e5/", servers: () => onlyMoon, saved: "Castellano", isAlive: isMoonOrMp4 });
  await app.until(() => app.view.state === "error");
  assert.equal(app.view.message, "Queda Filemoon: dale a sus dos plays");
  assert.equal(app.view.choices.length, 2);
  app.play({ url: "https://cdn.example/master.m3u8", source: "Filemoon", isByHand: true });
  assert.deepEqual([app.view.state, app.view.action, app.view.facts, app.view.isBlocked], ["idle", "Enviar a Aurion", ["Filemoon"], false]);
  assert.deepEqual(app.view.choices.at(-1), { label: "Lo que estás viendo", isChosen: true });
  await app.hooks.onSend();
  assert.deepEqual([app.watchedSent, app.sent.length, app.view.state], [1, 0, "sent"]);
  // Al quitar el vídeo vuelve a lo de antes
  app.play(null);
  assert.deepEqual([app.view.action, app.view.choices.length], ["Descargar", 2]);
});

test("ver un vídeo cualquiera no quita la descarga normal, pero se puede elegir", async () => {
  const app = await open({ page: episodePage("Oshi no Ko: 1x2"), address: "/ver/e2/", servers: () => both });
  app.play({ url: "https://cdn.example/voe.m3u8", source: "VOE", isByHand: false });
  assert.deepEqual([app.view.action, app.view.choices.map((each) => each.isChosen)], ["Descargar", [true, false, false]]);
  app.hooks.onChoose(2);
  assert.equal(app.view.action, "Enviar a Aurion");
  assert.equal(app.stored.seriesLanguage, undefined);
  app.hooks.onChoose(1);
  await app.hooks.onSend();
  assert.deepEqual([app.watchedSent, app.sent[0].audio, app.sent[0].by_hand], [undefined, "Subtitulado", false]);
});

test("en la lista de la serie, el que solo está en Filemoon dice cómo conseguirlo", async () => {
  const app = await open({ page: three(), address: "/anime/oshi/", servers: (url) => (url.endsWith("/e2/") ? onlyMoon : [{ name: "Castellano", players: [MP4], byHand: [MOON] }]), saved: "Castellano", isAlive: isMoonOrMp4 });
  await app.hooks.onSend();
  assert.deepEqual(app.more.problems, [[`${SITE}/ver/e2/`, { text: "El 1x2 en Castellano solo queda en Filemoon", others: ["Latino"], byHand: true }]]);
  await app.hooks.onSend();
  assert.deepEqual(app.sent.map((each) => each.by_hand), [true, true]);
});

// ---------------------------------------------------------------- las demás webs, con trozos de sus páginas de verdad
const shared = (title) => `<meta property="og:title" content="${title}"/>`;
const encoded = (url) => Buffer.from(url).toString("base64");
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** Lee una web simulada. `pages`: dirección → texto o función que recibe el cuerpo enviado. */
function loadSite(name, pages) {
  const asked = [];
  const context = vm.createContext({ URL, URLSearchParams, atob, chrome: {} });
  for (const file of ["players.js", "series.js", "series_sites.js"]) vm.runInContext(read(file), context);
  const ask = async (url, options) => {
    const path = String(url).replace(/^https:\/\/[^/]+/, "");
    asked.push(path);
    if (!(path in pages)) throw new Error("HTTP 404");
    return typeof pages[path] === "function" ? pages[path](options) : pages[path];
  };
  const site = context.AurionSeriesSites[name];
  const web = { ask, html: ask };
  return {
    asked,
    page: async (url) => plain(await site.readPage(web, url)),
    servers: async (url) => plain(await site.askServers(web, url)),
    link: (url) => site.seriesLink(web, url)
  };
}

/** Lo que importa de una página: [cuántos, primero, último, nombre del último, su dirección] */
const summary = (page) => {
  const list = page.seasons[0].episodes;
  return [list.length, list[0].number, list.at(-1).number, list.at(-1).name, list.at(-1).url];
};

test("JKAnime: la lista llega por tandas y basta con la primera y la última si van seguidas", async () => {
  const head = (title, type = "Serie") => `<meta name="csrf-token" content="0MRpQddjLMFrhqEQ">${shared(`${title} - anime ${title} online JkAnime`)}<li rel="tipo"><span>Tipo:</span> ${type}</li><script>url: 'https://jkanime.net/ajax/episodes/201/'+ pag</script>`;
  const batch = (numbers, total, last_page) => ({ body }) => {
    assert.equal(body.get("_token"), "0MRpQddjLMFrhqEQ");
    return JSON.stringify({ total, last_page, data: numbers.map((number) => ({ number })) });
  };
  const jk = loadSite("jkanime", {
    "/one-piece/": head("One Piece"), "/ajax/episodes/201/1": batch(range(1, 16), 1180, 74), "/ajax/episodes/201/74": batch(range(1169, 1180), 1180, 74)
  });
  assert.deepEqual(summary(await jk.page("https://jkanime.net/one-piece/")), [1180, 1, 1180, "One Piece - Ep 1180", "https://jkanime.net/one-piece/1180/"]);
  assert.equal(jk.asked.length, 3);
  const own = (id, page) => `video[${id}] = '<iframe class="player_conte" src="https://jkanime.net/jkplayer/${page}" width="565"></iframe>';`;
  const button = (id, language) => `<a id="btn-show-${id}" data-id="${id}" class="servers btn-show lg_${language} mode_normal" href="#option${id}" >Desu</a>`;
  const both = loadSite("jkanime", { "/y/1/": `<select id="deflang"><option value="1">Japonés Sub. Español</option><option value="3">Español latino</option></select>
    ${button(0, 1)}${button(1, 1)}${button(2, 1)}${button(3, 3)}<script>${own(0, "tengu?u=eyJvayI6dHJ1ZSw")}${own(1, "um?e=AAAAAAAAAAAA")}${own(2, "umv?e=BBBBBBBBBBBB")}${own(3, "um?e=CCCCCCCCCCCC")}
    video.push('<iframe src="https://jkanime.net/jkplayer/c1?u='+val.remote+'"></iframe>');</script>` });
  assert.deepEqual(plain(await both.servers("https://jkanime.net/y/1/")), [
    { name: "Subtitulado", players: ["https://jkanime.net/jkplayer/um?e=AAAAAAAAAAAA"], byHand: [] },
    { name: "Latino", players: ["https://jkanime.net/jkplayer/um?e=CCCCCCCCCCCC"], byHand: [] }
  ], "el reproductor propio, uno por idioma");
  const holes = loadSite("jkanime", {
    "/x/": head("X &amp; Y"), "/ajax/episodes/201/1": batch(range(1, 16), 33, 3), "/ajax/episodes/201/2": batch(range(17, 32), 33, 3), "/ajax/episodes/201/3": batch([40], 33, 3)
  });
  assert.deepEqual(summary(await holes.page("https://jkanime.net/x/")).slice(0, 4), [33, 1, 40, "X & Y - Ep 40"]);
  const film = loadSite("jkanime", { "/peli/": head("Una peli", "Pelicula"), "/ajax/episodes/201/1": batch([1], 1, 1) });
  const page = await film.page("https://jkanime.net/peli/");
  assert.deepEqual([page.series, ...summary(page).slice(3)], ["", "Una peli", "https://jkanime.net/peli/pelicula/"]);
  assert.equal(await film.page("https://jkanime.net/"), null);
  await assert.rejects(film.page("https://jkanime.net/directorio/"));
});

test("JKAnime: servidores con su idioma, y los MixDrop de dominios muertos en el suyo", async () => {
  const row = (server, url, lang) => ({ remote: encoded(url), server, lang });
  const html = `${shared("Dragon Ball Z (Original) 5 Sub Español Online gratis — JkAnime")}
    <select id="deflang" style=" "><option value="1">Japones Sub. Español </option><option value="3">Espanol latino</option></select>
    <script>var servers = ${JSON.stringify([row("VOE", VOE, 1), row("Mixdrop", "https://mdbekjwqa.pw/e/1vkde4gzc10mjn", 3), row("Mediafire", "https://mediafire.com/file/x/", 3), row("Filemoon", MOON, 3)])};</script>`;
  const jk = loadSite("jkanime", { "/dragon-ball-z/5/": html });
  const address = "https://jkanime.net/dragon-ball-z/5/";
  assert.deepEqual(await jk.servers(address), [
    { name: "Subtitulado", players: [VOE], byHand: [] }, { name: "Latino", players: ["https://mixdrop.ag/e/1vkde4gzc10mjn"], byHand: [MOON] }
  ]);
  const page = await jk.page(address);
  assert.deepEqual([page.kind, page.title, page.series, page.seasons[0].episodes[0].number], ["one", "Dragon Ball Z (Original) - Ep 5", "Dragon Ball Z (Original)", 5]);
  assert.equal(await jk.link(address), "https://jkanime.net/dragon-ball-z/");
});

test("TioAnime: todos los números van en la página y el latino, en el nombre", async () => {
  const tio = loadSite("tioanime", {
    "/anime/dbs-latino": `${shared("Dragon Ball Super Latino - TioAnime")}<span class="anime-type-peli">TV</span><script>var anime_info = ["1","dbs-latino","Dragon Ball Super Latino"];\nvar episodes = [3,2,1];</script>`,
    "/ver/dbs-latino-3": `${shared("Dragon Ball Super Latino 3 - TioAnime")}<script>var videos = [["Mega","https:\\/\\/mega.nz\\/embed\\/!1G8GSICC!${MEGA_KEY}",0,0],["Okru","https:\\/\\/ok.ru\\/videoembed\\/69541767",0,0]];</script>`
  });
  const page = await tio.page("https://tioanime.com/anime/dbs-latino");
  assert.deepEqual([page.series, ...summary(page)], ["Dragon Ball Super", 3, 1, 3, "Dragon Ball Super - Ep 3", "https://tioanime.com/ver/dbs-latino-3"]);
  assert.deepEqual(await tio.servers("https://tioanime.com/ver/dbs-latino-3"), [{ name: "Latino", players: [`https://mega.nz/embed/1G8GSICC#${MEGA_KEY}`, "https://ok.ru/videoembed/69541767"], byHand: [] }]);
  assert.equal((await tio.page("https://tioanime.com/ver/dbs-latino-3")).title, "Dragon Ball Super - Ep 3");
  assert.equal(await tio.link("https://tioanime.com/ver/dbs-latino-3"), "https://tioanime.com/anime/dbs-latino");
  assert.equal(await tio.page("https://tioanime.com/directorio?q=x"), null);
});

test("AnimeFLV: los episodios van con su identificador y los servidores por idioma", async () => {
  const flv = loadSite("animeflv", {
    "/anime/one-piece-tv": `<h1 class="Title">One Piece</h1> <span class="Type tv">Anime</span><script>var anime_info = ["7","One Piece","one-piece-tv","2026-06-28"];\nvar episodes = [[1167,70264],[1166,70206]];</script>`,
    "/ver/one-piece-tv-1167": `${shared("One Piece Episodio 1167 Sub Español")}<script>var videos = {"SUB":[{"server":"mega","code":"https:\\/\\/mega.nz\\/embed\\/!BfV1yZiI!${MEGA_KEY}"}],"LAT":[{"server":"yu","code":"https:\\/\\/www.yourupload.com\\/embed\\/wohgipCL1WWa"}]};\n// var videos = [];</script>`
  });
  assert.deepEqual(summary(await flv.page("https://www3.animeflv.net/anime/one-piece-tv")), [2, 1166, 1167, "One Piece - Ep 1167", "https://www3.animeflv.net/ver/one-piece-tv-1167"]);
  assert.deepEqual((await flv.servers("https://www3.animeflv.net/ver/one-piece-tv-1167")).map((each) => [each.name, each.players.length]), [["Subtitulado", 1], ["Latino", 1]]);
  assert.equal((await flv.page("https://www3.animeflv.net/ver/one-piece-tv-1167")).series, "One Piece");
});

test("animeflv.or.at: la fecha va en cada dirección, y subtitulado y doblado aparte", async () => {
  const home = "https://animeflv.or.at";
  const row = (number, origin = home) => ({ post_id: number, permalink: `${origin}/2026/10/0${number}/black-clover-2nd-season-episodio-${number}/`, number, range: 1 });
  const button = (url, type) => `<button class="iframe_btn server_btn submit" data-src="${encoded(url)}" app_type="${type}">VOE</button>`;
  const flv = loadSite("animeflvor", {
    "/anime/black-clover-2nd-season/": `${shared("Ver Demons&#039; Crest Online Sub Español - AnimeFLV")}<script type="application/json" class="animeflv-episodes-data">${JSON.stringify([row(3), row(2), row(1), row(4, "https://otra.example")]).replaceAll("/", "\\/")}</script>`,
    "/2026/10/03/black-clover-2nd-season-episodio-3/": `${shared("Demons&#039; Crest Episodio 3 Sub Español - AnimeFLV")}${button(VOE, "Sub")}${button("https://player.example/m3u8/1", "Sub")}${button(MP4, "Dub")}<div data-default-src="${encoded(MOON)}">`
  });
  const last = `${home}/2026/10/03/black-clover-2nd-season-episodio-3/`;
  assert.deepEqual(summary(await flv.page(`${home}/anime/black-clover-2nd-season/`)), [3, 1, 3, "Demons' Crest - Ep 3", last]);
  assert.deepEqual(await flv.servers(last), [{ name: "Subtitulado", players: [VOE], byHand: [] }, { name: "Doblado", players: [MP4], byHand: [] }]);
  assert.equal((await flv.page(last)).title, "Demons' Crest - Ep 3");
  assert.equal(await flv.link(last), `${home}/anime/black-clover-2nd-season/`);
  assert.equal(await flv.page(`${home}/`), null);
});

test("MonosChinos: los números y la forma de las direcciones llegan aparte", async () => {
  const cap = (origin) => JSON.stringify({ caps: [{ episodio: 1, url: `${origin}/ver/one-piece-episodio-1` }] });
  const pages = {
    "/anime/one-piece-sub-espanol": `${shared("One piece Sub Español Online - MonosChinos")}<section class="caplist" data-ajax="https://monoschinos.st/ajax/ajax_pagination/201">`,
    "/ajax/ajax_pagination/201": JSON.stringify({ eps: [1, 2, 2.5, 3].map((num) => ({ num })) }), "/ajax/caplist/201?p=1": cap("https://monoschinos.st"),
    "/ver/one-piece-episodio-3": `${shared("One piece Episodio 3 Sub Español - MonosChinos")}<a href="https://monoschinos.st/anime/one-piece-sub-espanol"></a><button data-player="${encoded(VOE)}"></button>`
  };
  const mc = loadSite("monoschinos", pages);
  assert.deepEqual(summary(await mc.page("https://monoschinos.st/anime/one-piece-sub-espanol")), [3, 1, 3, "One piece - Ep 3", "https://monoschinos.st/ver/one-piece-episodio-3"]);
  assert.deepEqual(await mc.servers("https://monoschinos.st/ver/one-piece-episodio-3"), [{ name: "Subtitulado", players: [VOE], byHand: [] }]);
  assert.equal(await mc.link("https://monoschinos.st/ver/one-piece-episodio-3"), "https://monoschinos.st/anime/one-piece-sub-espanol");
  const strange = loadSite("monoschinos", { ...pages, "/ajax/caplist/201?p=1": cap("https://otra.example") });
  assert.equal(await strange.page("https://monoschinos.st/anime/one-piece-sub-espanol"), null, "direcciones de otra web");
});

const avPage = ({ title = "Kimetsu no Yaiba", numbers = [1, 2, 14, 14.5], category = "TV Anime", embeds = "" } = {}) =>
  `<script>data:[{data:{media:{id:156,categoryId:1,title:${JSON.stringify(title)},aka:{},category:{id:1,name:"${category}",slug:"x"},episodes:[${numbers.map((number) => `{id:2000,number:${number}}`).join()}],relations:[]}${embeds}}}]</script>`;

test("AnimeAV1: datos dentro de la página, sin los resúmenes a medias, y las películas", async () => {
  const embeds = `,embeds:{DUB:[{server:"Voe",url:"${VOE}"}],SUB:[{server:"MP4Upload",url:"${MP4}"}]},downloads:{}`;
  const av = loadSite("animeav", {
    "/media/kny": avPage(), "/media/kny/2": avPage({ embeds }), "/media/kny/14.5": avPage({ embeds }), "/media/peli": avPage({ title: "Kaijuu \"8\" Movie", numbers: [0], category: "Película" })
  });
  assert.deepEqual(summary(await av.page("https://animeav1.com/media/kny")), [3, 1, 14, "Kimetsu no Yaiba - Ep 14", "https://animeav1.com/media/kny/14"]);
  assert.deepEqual((await av.servers("https://animeav1.com/media/kny/2")).map((each) => each.name), ["Doblado", "Subtitulado"]);
  assert.equal(await av.page("https://animeav1.com/media/kny/14.5"), null);
  const film = await av.page("https://animeav1.com/media/peli");
  assert.deepEqual([film.series, summary(film)], ["", [1, 1, 1, 'Kaijuu "8" Movie', "https://animeav1.com/media/peli/0"]]);
});

/** AnimeAV1 en series_page.js. `app.go` cambia de página sin recargar, como hace la web. */
async function openAv(numbers, saved) {
  const embeds = `,embeds:{DUB:[{server:"Voe",url:"${VOE}"}],SUB:[{server:"MP4Upload",url:"${MP4}"}]}`;
  const app = { sent: [], bars: 0, hidden: 0 };
  const site = new URL("https://animeav1.com/media/kny");
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, atob, console, clearInterval, location: site, setTimeout: (done) => setTimeout(done, 1),
    setInterval: (tick) => { app.tick = tick; return 1; },
    performance: { getEntriesByType: () => [{ name: "https://animeav1.com/" }] },
    document: { hidden: false, readyState: "complete" },
    fetch: async (url) => ({ ok: true, text: async () => avPage({ numbers, title: String(url).includes("otra") ? "Otra" : "Kimetsu no Yaiba", embeds }) }),
    chrome: {
      runtime: { id: "x", sendMessage: async (message) => { if (message.type === "AURION_ENQUEUE") app.sent.push(plain(message.payload)); return { ok: true, isAlive: true }; } },
      storage: { local: { get: async () => ({ seriesLanguage: saved }), set: async () => {} } }
    }
  });
  context.AurionPage = { refresh() {}, hide() {} };
  context.AurionPlayerBar = {
    describeMedia: () => [],
    create: (hooks) => {
      app.bars += 1;
      app.hooks = hooks;
      return { render: (view) => { app.view = plain(view); }, renderEpisodes: (groups) => { app.groups = plain(groups).map((group) => group.label); }, isListOpen: () => false, openEpisodes() {}, show() {}, place() {}, hide: () => { app.hidden += 1; } };
    }
  };
  for (const name of ["players.js", "series.js", "series_sites.js", "series_page.js"]) vm.runInContext(read(name), context);
  app.until = async (isReady) => {
    for (let i = 0; i < 400 && !isReady(); i++) await new Promise((done) => setTimeout(done, 5));
    assert.ok(isReady(), JSON.stringify(app.view));
  };
  app.go = async (path) => { site.pathname = path; app.tick(); };
  app.isActive = () => context.AurionSeriesPage.isActive();
  await app.until(() => app.view?.state === "idle");
  return app;
}

test("una lista larguísima se enseña en tandas, desde el principio, y solo marca la primera", async () => {
  const app = await openAv(range(1, 1180));
  assert.deepEqual([app.view.action, app.groups.length, app.groups[0], app.groups.at(-1)], ["Descargar 50", 24, "1-50", "1151-1180"]);
  await app.hooks.onSend();
  assert.deepEqual([app.sent.length, app.sent.at(-1).series.layout], [50, [{ season: 1, first: 1, last: 1180 }]]);
});

test("quien elige latino recibe lo doblado cuando la web no dice cuál es", async () => {
  const app = await openAv([1, 2], "Latino");
  assert.deepEqual(app.view.choices.find((each) => each.isChosen), { label: "Doblado", isChosen: true });
  assert.equal((await openAv([1, 2], "Subtitulado")).view.choices[1].isChosen, true);
});

test("al cambiar de página sin recargar se empieza de nuevo", async () => {
  const app = await openAv([1, 2, 3]);
  await app.go("/media/otra/2");
  await app.until(() => app.view.title === "Otra - Ep 2" && app.view.state === "idle");
  assert.deepEqual([app.bars, app.hidden, app.view.action, app.hooks.isFloating], [2, 1, "Descargar", false]);
  await app.hooks.onSend();
  assert.deepEqual(app.sent.map((each) => [each.page_title, each.web_url]), [["Otra - Ep 2", "https://animeav1.com/media/otra/2"]]);
  await app.go("/catalogo");
  await app.until(() => !app.isActive());
});

test("JKAnime corta al que pide mucho: se va con calma y, si corta, se manda lo que hay y se dice cuánto falta", async () => {
  const app = { sent: [], asked: 0, waits: [] };
  const numbers = range(1, 16);
  const main = `<meta name="csrf-token" content="0MRpQddjLMFrhqEQ">${shared("Naruto - anime Naruto online JkAnime")}<script>url: 'https://jkanime.net/ajax/episodes/201/'+ pag</script>`;
  const episode = `var servers = ${JSON.stringify([{ remote: encoded(VOE), server: "VOE", lang: 1 }])};`;
  let limit = Infinity;
  const reply = (text) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => text });
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, atob, console, clearInterval, setInterval: () => 0,
    setTimeout: (done, ms) => { if (ms > 0 && ms < 60000) app.waits.push(ms); return setTimeout(done, 1); },
    performance: { getEntriesByType: () => [{ name: "https://jkanime.net/naruto/" }] },
    location: new URL("https://jkanime.net/naruto/"),
    document: { hidden: false, readyState: "complete", documentElement: { outerHTML: main } },
    fetch: async (url) => {
      app.asked += 1;
      if (app.asked > limit) return { ok: false, status: 429, headers: { get: () => "848" }, text: async () => "" };
      return reply(String(url).includes("/ajax/") ? JSON.stringify({ total: 16, last_page: 1, data: numbers.map((number) => ({ number })) }) : episode);
    },
    chrome: {
      runtime: { id: "x", sendMessage: async (message) => { if (message.type === "AURION_ENQUEUE") app.sent.push(message.payload.page_title); return { ok: message.type !== "AURION_SEASONS", isAlive: true }; } },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    }
  });
  context.AurionPlayerBar = {
    describeMedia: () => [],
    create: (hooks) => { app.hooks = hooks; return { render: (view) => { app.view = plain(view); }, renderEpisodes() {}, isListOpen: () => false, openEpisodes() {}, show() {}, place() {}, hide() {} }; }
  };
  for (const name of ["players.js", "series.js", "series_sites.js", "series_page.js"]) vm.runInContext(read(name), context);
  for (let i = 0; i < 400 && app.view?.state !== "idle"; i++) await new Promise((done) => setTimeout(done, 5));
  assert.equal(app.view.action, "Descargar 16");
  limit = app.asked + 9;
  await app.hooks.onSend();
  assert.ok(app.waits.some((ms) => ms > 1000), "no va seguido");
  assert.ok(app.asked <= limit + 2, "después del corte no se le pide nada más");
  assert.deepEqual([app.view.state, app.sent.length], ["sent", 11]);
  assert.equal(app.view.message, "11 de 16. JKAnime pide un descanso: vuelve en 15 min para el resto");
});
