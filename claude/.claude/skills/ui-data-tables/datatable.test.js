// Logic tests for datatable.js (no DOM). Run: node datatable.test.js
"use strict";
const assert = require("node:assert/strict");
const DT = require("./datatable.js");

const fields = [
  { key: "site", label: "Site", type: "text" },
  { key: "machine", label: "Machine", type: "num", dp: 0 },
  { key: "human", label: "Human", type: "num", dp: 0 },
  { key: "passed", label: "Passed", type: "bool" },
];
const rows = [
  { site: "A", machine: 10, human: 8, passed: true },
  { site: "A", machine: 4, human: 5, passed: false },
  { site: "B", machine: 6, human: null, passed: true },
];
const G = DT.makeModel({ kind: "groups", fields });
const R = DT.makeModel({ kind: "rows", fields });
let n = 0;
const test = (name, fn) => { fn(); n++; };

test("parse and full form round-trip", () => {
  for (const s of ["DIVIDE(SUM(Machine), SUM(Human))", "MEAN(SUBTRACT(Machine, Human))", "PERCENT OF(Machine, 100)", "COUNT(Rows)"])
    assert.equal(G.full(G.parse(s)), s);
  assert.deepEqual(G.parse("count true(passed)"), { agg: "true", args: [{ f: "passed" }] });
  assert.deepEqual(G.parse("*"), { f: "*" });
  assert.throws(() => G.parse("SUBTRACT(machine)"));
  assert.throws(() => G.parse("nope"));
});

test("short forms", () => {
  assert.equal(G.short(G.parse("SUBTRACT(machine, human)")), "Machine − Human");
  assert.equal(G.short(G.parse("DIVIDE(SUM(machine), SUM(human))")), "Σ Machine ÷ Σ Human");
  assert.equal(G.short(G.parse("MULTIPLY(SUBTRACT(machine, human), 2)")), "(Machine − Human) × 2");
  assert.equal(G.short(G.parse("MEAN(SUBTRACT(machine, human))")), "x̄ (Machine − Human)");
  assert.equal(G.short({ fn: "DIVIDE", args: [{ agg: "sum", args: [{ f: "machine" }] }, null] }), "Σ Machine ÷ ▢");
});

test("columns normalize: top aggregation, totals, row expressions", () => {
  assert.deepEqual(G.column("MEAN(SUBTRACT(machine, human))"), { expr: G.parse("SUBTRACT(machine, human)"), agg: "mean" });
  assert.equal(G.column("DIVIDE(SUM(machine), SUM(human))").agg, null);
  assert.equal(G.column("machine").agg, "median");
  assert.equal(G.column("*").agg, "count");
  assert.equal(R.column("machine").agg, "none");
  assert.equal(G.normalize(G.parse("SUBTRACT(machine, human)")).agg, undefined);
});

test("slot rules: row values or totals, never mixed", () => {
  const e = { fn: "SUBTRACT", args: [{ f: "machine" }, null] };
  assert.equal(G.slot(e, [1]).level, "row");
  const t = { fn: "DIVIDE", args: [{ agg: "sum", args: [{ f: "machine" }] }, null] };
  assert.equal(G.slot(t, [1]).level, "total");
  const kinds = G.candidates(G.slot(t, [1]), "").map(c => c.kind);
  assert.ok(!kinds.includes("field") && kinds.includes("agg") && kinds.includes("fn"));
  const rowKinds = G.candidates(G.slot(e, [1]), "").map(c => c.kind);
  assert.ok(rowKinds.includes("field") && !rowKinds.includes("agg"));
  // a number slot hides text fields, and a typed number is offered first
  const c = G.candidates(G.slot(e, [1]), "2.5");
  assert.equal(c[0].kind, "num");
  assert.ok(!c.some(x => x.f === "site" || x.f === "passed"));
  // inside an aggregation: row level; COUNT takes any type
  assert.equal(G.slot({ agg: "mean", args: [null] }, [0]).level, "row");
  assert.deepEqual(G.slot({ agg: "mean", args: [null] }, [0]).types, ["num"]);
  // inner aggregations only give numbers: no MODE, no spans inside a function
  const inner = G.candidates(G.slot({ fn: "ADD", args: [null, null] }, [0]), "").filter(x => x.kind === "agg").map(x => x.agg);
  assert.ok(inner.includes("sum") && !inner.includes("mode") && !inner.includes("q1q3") && inner.includes("iqr") && inner.includes("range"));
  // at the top every aggregation is offered
  assert.ok(G.candidates(G.slot(null, []), "").some(x => x.agg === "q1q3"));
  // a rows table never offers aggregations in an expression
  assert.ok(!R.candidates(R.slot(null, []), "").some(x => x.kind === "agg"));
  // EQUALS takes text, GREATER THAN does not
  assert.ok(G.candidates(G.slot({ fn: "EQUALS", args: [null, null] }, [0]), "").some(x => x.f === "site"));
});

test("evaluation", () => {
  assert.equal(R.evalRow(R.parse("SUBTRACT(machine, human)"), rows[0]), 2);
  assert.equal(R.evalRow(R.parse("SUBTRACT(machine, human)"), rows[2]), null);
  assert.equal(R.evalRow(R.parse("DIVIDE(machine, 0)"), rows[0]), null);
  assert.equal(R.evalRow(R.parse("GREATER THAN(machine, human)"), rows[1]), false);
  assert.equal(G.evalTotal(G.parse("DIVIDE(SUM(machine), SUM(human))"), rows), 20 / 13);
  const c = G.column("MEAN(SUBTRACT(machine, human))");
  assert.equal(G.cell(c, rows).v, 0.5);
  assert.equal(G.cell(G.column("COUNT(human)"), rows).csv, "2");
  assert.match(G.cell(G.column("COUNT(human)"), rows).html, /of 3/);
  assert.equal(G.cell(G.column("SHARE TRUE(passed)"), rows).csv, "66.7");
  assert.equal(G.cell(G.column("MIN – MAX(machine)"), rows).csv, "4 – 10");
  assert.equal(G.cell(G.column("MODE(site)"), rows).v, "A");
});

test("formatting: signed differences, plain CSV numbers", () => {
  const cell = R.rowCell(R.column("SUBTRACT(machine, human)"), rows[0]);
  assert.equal(cell.html, "+2"); assert.equal(cell.cls, "up"); assert.equal(cell.csv, "2");
  const big = DT.makeModel({ kind: "rows", fields: [{ key: "x", type: "num", dp: 2 }] });
  const b = big.rowCell(big.column("x"), { x: 12345.678 });
  assert.equal(b.csv, "12345.68"); assert.match(b.html, /12.345\.68/);
});

test("validation of stored columns", () => {
  assert.ok(G.validCol({ expr: { f: "machine" }, agg: "mean" }));
  assert.ok(!G.validCol({ expr: { f: "gone" }, agg: "mean" }));
  assert.ok(!G.validCol({ expr: { f: "site" }, agg: "mean" }));
  assert.ok(G.validCol({ expr: G.parse("DIVIDE(SUM(machine), SUM(human))"), agg: null }));
  assert.ok(!R.validCol({ expr: { f: "machine" }, agg: null }));
});

test("custom functions", () => {
  const M = DT.makeModel({ kind: "rows", fields, functions: {
    CLAMP01: { args: [["num"]], out: "num", op: a => Math.max(0, Math.min(1, a)), short: ([a]) => `clamp(${a})` } } });
  assert.equal(M.evalRow(M.parse("CLAMP01(DIVIDE(human, machine))"), rows[1]), 1);
  assert.equal(M.short(M.parse("CLAMP01(machine)")), "clamp(Machine)");
});

test("named columns", () => {
  const c = G.column({ expr: "MEAN(SUBTRACT(machine, human))", name: "Bias" });
  assert.equal(c.name, "Bias");
  assert.equal(G.colPlain(c), "Bias");
  assert.equal(G.colPlain(G.column("MEAN(machine)")), "Mean Machine");
});

test("group columns and BIN", () => {
  const b = G.parse("BIN(machine, 5)");
  assert.equal(G.evalRow(b, rows[0]), 10);
  assert.equal(G.evalRow(b, rows[1]), 0);
  assert.equal(G.evalRow(G.parse("BIN(machine, 0)"), rows[0]), null);
  assert.equal(G.evalRow({ fn: "BIN", args: [{ n: 0.3 }, { n: 0.1 }] }, {}), 0.3);
  assert.equal(G.valueCell(10, b).html, "10 – 15");
  assert.equal(G.valueCell(10, b).csv, "10 – 15");
  assert.equal(G.short(b), "Machine in bins of 5");
  assert.equal(G.valueCell(0.5, G.parse("BIN(machine, 0.5)")).html, "0.5 – 1.0");
  // a group column reads one row: no aggregations, no Rows field
  const s = G.slot(null, [], true);
  assert.equal(s.level, "row");
  const c = G.candidates(s, "");
  assert.ok(!c.some(x => x.kind === "agg" || x.f === "*"));
  assert.ok(c.some(x => x.f === "site") && c.some(x => x.fn === "BIN"));
  assert.ok(G.validGroup({ expr: { f: "site" } }));
  assert.ok(G.validGroup({ expr: b }));
  assert.ok(!G.validGroup({ expr: { agg: "sum", args: [{ f: "machine" }] } }));
  assert.ok(!G.validGroup({ expr: { f: "*" } }));
});

test("image preview: column by field, marks in image pixels", () => {
  const pv = { field: "site" };
  assert.ok(DT.isPreviewCol(pv, R.column("site")));
  assert.ok(!DT.isPreviewCol(pv, R.column("machine")));
  assert.ok(!DT.isPreviewCol(pv, R.column("SUBTRACT(machine, human)")));
  assert.ok(!DT.isPreviewCol(null, R.column("site")));
  const svg = DT.previewMarks([
    { type: "point", u: 0.5, v: 0.25, color: "#35b6ff" },
    { type: "line", u1: 0, v1: 0, u2: 1, v2: 1 },
    { type: "box", u: 0.1, v: 0.2, w: 0.3, h: 0.4 },
  ], 200, 100);
  assert.match(svg, /cx="100" cy="25"/);
  assert.match(svg, /x2="200" y2="100"/);
  assert.match(svg, /x="20" y="20" width="60" height="40"/);
  assert.ok(svg.indexOf("<line") < svg.indexOf("<rect") && svg.indexOf("<rect") < svg.indexOf("<circle"), "lines, then boxes, then points");
  assert.equal(DT.previewMarks([{ type: "point", u: 0, v: 0, color: '"><script>' }], 10, 10).includes("<script>"), false);
  assert.equal(DT.previewMarks(null, 10, 10), "");
});

test("more aggregations", () => {
  const v = c => G.cell(G.column(c), rows).v;
  assert.equal(v("RANGE(machine)"), 6);                       // a number, not an interval
  assert.equal(G.column("range(machine)").agg, "range");       // RANGE by name, range by key
  assert.equal(v("IQR(machine)"), 3);                         // P25 5, P75 8
  assert.equal(G.cell(G.column("P25 – P75(machine)"), rows).csv, "5 – 8");
  assert.equal(v("MAD(machine)"), 2);                         // median 6, deviations 0, 2, 4
  assert.equal(v("MISSING(human)"), 1);
  assert.equal(v("DISTINCT(machine)"), 3);
  assert.equal(v("P90(machine)"), 9.2);
  assert.equal(G.evalTotal(G.parse("DIVIDE(RANGE(machine), MEAN(machine))"), rows), 6 / (20 / 3));
  assert.ok(!G.signed({ agg: "range", args: [G.parse("SUBTRACT(machine, human)")] }));
});

test("more functions", () => {
  const e = (s, r = rows[0]) => R.evalRow(R.parse(s), r);   // machine 10, human 8, passed
  assert.equal(e("AT LEAST(machine, 10)"), true);
  assert.equal(e("AT MOST(machine, 9)"), false);
  assert.equal(e("BETWEEN(human, 5, 8)"), true);
  assert.equal(e("NOT EQUAL(site, site)"), false);
  assert.equal(e("AND(passed, GREATER THAN(machine, human))"), true);
  assert.equal(e("OR(NOT(passed), LESS THAN(machine, 0))"), false);
  assert.equal(e("LESSER OF(machine, human)"), 8);
  assert.equal(e("GREATER OF(machine, human)"), 10);
  assert.equal(e("PERCENT CHANGE(machine, human)"), 25);
  assert.equal(e("ROUND TO(machine, 4)"), 12);
  assert.equal(e("SQRT(MULTIPLY(machine, 10))"), 10);
  assert.equal(e("SQRT(SUBTRACT(human, machine))"), null);
  assert.equal(e("POWER(machine, 2)"), 100);
  assert.equal(e("LOG10(machine)"), 1);
  assert.equal(e("LN(SUBTRACT(machine, 10))"), null);
  assert.equal(e("BETWEEN(human, 5, 8)", rows[2]), null);   // a missing value stays missing
  assert.equal(R.short(R.parse("NOT(GREATER THAN(machine, human))")), "not (Machine > Human)");
  assert.equal(R.short(R.parse("SQRT(SUBTRACT(machine, human))")), "√(Machine − Human)");
  assert.equal(R.short(R.parse("BETWEEN(machine, 5, 10)")), "5 ≤ Machine ≤ 10");
  assert.equal(R.dp(R.parse("ROUND TO(machine, 0.5)")), 1);
  assert.equal(R.dp(R.parse("PERCENT CHANGE(machine, human)")), 1);
});

console.log(`ok: ${n} test groups passed`);
