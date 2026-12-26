const test = require("node:test");
const assert = require("node:assert/strict");
const { groupHistory, whenOf, videoId } = require("../frontend/js/modules/history.js");
const { parseTaskTitle } = require("../frontend/js/modules/anime_library.js");

const row = (id, title, extra = {}) => ({
  id, title, mode: "anime", resolution: "1080p", size_bytes: 100, file_path: `C:/${id}.mkv`, file_exists: true, created_at: "2026-12-24 18:42", ...extra
});
const group = (items) => groupHistory(items, parseTaskTitle);

test("each series is one strip, newest first, with its episodes in order", () => {
  const groups = group([row(5, "B - Ep 1"), row(4, "A - Ep 10"), row(3, "A - Ep 2"), row(2, "á - Ep 1")]);
  assert.deepEqual(groups.map(({ title }) => title), ["B", "A"]);
  assert.deepEqual(groups[1].entries.map(({ episode }) => episode), [1, 2, 10]);
  assert.equal(groups[1].bytes, 300);
  assert.equal(groups[1].newest, "e:10");
});

test("a repeated episode takes one place and is removed whole", () => {
  const [{ entries }] = group([row(9, "A - Ep 1", { file_exists: false }), row(3, "A - Ep 1", { resolution: "720p" })]);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].ids, [9, 3]);
  assert.equal(entries[0].exists, true);
  assert.equal(entries[0].path, "C:/3.mkv");
  assert.equal(entries[0].resolution, "720p");
});

test("the strip starts on the last episode that can still be played", () => {
  const [strip] = group([row(3, "A - Ep 3", { file_exists: false }), row(2, "A - Ep 2")]);
  assert.equal(strip.newest, "e:2");
  assert.equal(strip.hasFile, true);
  assert.equal(group([row(1, "A - Ep 1", { file_exists: false })])[0].hasFile, false);
});

test("every YouTube video has its own strip and picture", () => {
  const url = "https://www.youtube.com/watch?v=ia0cqdmfxdY";
  const groups = group([row(2, "Vídeo_ parte 1", { mode: "youtube", source_url: url }), row(1, "Vídeo_ parte 1", { mode: "youtube", source_url: "" })]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].title, "Vídeo: parte 1");
  assert.equal(groups[0].video, "ia0cqdmfxdY");
  assert.equal(videoId("https://youtu.be/ia0cqdmfxdY?t=3"), "ia0cqdmfxdY");
  assert.equal(videoId("https://cdn.example/v=short"), "");
  assert.deepEqual(group(null), []);
});

test("dates read as a person says them", () => {
  const now = new Date(2026, 11, 25, 9, 0);
  assert.deepEqual(whenOf("2026-12-25 04:34", now), { day: "hoy", time: "4:34" });
  assert.deepEqual(whenOf("2026-12-24 23:59", now), { day: "ayer", time: "23:59" });
  assert.equal(whenOf("2026-03-02 10:00", now).day, "2 mar");
  assert.equal(whenOf("2025-03-02 10:00", now).day, "2 mar 2025");
  assert.deepEqual(whenOf("", now), { day: "", time: "" });
});
