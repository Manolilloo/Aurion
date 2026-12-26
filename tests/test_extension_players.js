const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../extension/players.js"), "utf8");
const b64 = (text) => Buffer.from(text).toString("base64");
const plain = (value) => JSON.parse(JSON.stringify(value));

const VOE = "https://voe.sx/e/f4kgb9d3ks3k";
const MEGA = "https://mega.nz/embed/QvVFWRSC#6-z3GUwXgq1JD7qlx";
const MP4 = "https://www.mp4upload.com/embed-vx1hi9qggcr9.html";
const LATINO = "https://voe.sx/e/3vkmdkc0ii4n";

const jk = (...servers) => `<script>bgservers();
  var servers = ${JSON.stringify(servers.map(([url, lang]) => ({ remote: b64(url), server: "x", lang, size: "309 MB" })))};
</script>`;
const av1 = `<script>data:{embeds:{DUB:[{server:"Voe",url:"${LATINO}"},{server:"HLS",url:"https://player.zilla-networks.com/play/57f21f91fc90"}],SUB:[{server:"HLS",url:"https://player.zilla-networks.com/play/857bef81f5d1"},{server:"Voe",url:"${VOE}"}]},downloads:{DUB:[{server:"1Fichier",url:"https://1fichier.com/?dpuzeojl2cd598qq4vn7"}],SUB:[{server:"Mega",url:"https://mega.nz/file/X7A1QIaD#cURt1o1r"}]}},uses:{}}</script>`;

function load({ address = "https://jkanime.net/one-piece/1100/", loadedAt = address, html = "", fresh = "", frames = [] } = {}) {
  const asked = [];
  const context = vm.createContext({
    URL, atob, AbortSignal: { timeout: () => undefined }, location: new URL(address),
    performance: { getEntriesByType: () => [{ name: loadedAt }] },
    document: { documentElement: { outerHTML: html }, querySelectorAll: () => frames.map((src) => ({ src })) },
    fetch: async (url) => { asked.push(url); return { ok: true, text: async () => fresh }; }
  });
  vm.runInContext(SOURCE, context);
  return { asked, find: (...args) => plain(context.AurionPlayers.find(...args)), read: async (media) => plain(await context.AurionPlayers.read(media)) };
}

test("each site's page gives its players", () => {
  const { find } = load();
  assert.deepEqual(find("jkanime", jk([`${MEGA}\n`, 1], [VOE, 1], ["javascript:alert(1)", 1])), [MEGA, VOE]);
  assert.deepEqual(find("tioanime", `<script>var videos = [["Mega","${MEGA.replaceAll("/", "\\/")}",0,0],["Voe","${VOE}",0,0]];\n</script>`), [MEGA, VOE]);
  assert.deepEqual(find("monoschinos", `<button class="srv" data-player="${b64(VOE)}">voe</button><button data-player="${b64(MP4)}">x</button>`), [VOE, MP4]);
});

test("languages are never mixed", () => {
  const { find } = load();
  const both = jk([VOE, 1], [MP4, 1], [LATINO, 3]);
  assert.deepEqual(find("jkanime", both, [`${VOE}?x=1`]), [VOE, MP4]);
  assert.deepEqual(find("jkanime", both, ["https://jilliandescribe.example/e/3vkmdkc0ii4n"]), [LATINO]);
  assert.deepEqual(find("jkanime", both, ["https://jkanime.net/jkplayer/um?e=abc"]), [], "no se sabe qué idioma se ve");
  assert.deepEqual(find("animeav", av1, ["https://player.zilla-networks.com/play/857bef81f5d1"]),
    ["https://player.zilla-networks.com/play/857bef81f5d1", VOE, "https://mega.nz/file/X7A1QIaD#cURt1o1r"]);
  assert.deepEqual(find("animeav", av1, [LATINO])[0], LATINO);
});

test("another site or a changed page gives nothing instead of failing", async () => {
  const { find } = load();
  assert.deepEqual(find("constructor", jk([VOE, 1])), []);
  assert.deepEqual(find("jkanime", "var servers = [{roto}];"), []);
  assert.deepEqual(await load({ address: "https://otra.example/ver/1", html: jk([VOE, 1]) }).read({}), []);
});

test("the players come from the episode on screen, even if the site changed it without reloading", async () => {
  const page = load({ html: jk([VOE, 1], [LATINO, 3]), frames: [VOE] });
  assert.deepEqual(await page.read({ url: "https://cdn.example/master.m3u8" }), [VOE]);
  assert.deepEqual(page.asked, []);

  const moved = load({
    address: "https://animeav1.com/media/one-piece/1101", loadedAt: "https://animeav1.com/media/one-piece/1100", html: "viejo", fresh: av1, frames: [VOE]
  });
  assert.equal((await moved.read({}))[1], VOE);
  assert.deepEqual(moved.asked, ["https://animeav1.com/media/one-piece/1101"]);
});
