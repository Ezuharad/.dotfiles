// Logic tests for chart.js (no DOM). Run: node chart.test.js
"use strict";
const assert = require("node:assert/strict");
const C = require("./chart.js");
let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };

test("quantile interpolates", () => {
  assert.equal(C.quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(C.quantile([5], 0.9), 5);
  assert.equal(C.quantile([], 0.5), null);
});

test("nice steps and tick formats", () => {
  assert.equal(C.niceStep(10, 5), 2);
  assert.equal(C.niceStep(1, 4), 0.25);
  assert.equal(C.tickFmt(2.5)(7.5), "7.5");
  assert.equal(C.tickFmt(0.25)(0.5), "0.5");
  assert.equal(C.tickFmt(10)(30.0000001), "30");
});

test("span drops far outliers, axis rounds to ticks", () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 500];
  const s = C.span(v);
  assert.equal(s.lo, 1); assert.equal(s.hi, 10);
  const a = C.axis(v, 5);
  assert.ok(a.lo <= 1 && a.hi >= 10 && a.hi < 100);
  assert.deepEqual(a.ticks, [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(C.span([3, 3, 3]), { lo: 2, hi: 4 });
});

test("axis over groups covers each group's spread", () => {
  const small = Array.from({ length: 200 }, (_, i) => i % 10), big = Array.from({ length: 10 }, (_, i) => 200 + i * 10);
  const a = C.axis(null, 6, [small, big]);
  assert.ok(a.lo <= 0 && a.hi >= 290, `${a.lo}..${a.hi}`);
  assert.ok(C.axis(small.concat(big), 6).hi < 290, "one shared span would cut the big group off");
});

test("histogram bins count everything, with overflow bins", () => {
  const v = [1, 1.5, 2, 2.2, 3, 3.1, 4, 4.4, 5, 900].sort((a, b) => a - b);
  const h = C.histBins(v, 8);
  assert.equal(h.bins.reduce((a, b) => a + b.n, 0), v.length);
  const last = h.bins[h.bins.length - 1];
  assert.ok(last.over && last.hi === Infinity && last.n === 1 && last.text.startsWith("≥"));
  assert.ok(h.bins.filter(b => !b.over).every(b => b.hi > b.lo));
});

test("range text", () => {
  const f = x => String(x);
  assert.equal(C.rangeText(-Infinity, 3, f), "< 3");
  assert.equal(C.rangeText(3, Infinity, f), "≥ 3");
  assert.equal(C.rangeText(1, 2, f), "1 to 2");
});

test("jitter is fixed and in −1..1", () => {
  for (let i = 0; i < 500; i++) { const j = C.jit(i, 1); assert.ok(j >= -1 && j <= 1); assert.equal(j, C.jit(i, 1)); }
  assert.notEqual(C.jit(3, 1), C.jit(3, 2));
});

test("kde integrates to about one and peaks at the data", () => {
  const v = [-1, -0.5, 0, 0, 0.2, 0.5, 1].sort((a, b) => a - b), k = C.kde(v, 1);
  let area = 0; for (let y = -6; y <= 6; y += 0.01) area += k.dens(y) * 0.01;
  assert.ok(Math.abs(area - 1) < 0.01, `area ${area}`);
  assert.ok(k.dens(0) > k.dens(2));
  assert.equal(k.prof.length, 61);
  assert.equal(C.kde([], 1).prof.length, 0);
  assert.ok(Number.isFinite(C.kde([2, 2, 2], 1).dens(2)));
});

test("categories order and menus", () => {
  const fields = [
    { key: "angle", label: "Angle", type: "text" },
    { key: "wp", label: "Waypoint", type: "num" },
    { key: "err", label: "Error", type: "num" },
    { key: "abs", label: "Abs", type: "num", get: r => Math.abs(r.err) },
    { key: "model", label: "Model", type: "text" },
  ];
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ angle: ["low", "high", "straight"][i % 3], wp: (i % 10) + 1, err: i - 15, model: "m" });
  const cats = C.categories(rows, fields, { angle: ["straight", "high", "low"] });
  assert.deepEqual(cats.angle, ["straight", "high", "low"]);
  assert.deepEqual(cats.wp.slice(0, 3), [1, 2, 3]);
  assert.equal(cats.abs.length, 16);
  const m = C.menus(fields, cats, ["abs"]);
  assert.deepEqual(m.hist.map(f => f.key), ["abs", "wp", "err"]);
  assert.deepEqual(m.group.map(f => f.key), ["angle"], "10 waypoints is too many groups; one model is too few");
  assert.deepEqual(m.color.map(f => f.key), ["", "angle"]);
});

console.log(`ok: ${n} test groups passed`);
