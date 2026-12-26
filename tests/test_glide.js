const test = require("node:test");
const assert = require("node:assert/strict");
const { step, coast, speedOf } = require("../frontend/js/modules/glide.js");

/** Las posiciones, fotograma a fotograma, hasta que se para. */
function play(start, hz = 60) {
  const path = [];
  let one = { ...start };
  for (let i = 0; i < hz * 5 && (Math.abs(one.target - one.pos) > 0.5 || Math.abs(one.v) > 10); i++) {
    one = { ...one, ...step(one, 1 / hz) };
    path.push(one.pos);
  }
  return path;
}

test("al soltar sigue en la misma dirección, cada vez más despacio, sin pasarse ni volver", () => {
  const path = play({ pos: 500, v: 1200, ...coast(500, 1200, 9000) });
  const moves = path.map((pos, i) => pos - (i ? path[i - 1] : 500));
  assert.ok(Math.abs(moves[0] - 1200 / 60) < 2, "sale a la velocidad de la mano");
  assert.ok(moves.every((move, i) => move >= 0 && (!i || move <= moves[i - 1] + 1e-6)));
  assert.ok(Math.abs(path.at(-1) - (500 + 1200 * 0.36)) < 1);
});

test("cerca del final frena antes y se queda en el borde", () => {
  for (const [pos, v, edge] of [[950, 1500, 1000], [40, -1500, 0]]) {
    const path = play({ pos, v, ...coast(pos, v, 1000) });
    assert.ok(Math.abs(path.at(-1) - edge) < 1, String(path.at(-1)));
  }
});

test("la rueda arranca suave, y dos giros seguidos no dan tirones", () => {
  let one = { pos: 0, v: 0, target: 100, force: 13 };
  const speeds = [];
  for (let i = 0; i < 40; i++) {
    if (i === 6) one = { ...one, target: 200 };
    one = { ...one, ...step(one, 1 / 60) };
    speeds.push(one.v);
  }
  assert.ok(speeds[0] < Math.max(...speeds) / 2);
  assert.ok(speeds.every((v, i) => !i || Math.abs(v - speeds[i - 1]) < 330));
});

test("va igual a 60 que a 144 fotogramas por segundo", () => {
  const at = (hz) => { let one = { pos: 0, v: 900, target: 324, force: 1 / 0.36 }; for (let i = 0; i < hz / 4; i++) one = { ...one, ...step(one, 1 / hz) }; return one.pos; };
  assert.ok(Math.abs(at(60) - at(144)) < 0.5);
});

test("si la mano se paró antes de soltar, no sale disparado", () => {
  const moving = [[0, 0], [20, 20], [40, 40], [60, 60]];
  assert.equal(speedOf(moving, 62), 1000);
  assert.equal(speedOf(moving, 200), 0);
  assert.equal(speedOf([[0, 0]], 5), 0);
  assert.equal(speedOf([[0, 0], [30, 1]], 31), 0);
  assert.equal(speedOf([[0, 0], [10, 900]], 11), 6000);
});
