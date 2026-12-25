const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION_DIR = path.join(__dirname, "../extension");
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const PLAYER = "https://player.example";
const read = (name) => fs.readFileSync(path.join(EXTENSION_DIR, name), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
// Los objetos creados dentro de vm tienen otro prototipo: se comparan como datos.
const plain = (value) => JSON.parse(JSON.stringify(value));

function startBackground({ session = {}, local = {}, version = null, agent = "", brands = [], cookies = [], syncCookies = false, onFetch } = {}) {
  const listeners = {};
  const event = (name) => ({ addListener: (fn) => (listeners[name] ||= []).push(fn) });
  const rules = new Map();
  const sent = [];
  const reloads = { count: 0 };
  const fetches = [];
  // Documentos de la página: true si se ven, false si están ocultos. Los que faltan ya no existen.
  const documents = new Map([["doc-1", true]]);

  const chrome = {
    webRequest: { onBeforeRequest: event("request"), onHeadersReceived: event("headers"), onBeforeRedirect: event("redirect") },
    runtime: { id: EXTENSION_ID, onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed"),
      getManifest: () => { if (!version) throw new Error("sin saludo"); return { version }; },
      reload: () => { reloads.count += 1; } },
    tabs: {
      TAB_ID_NONE: -1,
      onUpdated: event("updated"),
      onRemoved: event("removed"),
      get: async () => ({ url: "https://portal.example/ver/demo-1" }),
      sendMessage: async (tabId, message, options) => {
        if (message.type !== "AURION_FRAME_STATE") { sent.push(plain(message)); return undefined; }
        if (!documents.has(options.documentId)) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        if (documents.get(options.documentId) === "sin-script") throw new Error("Receiving end does not exist.");
        return { visible: documents.get(options.documentId) };
      }
    },
    storage: {
      local: {
        get: (_keys, callback) => {
          const prefs = { youtubeCookieSyncEnabled: syncCookies, ...local };
          return callback ? callback(prefs) : Promise.resolve(prefs);
        },
        set: async (values) => { Object.assign(local, plain(values)); }
      },
      session: {
        get: async () => structuredClone(session),
        set: async (values) => { Object.assign(session, plain(values)); },
        remove: async (key) => { delete session[key]; }
      },
      onChanged: event("changed")
    },
    alarms: { create() {}, clear() {}, onAlarm: event("alarm") },
    scripting: {
      executeScript: async ({ target }) => {
        if (!documents.has(target.documentIds[0])) throw new Error("No document");
        return [{ result: true }];
      }
    },
    cookies: { getAll: async ({ domain }) => cookies.filter((item) => item.domain.endsWith(domain)) },
    declarativeNetRequest: {
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        removeRuleIds.forEach((id) => rules.delete(id));
        addRules.forEach((rule) => rules.set(rule.id, plain(rule)));
      }
    }
  };

  const fetchStub = async (url, options = {}) => {
    fetches.push({ url: String(url), options, rules: [...rules.values()] });
    return onFetch?.(String(url), options)
      || { ok: true, url: String(url), headers: { get: () => null }, text: async () => "#EXTM3U" };
  };

  const context = vm.createContext({
    navigator: { userAgent: agent, userAgentData: { brands: brands.map((brand) => ({ brand })) } },
    chrome, fetch: fetchStub, URL, AbortController, setTimeout, clearTimeout, TextEncoder, TextDecoder, console
  });
  context.importScripts = (...names) => names.forEach((name) => vm.runInContext(read(name), context));
  vm.runInContext(read("background.js"), context);

  const request = (url, extra = {}) => listeners.request.forEach((fn) => fn({
    url, tabId: 1, frameId: 2, initiator: PLAYER, type: "xmlhttprequest", documentId: "doc-1", ...extra
  }));
  const headers = (url, values, extra = {}) => listeners.headers.forEach((fn) => fn({
    url, tabId: 1, frameId: 2, initiator: PLAYER, type: "media", documentId: "doc-1", ...extra,
    responseHeaders: Object.entries(values).map(([name, value]) => ({ name, value }))
  }));
  const redirect = (url, redirectUrl) => listeners.redirect.forEach((fn) => fn({ url, redirectUrl, tabId: 1, type: "media" }));
  const message = (data, sender = { tab: { id: 1, url: "https://portal.example/ver/demo-1" }, frameId: 0 }) => (
    listeners.message[0](data, sender, () => {})
  );
  const media = (tabId = 1) => new Promise((resolve) => {
    listeners.message[0]({ type: "GET_MEDIA_INFO", tabId }, {}, (reply) => resolve(plain(reply.mediaList)));
  });
  return { listeners, documents, redirect, message, request, headers, media, session, rules, sent, fetches, reloads };
}

test("a manifest is found even inside embed-looking folders or odd domains", async () => {
  const urls = [
    "https://cdn.example/e/abc/master.m3u8",
    "https://cdn.example/embed/abc/master.m3u8",
    "https://cdn.tsvideo.example/hls/master.m3u8",
    "https://v.keycdn.example/hls/master.m3u8"
  ];
  const app = startBackground();
  urls.forEach((url) => app.request(url));
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.url).sort(), urls.sort());
});

test("embed pages named like a video are not offered as downloads", async () => {
  const app = startBackground();
  const page = "https://player.example/e/abc/episodio.mp4";
  app.request(page, { type: "sub_frame" });
  app.headers(page, { "content-type": "text/html" }, { type: "sub_frame" });
  await settle();
  assert.deepEqual(await app.media(), []);
});

test("the size announced by the server is kept although the URL was already seen", async () => {
  const app = startBackground();
  const url = "https://cdn.example/v/ep1.mp4";
  app.request(url, { type: "media" });
  app.headers(url, { "content-type": "video/mp4", "content-range": "bytes 0-99/300000000" });
  await settle();
  assert.equal((await app.media())[0].bytes, 300000000);

  const late = "https://cdn.example/v/ep2.mp4";
  app.request(late, { type: "media" });
  await settle();
  app.headers(late, { "content-type": "video/mp4", "content-length": "250000000" });
  await settle();
  assert.equal((await app.media()).find((item) => item.url === late).bytes, 250000000);
  assert.equal(app.sent.at(-1).mediaList.find((item) => item.url === late).bytes, 250000000);
});

test("the size of a playlist file is never shown as the video size", async () => {
  const app = startBackground();
  const url = "https://cdn.example/play/9f8a";
  app.headers(url, { "content-type": "application/vnd.apple.mpegurl", "content-length": "900" });
  await settle();
  const [item] = await app.media();
  assert.equal(item.protocol, "hls");
  assert.equal(item.bytes, 0);
});

test("detected videos survive the service worker being put to sleep", async () => {
  const first = startBackground();
  first.request("https://cdn.example/hls/master.m3u8");
  await settle();

  const second = startBackground({ session: first.session });
  assert.deepEqual(await second.media(), await first.media());
  assert.equal((await second.media()).length, 1);

  second.listeners.updated.forEach((fn) => fn(1, { status: "loading" }, {}));
  await settle();
  assert.deepEqual(await second.media(), []);
  assert.deepEqual(second.session, {});
});

test("manifests are probed with the player as referer, only while the probe lasts", async () => {
  const app = startBackground({
    onFetch: (url) => ({
      ok: true, url, headers: { get: () => null },
      text: async () => "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nv.m3u8"
    })
  });
  const url = "https://cdn.example/hls/master.m3u8?t=1";
  app.request(url);
  await settle();

  const probe = app.fetches.find((item) => item.url === url);
  assert.equal(probe.rules.length, 1);
  const [rule] = probe.rules;
  assert.deepEqual(rule.action.requestHeaders, [
    { header: "referer", operation: "set", value: PLAYER + "/" },
    { header: "origin", operation: "set", value: PLAYER }
  ]);
  assert.equal(rule.condition.urlFilter, "|" + url);
  assert.deepEqual(rule.condition.initiatorDomains, [EXTENSION_ID]);
  assert.deepEqual(rule.condition.tabIds, [-1]);
  assert.equal(app.rules.size, 0);
  assert.equal((await app.media())[0].resolution, "1080p");
});

test("a sandboxed player falls back to the page address", async () => {
  const app = startBackground();
  app.request("https://cdn.example/hls/master.m3u8", { initiator: "null" });
  await settle();
  assert.equal((await app.media())[0].pageUrl, "https://portal.example/ver/demo-1");
});

test("the YouTube session is sent as real Netscape lines", async () => {
  const app = startBackground({
    syncCookies: true,
    cookies: [{ domain: ".youtube.com", path: "/", secure: true, expirationDate: 2000000000, name: "PREF", value: "v" }]
  });
  await settle();
  const sync = app.fetches.find((item) => item.url.endsWith("/api/sync_cookies"));
  const text = JSON.parse(sync.options.body).cookies_netscape;
  assert.equal(text.split("\n")[0], "# Netscape HTTP Cookie File");
  assert.ok(text.split("\n").includes(".youtube.com\tTRUE\t/\tTRUE\t2000000000\tPREF\tv"));
  assert.ok(text.endsWith("\n"));
});

test("the popup sends the stream type and the player address", async () => {
  const posts = [];
  const elements = {};
  const element = () => ({ style: {}, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; }, appendChild() {} });
  const media = { url: "https://cdn.example/play/9f8a", protocol: "hls", resolution: "1080p", bytes: 5, pageUrl: PLAYER, source: "HLS STREAM" };
  let onReady;
  const context = vm.createContext({
    URL, setTimeout: () => 0,
    alert: (text) => { throw new Error(text); },
    fetch: async (url, options) => { posts.push(JSON.parse(options.body)); return { ok: true }; },
    document: {
      addEventListener: (_name, fn) => { onReady = fn; },
      getElementById: (id) => (elements[id] ||= element()),
      createElement: () => Object.assign(element(), { querySelector: () => element() })
    },
    chrome: {
      storage: { local: { get: (_keys, callback) => callback({}), set() {} } },
      tabs: {
        query: async () => [{ id: 1, title: "Demo 1 - Portal", url: "https://portal.example/ver/demo-1" }],
        sendMessage: async () => ({ title: "Demo - Ep 1" })
      },
      runtime: { sendMessage: (_message, callback) => callback({ mediaList: [media] }) }
    }
  });
  vm.runInContext(read("popup.js"), context);
  await onReady();
  await elements["btn-send-manual"].handlers.click();
  await settle();
  assert.deepEqual(posts, [{
    page_title: "Demo - Ep 1", page_url: PLAYER, stream_url: media.url,
    protocol: "hls", resolution: "1080p", bytes: 5
  }]);
});

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="ja",URI="index-a1.m3u8?t=2"
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="a"
index-v1.m3u8?t=2
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframes.m3u8"`;
const text = (body) => (url) => ({ ok: true, url, headers: { get: () => null }, text: async () => (url.includes("master") ? body : "#EXTM3U") });

test("a split stream offers only the complete video, never a loose track", async () => {
  const base = "https://cdn.example/hls/abc/";
  for (const order of [["master", "index-v1", "index-a1"], ["index-a1", "index-v1", "master"]]) {
    const app = startBackground({ onFetch: text(MASTER) });
    for (const name of order) app.request(`${base}${name}.m3u8?t=1`);
    app.request(`${base}init-a1.mp4`);
    app.request(`${base}init-v1.mp4`);
    app.request(`${base}seg-1-v1.mp4`);
    await settle();
    app.request(`${base}index-v1.m3u8?t=3`);
    await settle();
    const list = await app.media();
    assert.deepEqual(list.map((item) => item.url), [`${base}master.m3u8?t=1`], order.join());
    assert.equal(list[0].resolution, "1080p");
    assert.equal(app.sent.at(-1).media.url, `${base}master.m3u8?t=1`);
  }
});

test("a playlist proxy that only changes its parameters does not hide itself", async () => {
  const app = startBackground({
    onFetch: (url) => ({ ok: true, url, headers: { get: () => null }, text: async () => (
      url.endsWith("id=1") ? "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n/hls.m3u8?id=2" : "#EXTM3U"
    ) })
  });
  app.request("https://cdn.example/hls.m3u8?id=1");
  await settle();
  app.request("https://cdn.example/hls.m3u8?id=2");
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.url), ["https://cdn.example/hls.m3u8?id=1"]);
});

test("a redirected video appears once, with its final address", async () => {
  const app = startBackground();
  const first = "https://vidcache.example/play/a/video.mp4";
  const last = "https://s1.vidcache.example/play/a/video.mp4";
  app.request(first, { type: "media" });
  await settle();
  app.redirect(first, last);
  app.request(last, { type: "media" });
  app.headers(last, { "content-type": "video/mp4", "content-length": "80000000" });
  await settle();
  app.message({ type: "DOM_VIDEO_SRC_FOUND", url: first, frameUrl: PLAYER });
  await settle();
  const list = await app.media();
  assert.deepEqual(list.map((item) => [item.url, item.bytes]), [[last, 80000000]]);
});

test("a video that starts at an unrecognizable address is not duplicated", async () => {
  const app = startBackground();
  const first = "https://files.example/nodes/9f8a";
  const last = "https://files.example/nodes/9f8a?download=1";
  app.redirect(first, last);
  app.message({ type: "DOM_VIDEO_SRC_FOUND", url: first, frameUrl: PLAYER },
    { tab: { id: 1, url: PLAYER }, frameId: 2, documentId: "doc-1" });
  await settle();
  app.headers(last, { "content-type": "video/mp4", "content-length": "49000000" });
  await settle();
  assert.deepEqual((await app.media()).map((item) => [item.url, item.bytes]), [[last, 49000000]]);
});

test("changing server drops the video of the player that is gone", async () => {
  const app = startBackground();
  const old = "https://cdn.example/default.m3u8";
  const chosen = "https://files.example/ep1.mp4";
  app.request(old);
  await settle();

  app.documents.delete("doc-1");
  app.documents.set("doc-2", true);
  app.request(chosen, { type: "media", documentId: "doc-2" });
  await settle();
  assert.equal(app.sent.at(-1).media.url, chosen);
  assert.deepEqual((await app.media()).map((item) => item.url), [chosen]);

  // Al volver al primero, se detecta otra vez.
  app.documents.delete("doc-2");
  app.documents.set("doc-3", true);
  app.request(old, { documentId: "doc-3" });
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.url), [old]);
});

test("the page is told when no player is left", async () => {
  const app = startBackground();
  app.request("https://cdn.example/default.m3u8");
  await settle();
  app.documents.clear();
  app.message({ type: "AURION_REFRESH_MEDIA" });
  await settle();
  assert.equal(app.sent.at(-1).media, null);
  assert.deepEqual(app.sent.at(-1).mediaList, []);
});

test("a player opened before the extension was reloaded is kept", async () => {
  const app = startBackground();
  app.documents.set("doc-1", "sin-script");
  app.request("https://cdn.example/default.m3u8");
  await settle();
  assert.equal((await app.media()).length, 1);
});

test("a hidden player goes after the one being watched", async () => {
  const app = startBackground();
  app.request("https://cdn.example/default.m3u8");
  await settle();
  app.documents.set("doc-1", false);
  app.documents.set("doc-2", true);
  app.request("https://files.example/ep1.mp4", { type: "media", documentId: "doc-2" });
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.url), [
    "https://files.example/ep1.mp4", "https://cdn.example/default.m3u8"
  ]);
});

test("an HLS list named .txt is HLS even when it cannot be read", async () => {
  const app = startBackground({ onFetch: (url) => ({ ok: false, url, headers: { get: () => null } }) });
  app.request("https://cdn.example/hls/master.txt");
  await settle();
  const [item] = await app.media();
  assert.equal(item.protocol, "hls");
  assert.equal(item.source, "HLS STREAM");
});

test("MEGA is accepted only from its own player", async () => {
  const app = startBackground();
  const url = "https://mega.nz/embed/abc#key";
  const tab = { id: 1, url: "https://portal.example/ver/demo-1" };
  app.message({ type: "MEGA_EMBED_FOUND", url, resolution: "720p" }, { tab, frameId: 3, url: "https://malo.example/", documentId: "doc-1" });
  await settle();
  assert.deepEqual(await app.media(), []);
  app.message({ type: "MEGA_EMBED_FOUND", url, resolution: "720p" }, { tab, frameId: 3, url: "https://mega.nz/embed/abc", documentId: "doc-1" });
  await settle();
  const [item] = await app.media();
  assert.deepEqual([item.source, item.url, item.resolution], ["MEGA", url, "720p"]);
});

function cleanTitle(address, title, heading = "") {
  const listeners = [];
  const chrome = {
    runtime: { sendMessage: async () => {}, onMessage: { addListener: (fn) => listeners.push(fn) } },
    storage: { local: { get: (_keys, callback) => callback({}) }, onChanged: { addListener() {} } }
  };
  const window = { location: new URL(address), addEventListener() {}, innerWidth: 1000, innerHeight: 700 };
  window.top = window;
  const context = vm.createContext({
    chrome, window, URL, setInterval() {}, setTimeout() {}, clearTimeout() {},
    performance: { getEntriesByType: () => [] },
    PerformanceObserver: class { observe() {} },
    document: {
      title,
      querySelectorAll: (selector) => (selector === "h1" && heading ? [{ textContent: heading }] : []),
      getElementById: () => null, addEventListener() {} }
  });
  vm.runInContext(read("content.js"), context);
  let result;
  listeners.forEach((fn) => fn({ type: "AURION_CLEAN_TITLE" }, {}, (reply) => { result = reply.title; }));
  return result;
}

test("the page title gives a clean series name with its episode", () => {
  const cases = [
    ["https://jkanime.net/death-note/1/", "Death Note 1 Sub Español Online gratis — JkAnime", "Death Note - Ep 1"],
    ["https://jkanime.net/chitose-kun-wa-ramune-bin-no-naka-part-2/11/", "Chitose-kun wa Ramune Bin no Naka Part 2 11 Sub Español Online gratis — JkAnime", "Chitose-kun wa Ramune Bin no Naka Part 2 - Ep 11"],
    ["https://jkanime.net/kikansha-2nd-season/12/", "Kikansha 2nd Season 12 Sub Español Online gratis — JkAnime", "Kikansha 2nd Season - Ep 12"],
    ["https://monoschinos.st/ver/death-note-episodio-1", "Death Note Episodio 1 Sub Español - MonosChinos", "Death Note - Ep 1"],
    ["https://veranime.ninja/ver/kikansha-no-mahou-s2-episodio-12/", "Kikansha no Mahou S2 Episodio 12 Online Sub Español", "Kikansha No Mahou Season 2 - Ep 12"]
  ];
  for (const [address, title, expected] of cases) assert.equal(cleanTitle(address, title), expected);
});

test("every episode of a series gets the name shown on the page, whatever its address says", () => {
  const cases = [
    ["https://veranime.ninja/ver/koori-no-jouheki-episodio-1/", "Koori no Jouheki: 1x1", "Koori no Jouheki - Ep 1"],
    ["https://veranime.ninja/ver/rompiendo-el-hielo-episodio-2/", "Koori no Jouheki: 1x2", "Koori no Jouheki - Ep 2"],
    ["https://veranime.ninja/ver/koori-no-jouhek-episodio-7/", "Koori no Jouheki: 1x7", "Koori no Jouheki - Ep 7"],
    ["https://veranime.ninja/ver/koori-no-jouheki-s2-episodio-1/", "Koori no Jouheki: 2x1", "Koori no Jouheki Season 2 - Ep 1"],
    ["https://veranime.ninja/ver/ojisan-episodio-9-2/", "Ojisan wa Kawaii Mono ga Osuki.: 1x9", "Ojisan wa Kawaii Mono ga Osuki. - Ep 9"],
    ["https://jkanime.net/jian-wangchao-2/2/", "Episodio 2 Chino - Jian Wangchao 2", "Jian Wangchao 2 - Ep 2"],
    ["https://jkanime.net/demons-crest/6/", "Episodio 6 - Demons' Crest", "Demons' Crest - Ep 6"],
    ["https://monoschinos.st/ver/tantei-temporada-2-episodio-12", "Ver Tantei wa Mou Temporada 2 - 12", "Tantei wa Mou Temporada 2 - Ep 12"],
    ["https://tioanime.com/ver/kikansha-2nd-season-12", "Kikansha 2nd Season 12", "Kikansha 2nd Season - Ep 12"],
    ["https://tioanime.com/ver/mob-psycho-100-5", "Mob Psycho 100 5", "Mob Psycho 100 - Ep 5"]
  ];
  for (const [address, heading, expected] of cases) assert.equal(cleanTitle(address, "", heading), expected);
});

test("a heading that is not an episode does not replace the other sources", () => {
  assert.equal(cleanTitle("https://portal.example/ver/demo-3", "Demo 3 - Portal", "Bienvenido a Portal 2"), "Demo - Ep 3");
});

function createBarPage() {
  const page = {};
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { page.fromExtension = fn; } },
      sendMessage: () => Promise.resolve({})
    },
    storage: { local: { get: (_keys, callback) => callback({}) }, onChanged: { addListener() {} } }
  };
  const window = {
    location: new URL("https://portal.example/ver/demo-1"), innerWidth: 1000, innerHeight: 700,
    addEventListener: (type, fn) => { if (type === "message") page.fromFrame = fn; }
  };
  window.top = window;
  vm.runInContext(read("content.js"), vm.createContext({
    chrome, window, URL, setInterval() {}, setTimeout() {}, clearTimeout() {},
    performance: { getEntriesByType: () => [] },
    PerformanceObserver: class { observe() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    AurionPlayerBar: { create: () => ({ render: (view) => { page.shown = view.media.resolution; }, show() {}, hide() {}, place() {} }) },
    document: { title: "Demo", body: {}, documentElement: {}, querySelectorAll: () => [], getElementById: () => null, addEventListener() {} }
  }));
  page.detect = (media) => page.fromExtension({ type: "AURION_MEDIA_DETECTED", media: { ...media } }, {}, () => {});
  page.watching = (src, resolution) => page.fromFrame({
    source: {}, origin: "https://player.example",
    data: { aurionType: "NATIVE_RES_DETECTED", resolution, src, frameUrl: "https://player.example/e/1" }
  });
  return page;
}

test("the bar shows the quality of the file being watched, not the one its address suggests", () => {
  const page = createBarPage();
  const file = "https://cdn.example/1080/video.mp4";
  page.detect({ url: file, protocol: "http", resolution: "1080p" });
  page.watching("https://ads.example/spot.mp4", "360p");
  assert.equal(page.shown, "1080p");
  page.watching(file, "720p");
  assert.equal(page.shown, "720p");
});

test("a list with several qualities keeps the best one while a lower one is playing", () => {
  const page = createBarPage();
  page.detect({ url: "https://cdn.example/master.m3u8", protocol: "hls", resolution: "1080p" });
  page.watching("blob:https://player.example/1", "480p");
  assert.equal(page.shown, "1080p");
});

const greetings = (app) => app.fetches.filter((item) => item.url.endsWith("/api/hello")).map((item) => JSON.parse(item.options.body));
const aurionWith = (latest) => (url) => (url.endsWith("/api/hello")
  ? { ok: true, status: 200, json: async () => ({ status: "ok", extension_version: latest }) } : undefined);

test("the extension tells Aurion which browser it lives in", async () => {
  const cases = [
    [["Brave", "Chromium"], "Chrome/143", "brave"],
    [["Google Chrome", "Chromium"], "Chrome/143", "chrome"],
    [["Microsoft Edge", "Chromium"], "Chrome/143 Edg/143", "edge"],
    [["Opera GX", "Chromium"], "Chrome/143 OPR/120", "operagx"],
    [["Opera", "Chromium"], "Chrome/143 OPR/120", "opera"],
    [["Chromium"], "Chrome/143", "chromium"]
  ];
  for (const [brands, agent, browser] of cases) {
    const app = startBackground({ version: "3.4.0", brands, agent, onFetch: aurionWith("3.4.0") });
    await settle();
    assert.deepEqual(greetings(app), [{ browser, version: "3.4.0", is_new: false }]);
    assert.equal(app.reloads.count, 0);
  }
});

test("a fresh install greets at once and browsing does not repeat it every time", async () => {
  const app = startBackground({ version: "3.4.0", session: { aurionHelloAt: Date.now() }, onFetch: aurionWith("3.4.0") });
  await settle();
  assert.equal(greetings(app).length, 0);
  app.listeners.updated.forEach((fn) => fn(1, { status: "complete" }, { url: "https://portal.example/" }));
  await settle();
  assert.equal(greetings(app).length, 0);
  app.listeners.installed.forEach((fn) => fn({ reason: "install" }));
  await settle();
  assert.deepEqual(greetings(app).map((item) => item.is_new), [true]);
});

test("a newer version in Aurion's folder is loaded once, and never with a video waiting", async () => {
  const local = {};
  const app = startBackground({ version: "3.4.0", local, onFetch: aurionWith("3.5.0") });
  await settle();
  assert.equal(app.reloads.count, 1);

  const again = startBackground({ version: "3.4.0", local, onFetch: aurionWith("3.5.0") });
  await settle();
  assert.equal(again.reloads.count, 0);

  const busy = startBackground({
    version: "3.4.0", session: { "media:1": { media: [{ url: "https://cdn.example/a.mp4" }] } }, onFetch: aurionWith("3.5.0")
  });
  await settle();
  assert.equal(busy.reloads.count, 0);
});

test("a closed Aurion does not break the extension", async () => {
  const app = startBackground({ version: "3.4.0", onFetch: (url) => { if (url.endsWith("/api/hello")) throw new Error("cerrado"); } });
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.equal((await app.media()).length, 1);
});
