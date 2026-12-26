const test = require("node:test");
const assert = require("node:assert/strict");
const Queue = require("../frontend/js/modules/anime_queue.js");

const task = (series, number) => ({ id: `${series.title}${series.season}_${number}`, title: `${series.title} - Ep ${number}`, series });
const newState = () => ({ title: "Esperando consulta...", season: 1, singleSeason: false, bg: "", queue: [] });

test("changing the season moves the episodes of that series and no others", () => {
  const state = newState();
  const one = Queue.enter(state, { title: "A" }, 1);
  const other = Queue.enter(state, { title: "B" }, 1);
  state.queue.push(task(one, 1), task(other, 1), task(one, 2));
  Object.assign(state, { title: "A", series: one, season: 3 });
  Queue.follow(state);
  assert.deepEqual(Queue.forDownload(state.queue).map(({ series }) => `${series.title}${series.season}`), ["A3", "B1", "A3"]);
});

test("two seasons with the same name are two groups", () => {
  const state = newState();
  const first = Queue.enter(state, { title: "A" }, 1);
  state.queue.push(task(first, 1));
  const second = Queue.enter(state, { title: "A" }, 2);
  assert.notEqual(second, first);
  state.queue.push(task(second, 1), task(first, 2));
  assert.equal(Queue.enter(state, { title: "A" }, 2), second);
  assert.deepEqual(Queue.groups(state.queue).map(({ series, tasks }) => [series.season, tasks.length]), [[1, 2], [2, 1]]);
});

test("the series recovered at start keeps its season and cover", () => {
  const state = { ...newState(), title: "A", season: 2, bg: 'url("https://img.example/a.jpg")' };
  const series = Queue.active(state);
  assert.equal(series.season, 2);
  assert.equal(series.image, "https://img.example/a.jpg");
  assert.equal(Queue.active(state), series);
  assert.equal(Queue.active(newState()), null);
});

test("a repeated number takes the next free one", () => {
  assert.equal(Queue.freeEpisode([1, 2, 5], 3), 3);
  assert.equal(Queue.freeEpisode([1, 2, 5], 2), 6);
  assert.equal(Queue.freeEpisode([], 0), 0);
});
