const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION_DIR = path.join(__dirname, "../extension");
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const PLAYER = "https://player.example";
const EPISODE = "#EXTM3U\n#EXTINF:1440,\nseg-1.ts\n#EXT-X-ENDLIST";
const read = (name) => fs.readFileSync(path.join(EXTENSION_DIR, name), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
// Los objetos creados dentro de vm tienen otro prototipo: se comparan como datos.
const plain = (value) => JSON.parse(JSON.stringify(value));

function startBackground({ session = {}, local = {}, version = null, codeVersion = version, agent = "", brands = [], cookies = [], syncCookies = false, onFetch, onNative,
  tabs = [{ id: 1, url: "https://portal.example/ver/demo-1" }], customHosts = ["portal.example"], frames = [] } = {}) {
  const listeners = {};
  const filters = {};
  const event = (name) => ({
    addListener: (fn, filter) => { (listeners[name] ||= []).push(fn); (filters[name] ||= new Map()).set(fn, filter); },
    removeListener: (fn) => { listeners[name] = (listeners[name] || []).filter((known) => known !== fn); }
  });
  const injected = [];
  const menus = [];
  const tabReloads = [];
  local.customHosts ??= customHosts;
  const rules = new Map();
  const sent = [];
  const reloads = { count: 0 };
  const natives = [];
  const fetches = [];
  // Documentos de la página: true si se ven, false si están ocultos. Los que faltan ya no existen.
  const documents = new Map([["doc-1", true]]);

  const chrome = {
    webRequest: { onBeforeRequest: event("request"), onHeadersReceived: event("headers"), onBeforeRedirect: event("redirect"), onSendHeaders: event("sending") },
    runtime: { getURL: (file) => `chrome-extension://aurion/${file}`, id: EXTENSION_ID, onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed"),
      getManifest: () => { if (!version) throw new Error("sin saludo"); return { version }; },
      reload: () => { reloads.count += 1; },
      sendMessage: async (message) => { sent.push(plain(message)); },
      sendNativeMessage: async (host, message) => {
        natives.push([host, plain(message)]);
        if (!onNative) throw new Error("Specified native messaging host not found.");
        return onNative();
      } },
    tabs: {
      TAB_ID_NONE: -1,
      onUpdated: event("updated"),
      onRemoved: event("removed"),
      get: async () => ({ url: "https://portal.example/ver/demo-1" }),
      query: async ({ url } = {}) => structuredClone(url ? tabs.filter((tab) => tab.url.startsWith(url.replace("*", ""))) : tabs),
      reload: async (tabId) => { tabReloads.push(tabId); },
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
    webNavigation: { getFrame: async ({ frameId }) => ({ url: `${PLAYER}/e/${frameId}` }), getAllFrames: async () => frames, onBeforeNavigate: event("navigate"), onCommitted: event("committed") },
    contextMenus: { onClicked: event("menu"), removeAll: async () => { menus.length = 0; }, create: (menu) => menus.push(menu) },
    alarms: { create() {}, clear() {}, onAlarm: event("alarm") },
    scripting: {
      executeScript: async ({ target, files, world }) => {
        if (target.allFrames) return [{ frameId: 0, documentId: "top", result: false }];
        if (files) { injected.push(`${target.tabId}/${target.documentIds?.[0] || "page"}: ${files.join(" ")}${world ? " " + world : ""}`); return []; }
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
      || { ok: true, url: String(url), headers: { get: () => null }, text: async () => EPISODE };
  };

  const context = vm.createContext({
    navigator: { userAgent: agent, userAgentData: { brands: brands.map((brand) => ({ brand })) } },
    chrome, fetch: fetchStub, URL, AbortController, AbortSignal, atob, setTimeout, clearTimeout, TextEncoder, TextDecoder, console
  });
  context.importScripts = (...names) => names.forEach((name) => vm.runInContext(read(name), context));
  vm.runInContext(read("worker.js").replace(/(CODE_VERSION = )'[^']+'/, `$1'${codeVersion}'`)
    .replace(/(OPENING_RETRY_MS = )\d+/, (_all, name) => `${name}5`), context);

  const request = (url, extra = {}) => (listeners.request || []).forEach((fn) => fn({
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
  const navigate = async (url, extra = {}) => {
    const details = { tabId: 1, frameId: 0, documentId: "top", url, ...extra };
    const matches = (fn) => filters.navigate.get(fn).url.some(({ hostContains = "", hostSuffix = "" }) => {
      const { hostname } = new URL(url);
      return hostname.includes(hostContains) && hostname.endsWith(hostSuffix);
    });
    [...(listeners.navigate || [])].filter(matches).forEach((fn) => fn(details));
    await settle();
    [...(listeners.committed || [])].forEach((fn) => fn(details));
    await settle();
  };
  const ask = (data, sender = { url: "chrome-extension://aurion/popup.html" }) => new Promise((resolve) => { listeners.message[0](data, sender, resolve); });
  return { listeners, filters, documents, redirect, message, request, headers, media, session, rules, sent, fetches, reloads,
    injected, menus, tabReloads, navigate, ask, tabs, local, natives };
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

async function openPopup({ url = "https://jkanime.net/demo/1/", local = {}, mediaList = [], isAurionOpen = true } = {}) {
  const posts = [];
  const messages = [];
  const opening = new Set();
  const elements = {};
  const element = (tag = "") => ({
    tag, handlers: {}, attributes: {}, children: [], textContent: "", hidden: false,
    addEventListener(name, fn) { this.handlers[name] = fn; },
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; }
  });
  let onReady;
  const context = vm.createContext({
    URL, window: { close() {} },
    document: { addEventListener: (_name, fn) => { onReady = fn; }, getElementById: (id) => (elements[id] ||= element()), createElement: element },
    chrome: {
      storage: { local: { get: async () => local, set() {} } },
      tabs: { query: async () => [{ id: 1, title: "Demo 1 - Portal", url }], sendMessage: async () => ({ title: "Demo - Ep 1" }) },
      runtime: {
        onMessage: { addListener: (fn) => opening.add(fn), removeListener: (fn) => opening.delete(fn) },
        sendMessage: async (message) => {
          messages.push(plain(message));
          if (message.type === "GET_MEDIA_INFO") return { mediaList };
          if (message.type === "AURION_ENQUEUE") posts.push(plain(message.payload));
          if (!isAurionOpen) opening.forEach((fn) => fn({ type: "AURION_OPENING" }));
          return isAurionOpen ? { ok: true } : { ok: false, offline: true };
        }
      }
    }
  });
  ["sites.js", "player_bar.js", "popup.js"].forEach((name) => vm.runInContext(read(name), context));
  await onReady();
  return { elements, posts, messages, opening };
}

test("the popup sends the stream type and the player address", async () => {
  const media = { url: "https://cdn.example/play/9f8a", protocol: "hls", resolution: "1080p", bytes: 5, pageUrl: PLAYER, playerUrl: `${PLAYER}/e/abc`, language: "es-ES,es;q=0.6", source: "HLS STREAM" };
  const { elements, posts } = await openPopup({ mediaList: [media] });
  const [label, button] = elements["detected-streams-list"].children[0].children;
  assert.equal(label.textContent, "1080p, unos 1 MB");
  await button.handlers.click();
  assert.equal(button.textContent, "Enviado");
  assert.deepEqual(posts, [{
    page_title: "Demo - Ep 1", page_url: PLAYER, stream_url: media.url,
    protocol: "hls", resolution: "1080p", bytes: 5, player_url: `${PLAYER}/e/abc`, accept_language: "es-ES,es;q=0.6", players: []
  }]);

  const closed = await openPopup({ mediaList: [media], isAurionOpen: false });
  const retry = closed.elements["detected-streams-list"].children[0].children[1];
  await retry.handlers.click();
  assert.deepEqual([retry.textContent, retry.disabled], ["Abre Aurion", false]);
  assert.equal(closed.opening.size, 0);
});

test("the popup turns a site on or off and never offers it on browser pages", async () => {
  const anime = await openPopup();
  assert.equal(anime.elements["btn-toggle-site"].attributes["aria-checked"], "true");
  assert.equal(anime.elements["btn-use-site"].hidden, true);
  await anime.elements["btn-toggle-site"].handlers.click();
  assert.deepEqual(anime.messages.at(-1), { type: "AURION_SET_SITE", host: "jkanime.net", isOn: false, tabId: 1 });

  const other = await openPopup({ url: "https://www.noticias.example/video" });
  assert.equal(other.elements["btn-use-site"].hidden, false);
  assert.equal(other.elements["btn-toggle-site"].hidden, true);
  assert.equal(other.elements.videos.hidden, true);
  await other.elements["btn-use-site"].handlers.click();
  assert.deepEqual(other.messages, [{ type: "AURION_SET_SITE", host: "noticias.example", isOn: true, tabId: 1 }]);

  const internal = await openPopup({ url: "brave://extensions/" });
  assert.equal(internal.elements["btn-use-site"].hidden, true);
  assert.equal(internal.elements["btn-toggle-site"].hidden, true);
});

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="ja",URI="index-a1.m3u8?t=2"
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="a"
index-v1.m3u8?t=2
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframes.m3u8"`;
const text = (body) => (url) => ({ ok: true, url, headers: { get: () => null }, text: async () => (url.includes("master") ? body : EPISODE) });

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
      url.endsWith("id=1") ? "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n/hls.m3u8?id=2" : EPISODE
    ) })
  });
  app.request("https://cdn.example/hls.m3u8?id=1");
  await settle();
  app.request("https://cdn.example/hls.m3u8?id=2");
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.url), ["https://cdn.example/hls.m3u8?id=1"]);
});

const answer = (body, type = null, status = 200) => (url) => ({
  ok: status < 400, status, url, headers: { get: (name) => (name === "content-type" ? type : null) }, text: async () => body
});
const list = (seconds) => `#EXTM3U\n#EXTINF:${seconds},\nseg-1.ts\n#EXT-X-ENDLIST`;

test("only real episodes are offered: nothing empty, no ads and no loose audio", async () => {
  const quality = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nindex-v1.m3u8';
  const byAddress = (variant) => (url) => answer(url.includes("master") ? quality : variant)(url);
  const cases = [
    ["vacía", answer("#EXTM3U\n#EXT-X-ENDLIST"), 0],
    ["una página", answer("<html>No encontrado</html>"), 0],
    ["un anuncio", answer(list(30)), 0],
    ["solo audio", answer('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=90000,CODECS="mp4a.40.2"\na.m3u8'), 0],
    ["calidades de un anuncio", byAddress(list(20)), 0],
    ["calidades vacías", byAddress("#EXTM3U"), 0],
    ["un corto de tres minutos", answer(list(180)), 1],
    ["un episodio", byAddress(list(1440)), 1],
    ["no se deja mirar", answer("", null, 403), 1]
  ];
  for (const [name, onFetch, expected] of cases) {
    const app = startBackground({ onFetch });
    app.request("https://cdn.example/hls/master.m3u8");
    await settle();
    assert.equal((await app.media()).length, expected, name);
  }
});

test("the announced size follows the real length", async () => {
  const quality = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1610469,AVERAGE-BANDWIDTH=1000000,RESOLUTION=1280x720\nindex-v1.m3u8';
  const app = startBackground({ onFetch: (url) => answer(url.includes("master") ? quality : list(420))(url) });
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.equal((await app.media())[0].bytes, 1000000 * 420 / 8);
});

test("a direct file that is tiny, short or not a video disappears", async () => {
  const url = "https://cdn.example/v/spot.mp4";
  const tiny = startBackground();
  tiny.request(url, { type: "media" });
  await settle();
  assert.equal((await tiny.media()).length, 1);
  tiny.headers(url, { "content-type": "video/mp4", "content-range": "bytes 0-99/900000" });
  await settle();
  assert.equal((await tiny.media()).length, 0);
  assert.equal(tiny.sent.at(-1).media, null);
  tiny.request(url, { type: "media" });
  await settle();
  assert.equal((await tiny.media()).length, 0);

  const short = startBackground();
  const frame = { tab: { id: 1, url: "https://portal.example/ver/demo-1" }, frameId: 2, url: `${PLAYER}/e/1`, documentId: "doc-1" };
  short.message({ type: "DOM_VIDEO_SRC_FOUND", url, frameUrl: frame.url, seconds: 0 }, frame);
  await settle();
  assert.equal((await short.media()).length, 1);
  short.message({ type: "DOM_VIDEO_SRC_FOUND", url, frameUrl: frame.url, seconds: 15 }, frame);
  assert.equal((await short.media()).length, 0);

  const page = startBackground({ onFetch: answer("", "text/html; charset=utf-8") });
  page.request(url, { type: "media" });
  await settle();
  assert.equal((await page.media()).length, 0);
});

test("the languages the browser declares travel with the video", async () => {
  const app = startBackground();
  const url = "https://cdn.example/hls/master.m3u8";
  app.request(url);
  app.listeners.sending.forEach((fn) => fn({ url, tabId: 1, frameId: 2, requestHeaders: [{ name: "Accept-Language", value: "es-ES,es;q=0.6" }] }));
  await settle();
  assert.equal((await app.media())[0].language, "es-ES,es;q=0.6");
  const [rule] = app.fetches.find((call) => call.url === url).rules;
  assert.deepEqual(rule.action.requestHeaders.at(-1), { header: "accept-language", operation: "set", value: "es-ES,es;q=0.6" });
});

test("a chunk of unknown total is not taken for the whole file", async () => {
  const app = startBackground();
  const url = "https://cdn.example/v/ep.mp4";
  app.request(url, { type: "media" });
  app.headers(url, { "content-type": "video/mp4", "content-length": "3000000", "content-range": "bytes 0-2999999/*" });
  await settle();
  assert.deepEqual((await app.media()).map((item) => item.bytes), [0]);
});

test("each video remembers its player, and an empty one is never delivered", async () => {
  const url = "https://cdn.example/hls/master.m3u8";
  let body = "";
  const app = startBackground({ onFetch: (address) => (address.includes("6800") ? undefined : answer(body, null, body ? 200 : 403)(address)) });
  app.request(url);
  await settle();
  const [item] = await app.media();
  assert.equal(item.playerUrl, `${PLAYER}/e/2`);

  const send = (payload) => app.ask({ type: "AURION_ENQUEUE", payload: { page_url: PLAYER, protocol: "hls", ...payload } });
  const delivered = () => app.fetches.filter((call) => call.url.endsWith("/api/enqueue")).length;
  assert.equal((await send({ stream_url: "" })).isEmpty, true);
  body = "#EXTM3U";
  assert.equal((await send({ stream_url: url })).isEmpty, true);
  assert.equal(delivered(), 0);
  body = list(1400);
  assert.equal((await send({ stream_url: url })).ok, true);
  assert.equal(delivered(), 1);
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
    chrome, window, URL, setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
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

test("AnimeAV1 names the series only in the tab", () => {
  assert.equal(cleanTitle("https://animeav1.com/media/demons-crest/9", "Demons' Crest Episodio 9 Sub Español Online en HD - AnimeAV1", "Episodio 9"), "Demons' Crest - Ep 9");
  assert.equal(cleanTitle("https://animeav1.com/media/one-piece/1100", "One Piece Episodio 1100 Sub Español Online en HD - AnimeAV1", "Episodio 1100"), "One Piece - Ep 1100");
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
    chrome, window, URL, setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
    MutationObserver: class { observe() {} disconnect() {} },
    AurionPlayerBar: { create: () => ({ render: (view) => { page.shown = view.media.resolution; }, show() {}, hide() {}, place() {} }) },
    document: { title: "Demo", body: {}, documentElement: {}, querySelectorAll: () => [], getElementById: () => null, addEventListener() {} }
  }));
  page.goTo = (address) => { window.location = new URL(address); };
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

test("a quality seen before its video is announced is kept, unless it was another player", () => {
  const page = createBarPage();
  page.watching("blob:https://player.example/1", "1080p");
  page.detect({ url: "https://cdn.example/a.m3u8", protocol: "hls", resolution: "Auto", pageUrl: "https://otro.example" });
  assert.equal(page.shown, "Auto");
  page.detect({ url: "https://cdn.example/b.m3u8", protocol: "hls", resolution: "Auto", pageUrl: "https://player.example" });
  assert.equal(page.shown, "1080p");
  // El mismo vídeo se vuelve a anunciar al conocerse su tamaño.
  page.detect({ url: "https://cdn.example/b.m3u8", protocol: "hls", resolution: "Auto", bytes: 9, pageUrl: "https://portal.example/ver/demo-1" });
  assert.equal(page.shown, "1080p");
});

test("a list with several qualities keeps the best one while a lower one is playing", () => {
  const page = createBarPage();
  page.detect({ url: "https://cdn.example/master.m3u8", protocol: "hls", resolution: "1080p" });
  page.watching("blob:https://player.example/1", "480p");
  assert.equal(page.shown, "1080p");
});

test("the bar only appears on episodes and films, not on listings", () => {
  const film = { url: "https://cdn.example/a.m3u8", protocol: "hls", resolution: "720p" };
  const shows = (address) => {
    const page = createBarPage();
    page.goTo(address);
    page.detect(film);
    return Boolean(page.shown);
  };
  for (const address of ["https://jkanime.net/death-note/1/", "https://jkanime.net/kimi-no-suizou/pelicula/", "https://animeflv.net/ver/demo-1",
    "https://portal.example/pelicula/kimi-no-suizou", "https://portal.example/?ep=123", "https://portal.example/#/ver/demo"]) assert.equal(shows(address), true, address);
  for (const address of ["https://animeflv.net/", "https://animeflv.net/?s=demo", "https://jkanime.net/directorio/", "https://jkanime.net/buscar/demo/",
    "https://portal.example/peliculas/page/2", "https://portal.example/genero/accion"]) assert.equal(shows(address), false, address);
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
  await app.navigate("https://portal.example/ver/demo-2");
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

test("code left over from the previous version reloads itself once", async () => {
  const local = {};
  const stale = { version: "4.2.0", codeVersion: "4.1.1", local, onFetch: aurionWith("4.2.0") };
  const app = startBackground(stale);
  await settle();
  assert.equal(app.reloads.count, 1);
  assert.equal(greetings(app).length, 0);

  const again = startBackground(stale);
  await settle();
  assert.equal(again.reloads.count, 0);
  assert.equal(greetings(again).length, 1);
});

test("the background code carries the version of the manifest", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(read(manifest.background.service_worker).match(/CODE_VERSION = '([^']+)'/)[1], manifest.version);
});

test("a closed Aurion does not break the extension", async () => {
  const app = startBackground({ version: "3.4.0", onFetch: (url) => { if (url.endsWith("/api/hello")) throw new Error("cerrado"); } });
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.equal((await app.media()).length, 1);
});

// ---------------------------------------------------------------- solo en las webs de anime

const WATCHED = ["request", "redirect", "headers", "committed", "updated", "removed"];
const watched = (app) => WATCHED.filter((name) => app.listeners[name]?.length);

function loadSites() {
  const context = vm.createContext({ URL });
  vm.runInContext(read("sites.js"), context);
  return context.AurionSites;
}

test("only anime sites count, whatever their domain is this month", () => {
  const { isSiteUrl } = loadSites();
  const yes = ["https://animeav1.com/media/one-piece/1100", "https://www3.animeflv.net/ver/x-1", "https://animeflv.net/", "https://animeflv.or.at/anime/x/", "https://jkanime.net/x/1/", "https://monoschinos2.com/ver/x",
    "https://monoschinos.st/", "https://tioanime.com/ver/x-1", "https://veranime.ninja/ver/x/"];
  const no = ["https://www.youtube.com/watch?v=1", "https://www.twitch.tv/x", "https://x.com/i/status/1", "https://myanimelist.net/anime/1",
    "https://animeflv.malo.example/", "https://otra.or.at/", "https://noesjkanime.net/", "https://example.com/?u=jkanime.net", "chrome://extensions", "file:///C:/jkanime.net/a.html", ""];
  yes.forEach((url) => assert.equal(isSiteUrl(url), true, url));
  no.forEach((url) => assert.equal(isSiteUrl(url), false, url));
  assert.equal(isSiteUrl("https://www4.animeflv.net/ver/x", { disabledHosts: ["www3.animeflv.net"] }), false);
  assert.equal(isSiteUrl("https://ver.mianime.example/x", { customHosts: ["mianime.example"] }), true);
  assert.equal(isSiteUrl("https://nomianime.example/x", { customHosts: ["mianime.example"] }), false);
});

test("every site bubble of the app with downloads is covered by the extension", () => {
  const app = fs.readFileSync(path.join(__dirname, "../frontend/js/app.js"), "utf8");
  const urls = [...app.matchAll(/\{ id: '(\w+)', title: '[^']+', url: '([^']+)'/g)].filter(([, id]) => !["CR", "JW"].includes(id));
  assert.ok(urls.length >= 5);
  const { isSiteUrl } = loadSites();
  urls.forEach(([, , url]) => assert.equal(isSiteUrl(url), true, url));
});

test("with no anime site open the extension listens to nothing and touches no page", async () => {
  const app = startBackground({ customHosts: [], tabs: [{ id: 1, url: "https://www.youtube.com/watch?v=1" }, { id: 2, url: "https://news.example/" }] });
  assert.deepEqual(watched(app), WATCHED); // mientras no sabe qué pestañas hay, no puede perder avisos
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.deepEqual(watched(app), []);
  assert.deepEqual(await app.media(), []);
  await app.navigate("https://www.twitch.tv/directo");
  assert.deepEqual(app.injected, []);
  assert.deepEqual(app.sent, []);
});

test("opening an episode starts it and leaving the site stops it", async () => {
  const app = startBackground({ customHosts: [], tabs: [{ id: 1, url: "https://news.example/" }] });
  await settle();
  await app.navigate("https://jkanime.net/demo/1/");
  assert.deepEqual(watched(app), WATCHED);
  assert.deepEqual(app.injected, ["1/top: page_network_observer.js MAIN", "1/top: guard.js players.js frame.js player_bar.js series.js series_sites.js series_page.js content.js"]);

  app.injected.length = 0;
  for (const fn of app.listeners.committed) {
    fn({ tabId: 1, frameId: 7, documentId: "player", url: "https://player.example/e/1" });
    fn({ tabId: 2, frameId: 7, documentId: "ajeno", url: "https://player.example/e/1" });
  }
  await settle();
  assert.deepEqual(app.injected, ["1/player: page_network_observer.js MAIN", "1/player: frame.js"]);

  app.request("https://cdn.example/hls/master.m3u8");
  app.request("https://cdn.example/otro/master.m3u8", { tabId: 2 });
  await settle();
  assert.equal((await app.media(1)).length, 1);
  assert.deepEqual(await app.media(2), []);

  await app.navigate("https://news.example/");
  assert.deepEqual(watched(app), []);
  assert.deepEqual(await app.media(1), []);
});

test("a request that wakes the extension up is not lost", async () => {
  const app = startBackground({ customHosts: [], tabs: [{ id: 1, url: "https://tioanime.com/ver/demo-1" }] });
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.equal((await app.media()).length, 1);
  assert.deepEqual(app.injected, ["1/top: page_network_observer.js MAIN", "1/top: guard.js players.js frame.js player_bar.js series.js series_sites.js series_page.js content.js"]);
});

test("a site can be added and removed from the popup", async () => {
  const tabs = [{ id: 1, url: "https://www.mianime.example/ver/1" }];
  const app = startBackground({ customHosts: [], tabs });
  await settle();
  assert.deepEqual(watched(app), []);
  assert.equal((await app.ask({ type: "AURION_SET_SITE", host: "www.mianime.example", isOn: true, tabId: 1 })).ok, true);
  assert.deepEqual(app.local.customHosts, ["mianime.example"]);
  assert.deepEqual(app.tabReloads, [1]);
  assert.deepEqual(watched(app), WATCHED);
  app.request("https://cdn.example/hls/master.m3u8");
  await settle();
  assert.equal((await app.media()).length, 1);

  await app.ask({ type: "AURION_SET_SITE", host: "mianime.example", isOn: false });
  assert.equal(app.local.customHosts.length, 0);
  assert.deepEqual(watched(app), []);
  assert.equal(app.sent.at(-1).media, null);
  assert.deepEqual(app.tabReloads, [1]);
});

test("an anime site that was turned off stays off, and comes back when asked", async () => {
  const local = { disabledHosts: ["www3.animeflv.net"] };
  const app = startBackground({ customHosts: [], local, tabs: [{ id: 1, url: "https://www3.animeflv.net/ver/demo-1" }] });
  await settle();
  await app.navigate("https://www3.animeflv.net/ver/demo-2");
  assert.deepEqual(watched(app), []);
  await app.ask({ type: "AURION_SET_SITE", host: "animeflv.net", isOn: true, tabId: 1 });
  assert.deepEqual([local.disabledHosts, local.customHosts], [[], []]);
  assert.deepEqual(watched(app), WATCHED);
});

test("a web page cannot turn sites on", async () => {
  const app = startBackground();
  await settle();
  const page = { url: "https://malo.example/", tab: { id: 1 }, frameId: 0 };
  app.listeners.message[0]({ type: "AURION_SET_SITE", host: "malo.example", isOn: true, tabId: 1 }, page, () => assert.fail("no se responde"));
  await settle();
  assert.deepEqual(app.local.customHosts, ["portal.example"]);
});

test("the YouTube session is only cleared when it was turned off", async () => {
  const cleared = (app) => app.fetches.filter((item) => item.url.endsWith("/api/clear_cookies")).length;
  const calm = startBackground({ version: "4.0.0", onFetch: aurionWith("4.0.0") });
  await settle();
  assert.equal(cleared(calm), 0);

  const local = {};
  const closed = startBackground({ local, onFetch: () => { throw new Error("cerrado"); } });
  closed.listeners.changed.forEach((fn) => fn({ youtubeCookieSyncEnabled: { newValue: false } }, "local"));
  await settle();
  const later = startBackground({ version: "4.0.0", local, onFetch: aurionWith("4.0.0") });
  await settle();
  assert.equal(cleared(later), 1);
  assert.equal(local.youtubeCookieClearPending, false);
});

// ---------------------------------------------------------------- YouTube: abrir en Aurion

test("YouTube links are read whatever their shape, and a video inside a list is the video", () => {
  const { readYoutubeLink, isSiteUrl } = loadSites();
  const video = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  for (const url of [video, `${video}&list=PL1234567890&index=2&t=30s`, "https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share"]) {
    assert.deepEqual(plain(readYoutubeLink(url)), { kind: "video", url: video, image: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg" }, url);
  }
  assert.deepEqual(plain(readYoutubeLink("https://www.youtube.com/playlist?list=PL1234567890")),
    { kind: "playlist", url: "https://www.youtube.com/playlist?list=PL1234567890" });
  for (const url of ["https://www.youtube.com/", "https://www.youtube.com/@canal", "https://www.youtube.com/watch", "https://www.youtube.com/playlist?list=WL",
    "https://www.youtube.com/watch?v=corto", "https://youtube.com.malo.example/watch?v=dQw4w9WgXcQ", "https://vimeo.com/watch?v=dQw4w9WgXcQ", "", undefined]) {
    assert.equal(readYoutubeLink(url), null, String(url));
  }
  assert.equal(isSiteUrl(video, { customHosts: ["youtube.com"] }), false);
});

test("the YouTube button and the right-click menu open the video in Aurion", async () => {
  const app = startBackground({ customHosts: [], tabs: [{ id: 4, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }] });
  await settle();
  assert.deepEqual(watched(app), [], "en YouTube no se escucha nada");
  const opened = () => app.fetches.filter((item) => item.url.endsWith("/api/open_youtube")).map((item) => JSON.parse(item.options.body).url);

  const answer = await app.ask({ type: "AURION_OPEN_YOUTUBE", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5" }, { tab: { id: 4 } });
  assert.equal(answer.ok, true);
  app.listeners.menu[0]({ linkUrl: "https://www.youtube.com/shorts/abcdefghijk", pageUrl: "https://www.youtube.com/" }, { id: 4 });
  app.listeners.menu[0]({ pageUrl: "https://www.youtube.com/playlist?list=PL1234567890" }, { id: 4 });
  await settle();
  assert.deepEqual(opened(), ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/watch?v=abcdefghijk", "https://www.youtube.com/playlist?list=PL1234567890"]);
  assert.equal((await app.ask({ type: "AURION_OPEN_YOUTUBE", url: "https://malo.example/" }, { tab: { id: 4 } })).ok, false);
  assert.equal(opened().length, 3);
});

/** Un Aurion cerrado que, al abrirlo, contesta 503 unas veces antes de poder recibir enlaces. */
function closedAurion({ canOpen = true, waits = 2 } = {}) {
  const state = { isOpen: false, waits, received: [] };
  const app = startBackground({
    onNative: () => { state.isOpen = canOpen; return { ok: canOpen }; },
    onFetch: (url, options) => {
      if (!/open_youtube|enqueue/.test(url)) return undefined;
      if (!state.isOpen) throw new TypeError("Failed to fetch");
      if (state.waits-- > 0) return { ok: false, status: 503, headers: { get: () => null } };
      state.received.push(JSON.parse(options.body));
      return undefined;
    }
  });
  return { app, state };
}

test("pressing with Aurion closed opens it once and delivers the link when it is ready", async () => {
  const video = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const youtube = closedAurion();
  const send = () => youtube.app.ask({ type: "AURION_OPEN_YOUTUBE", url: video }, { tab: { id: 4 } });
  const [first] = await Promise.all([send(), youtube.app.ask({ type: "AURION_OPEN_YOUTUBE", url: video }, { tab: { id: 5 } })]);
  assert.equal(first.ok, true);
  assert.deepEqual(youtube.app.natives, [["com.manolilloo.aurion", { open: true }]]);
  assert.deepEqual(youtube.state.received, [{ url: video }, { url: video }]);
  assert.ok(youtube.app.sent.some((message) => message.type === "AURION_OPENING"));

  const anime = closedAurion();
  const payload = { page_title: "Demo - Ep 1", stream_url: "https://cdn.example/a.m3u8" };
  assert.equal((await anime.app.ask({ type: "AURION_ENQUEUE", payload }, { tab: { id: 1 } })).ok, true);
  assert.deepEqual(anime.state.received, [payload]);
  const popup = closedAurion();
  assert.equal((await popup.app.ask({ type: "AURION_ENQUEUE", payload })).ok, true);
  assert.equal((await popup.app.ask({ type: "AURION_ENQUEUE", payload }, { url: "https://malo.example/" })).ok, false);
  assert.equal(popup.state.received.length, 1);
});

test("Aurion is never opened without a press, nor when it refuses or hangs", async () => {
  const idle = closedAurion();
  await settle();
  await idle.app.navigate("https://portal.example/ver/demo-2");
  assert.deepEqual(idle.app.natives, []);

  for (const failure of [() => ({ ok: false, status: 400, headers: { get: () => null } }), () => { throw Object.assign(new Error("tarda"), { name: "AbortError" }); }]) {
    const app = startBackground({ onNative: () => ({ ok: true }), onFetch: (url) => (url.endsWith("/api/open_youtube") ? failure() : undefined) });
    const result = await app.ask({ type: "AURION_OPEN_YOUTUBE", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }, { tab: { id: 4 } });
    assert.equal(result.ok, false);
    assert.deepEqual(app.natives, []);
  }

  const missing = closedAurion({ canOpen: false });
  const result = await missing.app.ask({ type: "AURION_OPEN_YOUTUBE", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }, { tab: { id: 4 } });
  assert.deepEqual([result.ok, result.offline], [false, true]);
});

test("a right click with Aurion closed or still old says why", async () => {
  const failing = (status) => startBackground({ onFetch: (url) => {
    if (!url.endsWith("/api/open_youtube")) return undefined;
    if (!status) throw new Error("cerrado");
    return { ok: false, status, headers: { get: () => null } };
  } });
  for (const [status, expected] of [[0, { ok: false, offline: true, isOld: false }], [404, { ok: false, offline: false, isOld: true }]]) {
    const app = failing(status);
    app.listeners.menu[0]({ linkUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }, { id: 1 });
    await settle();
    assert.deepEqual(plain(app.sent.at(-1)), { type: "AURION_YOUTUBE_RESULT", result: expected });
  }
});

test("the right-click menu follows its switch, and open YouTube tabs get the button on install", async () => {
  const local = {};
  const app = startBackground({ customHosts: [], local, tabs: [{ id: 4, url: "https://www.youtube.com/" }, { id: 5, url: "https://news.example/" }] });
  await settle();
  app.listeners.installed.forEach((fn) => fn({ reason: "update" }));
  await settle();
  assert.deepEqual(app.menus.map((menu) => menu.title), ["Abrir en Aurion", "Abrir en Aurion"]);
  assert.deepEqual(app.injected, ["4/page: sites.js youtube.js"]);
  local.youtubeEnabled = false;
  app.listeners.changed.forEach((fn) => fn({ youtubeEnabled: { newValue: false } }, "local"));
  await settle();
  assert.deepEqual(app.menus, []);
});

test("the popup on YouTube opens the video instead of offering to use the site", async () => {
  const { elements, messages } = await openPopup({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
  assert.deepEqual([elements["btn-use-site"].hidden, elements["btn-toggle-site"].hidden, elements["btn-open-youtube"].hidden], [true, true, false]);
  await elements["btn-open-youtube"].handlers.click();
  assert.equal(messages.at(-1).type, "AURION_OPEN_YOUTUBE");
  assert.equal((await openPopup({ url: "https://www.youtube.com/" })).elements["btn-open-youtube"].hidden, true);
});

test("comprueba si un reproductor sigue vivo y solo dice que no cuando lo sabe", async () => {
  const VOE = "https://voe.sx/e/f4kgb9d3ks3k", MP4 = "https://www.mp4upload.com/embed-vx1hi9qggcr9.html", MEGA = `https://mega.nz/embed/QvVFWRSC#${"K".repeat(43)}`;
  let answers = {};
  const app = startBackground({ onFetch: (url) => {
    const name = ["ok.ru", "jkanime", "voe.sx", "mp4upload", "mega.co.nz", "bysekoze.com/api/videos/g4akha9irq88/embed/details"].find((each) => url.includes(each));
    const [status, body] = answers[name] || [500, ""];
    return { ok: status < 400, status, url, headers: { get: () => null }, text: async () => body };
  } });
  const page = { tab: { id: 1, url: "https://veranime.ninja/ver/demo-1/" }, url: "https://veranime.ninja/ver/demo-1/", frameId: 0 };
  const ask = (players, sender = page) => app.ask({ type: "AURION_ALIVE", players }, sender).then(plain);
  const gone = "<title>Video removed</title>";
  const JK = "https://jkanime.net/jkplayer/um?e=cHJvWi9YNkswZzZQ";
  for (const [given, players, isAlive] of [
    [{ "voe.sx": [404, ""], mp4upload: [200, gone] }, [VOE, MP4], false],
    [{ "voe.sx": [404, ""], mp4upload: [200, "<title>Episodio</title>"] }, [VOE, MP4], true],
    [{ "voe.sx": [403, ""], mp4upload: [200, gone] }, [VOE, MP4], null],
    [{ "mega.co.nz": [200, "[-9]"] }, [MEGA], false],
    [{ "mega.co.nz": [200, "[-3]"] }, [MEGA], null],
    [{ "mega.co.nz": [200, '[{"s":9}]'] }, [MEGA], true],
    [{}, [JK], true],
    [{ "ok.ru": [200, '<div data-options="{&quot;flashvars&quot;:{}}">'] }, ["https://ok.ru/videoembed/6169809783327"], true],
    [{ "ok.ru": [200, '<div class="vp_video_stub_txt">Видео заблокировано</div>'] }, ["https://ok.ru/videoembed/6169809783327"], false],
    [{ "bysekoze.com/api/videos/g4akha9irq88/embed/details": [200, '{"title":"x"}'] }, ["https://bysekoze.com/e/g4akha9irq88"], true],
    [{ "bysekoze.com/api/videos/g4akha9irq88/embed/details": [404, ""] }, ["https://bysekoze.com/e/g4akha9irq88"], false]
  ]) {
    answers = given;
    assert.deepEqual(await ask(players), { ok: true, isAlive }, JSON.stringify(given));
  }
  assert.ok(!app.fetches.some((one) => JSON.stringify(one).includes("jkplayer")), "a JKAnime no se le pregunta: corta al que pide mucho");
  const before = app.fetches.length;
  assert.deepEqual(await ask(["http://127.0.0.1:6800/", "https://otra.example/x"]), { ok: false });
  assert.deepEqual(await ask([VOE], { ...page, frameId: 2 }), { ok: false });
  assert.equal(app.fetches.length, before);
});

test("el vídeo que sale dentro de Filemoon se reconoce por los marcos que lo contienen", async () => {
  const frames = [
    { frameId: 0, parentFrameId: -1, url: "https://veranime.ninja/ver/demo-1/" },
    { frameId: 1, parentFrameId: 0, url: "https://bysekoze.com/e/g4akha9irq88" },
    { frameId: 2, parentFrameId: 1, url: "https://ahetxy.example/7gpo/g4akha9irq88" }
  ];
  const url = "https://cdn.example/hls/master.m3u8";
  for (const [chain, source] of [[frames, "Filemoon"], [frames.filter((frame) => frame.frameId !== 1), null]]) {
    const app = startBackground({ frames: chain });
    app.request(url);
    await settle();
    const [item] = await app.media();
    assert.equal(item.isByHand, source === "Filemoon");
    assert.equal(item.source === "Filemoon", source === "Filemoon");
  }
});

test("solo una pestaña de VerAnime puede pedir los servidores de un episodio", async () => {
  const page = '<button class="msp-lang" title="Latino" data-lang="1"></button><ul class="msp-list" data-lang="1"><button data-url="https://voe.sx/e/f4kgb9d3ks3k"></button></ul>';
  const app = startBackground({ onFetch: (url) => (url.startsWith("https://marco.example") ? { ok: true, status: 200, url, headers: { get: () => null }, text: async () => page } : null) });
  const from = (url, frameId = 0) => ({ tab: { id: 1, url }, url, frameId });
  const ask = (sender, url = "https://marco.example/x") => app.ask({ type: "AURION_SERVERS", url }, sender).then(plain);
  assert.deepEqual(await ask(from("https://veranime.ninja/ver/demo-1/")), { ok: true, languages: [{ name: "Latino", players: ["https://voe.sx/e/f4kgb9d3ks3k"], byHand: [] }] });
  assert.equal(app.fetches.at(-1).options.credentials, "omit");
  const before = app.fetches.length;
  for (const [sender, url] of [
    [from("https://malo.example/")], [from("https://veranime.malo.example/")], [from("https://veranime.ninja/ver/demo-1/", 3)],
    [from("https://veranime.ninja/ver/demo-1/"), "http://127.0.0.1:6800/"], [from("https://veranime.ninja/ver/demo-1/"), "file:///C:/x"]
  ]) assert.deepEqual(await ask(sender, url), { ok: false });
  assert.equal(app.fetches.length, before);
});

test("las temporadas se preguntan a Aurion sin abrirlo si está cerrado", async () => {
  let isOpen = true;
  const app = startBackground({ onFetch: (url) => {
    if (!url.endsWith("/api/seasons")) return null;
    if (!isOpen) throw new Error("cerrado");
    return { ok: true, status: 200, json: async () => ({ status: "ok", places: [0], marked: [0] }) };
  } });
  const ask = (sender) => app.ask({ type: "AURION_SEASONS", title: "Naruto", layout: [], episodes: [[1, 1]], extra: "x" }, sender).then(plain);
  const page = { tab: { id: 1 }, url: "https://jkanime.net/naruto/" };
  assert.deepEqual(await ask(page), { ok: true, guide: { status: "ok", places: [0], marked: [0] } });
  assert.deepEqual(JSON.parse(app.fetches.at(-1).options.body), { title: "Naruto", layout: [], episodes: [[1, 1]] });
  isOpen = false;
  assert.deepEqual(await ask(page), { ok: false });
  assert.equal(app.fetches.filter((item) => item.url.endsWith("/api/seasons")).length, 2);
});
