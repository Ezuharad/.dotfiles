/* datatable.js: configurable data tables.
   Columns are an expression plus an aggregation, built and edited with an "Add a column" finder.
   Aggregation buttons, sort carets, picking/drag/delete/undo of columns, footer aggregates,
   localStorage persistence and copy-as-CSV. No dependencies; styles are injected once.

     const t = DataTable.create(element, {
       id: "inspections-by-site",        // localStorage key; omit to not persist
       kind: "groups",                   // "rows" | "groups" | "summary"
       title: "By site",
       fields: [{ key: "machine", label: "Machine", type: "num", dp: 0 }, ...],
       columns: ["COUNT(*)", "MEAN(machine)", "DIVIDE(SUM(machine), SUM(human))"],
       group: "site",                    // kind "groups": the default group column(s)
       rows,
     });
     t.setRows(filteredRows);

   See SKILL.md for every option. */
(function (root, factory) {
  const DT = factory();
  if (typeof module === "object" && module.exports) module.exports = DT;
  else root.DataTable = DT;
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const isNil = v => v === null || v === undefined || (typeof v === "number" && !isFinite(v));
const norm = s => String(s).toLowerCase().replace(/[\s_]+/g, " ").trim();
const TYPES = ["num", "text", "bool"];
const NUM = ["num"];

/* ---------- aggregations ----------
   sym is what a column's aggregation button shows; fn is the name in a full expression;
   inner ones yield a single number and so can sit inside an expression. */
const AGGS = {
  none:     { sym: "·",     label: "No aggregate" },
  count:    { sym: "n",     label: "Count",              fn: "COUNT",      inner: true },
  distinct: { sym: "#",     label: "Distinct values",    fn: "DISTINCT",   inner: true },
  true:     { sym: "✓",     label: "Count true",         fn: "COUNT TRUE", inner: true },
  share:    { sym: "%",     label: "Share true",         fn: "SHARE TRUE", inner: true },
  mean:     { sym: "x̄",     label: "Mean",               fn: "MEAN",       inner: true },
  median:   { sym: "x̃",     label: "Median",             fn: "MEDIAN",     inner: true },
  mode:     { sym: "Mo",    label: "Mode",               fn: "MODE" },
  sum:      { sym: "Σ",     label: "Sum",                fn: "SUM",        inner: true },
  sd:       { sym: "σ",     label: "Standard deviation", fn: "SD",         inner: true },
  mad:      { sym: "MAD",   label: "Median absolute deviation", fn: "MAD", inner: true },
  min:      { sym: "min",   label: "Minimum",            fn: "MIN",        inner: true },
  max:      { sym: "max",   label: "Maximum",            fn: "MAX",        inner: true },
  range:    { sym: "R",     label: "Range (max − min)",  fn: "RANGE",      inner: true },
  iqr:      { sym: "IQR",   label: "Interquartile range (P75 − P25)", fn: "IQR", inner: true },
  p05:      { sym: "P5",    label: "5th percentile",     fn: "P5",         inner: true },
  p10:      { sym: "P10",   label: "10th percentile",    fn: "P10",        inner: true },
  p25:      { sym: "P25",   label: "25th percentile",    fn: "P25",        inner: true },
  p75:      { sym: "P75",   label: "75th percentile",    fn: "P75",        inner: true },
  p90:      { sym: "P90",   label: "90th percentile",    fn: "P90",        inner: true },
  p95:      { sym: "P95",   label: "95th percentile",    fn: "P95",        inner: true },
  missing:  { sym: "∅",     label: "Missing",            fn: "MISSING",    inner: true },
  meansd:   { sym: "x̄±σ",   label: "Mean ± SD",          fn: "MEAN ± SD" },
  q1q3:     { sym: "P25–75", label: "P25 – P75",         fn: "P25 – P75" },
  p595:     { sym: "P5–95", label: "P5 – P95",           fn: "P5 – P95" },
  minmax:   { sym: "↔",     label: "Min – max",          fn: "MIN – MAX" },
};
/* which aggregations fit a field type; "rows" is the built-in Rows field, which only counts */
const AGG_BY_TYPE = {
  rows: ["count"],
  text: ["count", "distinct", "mode", "missing"],
  bool: ["true", "share", "count", "missing"],
  num: ["mean", "median", "mode", "sum", "sd", "mad", "min", "max", "range", "iqr", "p05", "p10", "p25", "p75", "p90", "p95",
    "meansd", "q1q3", "p595", "minmax", "distinct", "count", "missing"],
};
const AGG_ACCEPTS = a => Object.keys(AGG_BY_TYPE).filter(t => AGG_BY_TYPE[t].includes(a));
const UNSIGNED_AGGS = new Set(["count", "distinct", "true", "share", "missing", "sd", "mad", "range", "iqr", "q1q3", "p595"]);
/* decimals an aggregation shows, from the decimals of what it aggregates */
function aggDp(a, d) {
  if (a === "count" || a === "distinct" || a === "true" || a === "missing") return 0;
  if (a === "share") return 1;
  if (["mean", "median", "sd", "mad", "iqr", "p05", "p10", "p25", "p75", "p90", "p95", "meansd", "q1q3", "p595"].includes(a)) return d === 0 ? 1 : d;
  return d;
}

/* ---------- functions ----------
   args: the types each argument takes; out: the result type; bin: written infix in the short form,
   so it is parenthesised inside another infix one; signed: true/false, or left out to follow the
   arguments; dp: decimals, a number or a function of the arguments' decimals; span: the result is
   the start of a range as wide as the second argument, and shows as the range. */
const FNS = {
  SUBTRACT:       { args: [NUM, NUM], out: "num", bin: true, signed: true, op: (a, b) => a - b, short: ([a, b]) => `${a} − ${b}` },
  ADD:            { args: [NUM, NUM], out: "num", bin: true, op: (a, b) => a + b, short: ([a, b]) => `${a} + ${b}` },
  MULTIPLY:       { args: [NUM, NUM], out: "num", bin: true, op: (a, b) => a * b, short: ([a, b]) => `${a} × ${b}` },
  DIVIDE:         { args: [NUM, NUM], out: "num", bin: true, dp: ds => Math.max(2, ...ds), op: (a, b) => b === 0 ? null : a / b, short: ([a, b]) => `${a} ÷ ${b}` },
  "PERCENT OF":   { args: [NUM, NUM], out: "num", bin: true, signed: false, dp: 1, op: (a, b) => b === 0 ? null : a / b * 100, short: ([a, b]) => `${a} % of ${b}` },
  "PERCENT CHANGE": { args: [NUM, NUM], out: "num", bin: true, signed: true, dp: 1, op: (a, b) => b === 0 ? null : (a - b) / Math.abs(b) * 100, short: ([a, b]) => `${a} % change from ${b}` },
  ABS:            { args: [NUM], out: "num", signed: false, op: a => Math.abs(a), short: ([a]) => `|${a}|` },
  "LESSER OF":    { args: [NUM, NUM], out: "num", op: (a, b) => Math.min(a, b), short: ([a, b]) => `min(${a}, ${b})` },
  "GREATER OF":   { args: [NUM, NUM], out: "num", op: (a, b) => Math.max(a, b), short: ([a, b]) => `max(${a}, ${b})` },
  "ROUND TO":     { args: [NUM, NUM], out: "num", dp: ds => ds[1], op: (a, w) => w > 0 ? +(Math.round(a / w) * w).toFixed(10) : null, short: ([a, b]) => `${a} to nearest ${b}` },
  SQRT:           { args: [NUM], out: "num", bin: true, signed: false, dp: ds => Math.max(2, ...ds), op: a => a < 0 ? null : Math.sqrt(a), short: ([a]) => `√${a}` },
  POWER:          { args: [NUM, NUM], out: "num", bin: true, dp: ds => ds[0], op: (a, b) => Math.pow(a, b), short: ([a, b]) => `${a}^${b}` },
  LOG10:          { args: [NUM], out: "num", bin: true, dp: 2, op: a => a > 0 ? Math.log10(a) : null, short: ([a]) => `log₁₀ ${a}` },
  LN:             { args: [NUM], out: "num", bin: true, dp: 2, op: a => a > 0 ? Math.log(a) : null, short: ([a]) => `ln ${a}` },
  "GREATER THAN": { args: [NUM, NUM], out: "bool", bin: true, op: (a, b) => a > b, short: ([a, b]) => `${a} > ${b}` },
  "LESS THAN":    { args: [NUM, NUM], out: "bool", bin: true, op: (a, b) => a < b, short: ([a, b]) => `${a} < ${b}` },
  "AT LEAST":     { args: [NUM, NUM], out: "bool", bin: true, op: (a, b) => a >= b, short: ([a, b]) => `${a} ≥ ${b}` },
  "AT MOST":      { args: [NUM, NUM], out: "bool", bin: true, op: (a, b) => a <= b, short: ([a, b]) => `${a} ≤ ${b}` },
  BETWEEN:        { args: [NUM, NUM, NUM], out: "bool", bin: true, op: (a, lo, hi) => a >= lo && a <= hi, short: ([a, lo, hi]) => `${lo} ≤ ${a} ≤ ${hi}` },
  EQUALS:         { args: [TYPES, TYPES], out: "bool", bin: true, op: (a, b) => a === b, short: ([a, b]) => `${a} = ${b}` },
  "NOT EQUAL":    { args: [TYPES, TYPES], out: "bool", bin: true, op: (a, b) => a !== b, short: ([a, b]) => `${a} ≠ ${b}` },
  AND:            { args: [["bool"], ["bool"]], out: "bool", bin: true, op: (a, b) => a && b, short: ([a, b]) => `${a} and ${b}` },
  OR:             { args: [["bool"], ["bool"]], out: "bool", bin: true, op: (a, b) => a || b, short: ([a, b]) => `${a} or ${b}` },
  NOT:            { args: [["bool"]], out: "bool", bin: true, op: a => !a, short: ([a]) => `not ${a}` },
  // the start of the width-wide bin a value falls in; shown as the bin's range when the width is a number
  BIN:            { args: [NUM, NUM], out: "num", signed: false, dp: ds => Math.max(...ds), span: true,
                    op: (a, w) => w > 0 ? +(Math.floor(a / w + 1e-9) * w).toFixed(10) : null, short: ([a, b]) => `${a} in bins of ${b}` },
};

/* ---------- numbers ---------- */
const fmtNum = (v, dp, signed) => {
  const s = v.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return signed && v > 0 ? "+" + s : s;
};
const plain = (v, dp) => String(+v.toFixed(Math.min(dp, 20)));      // no separators, no leading +
const unit = s => ` <span class="dt-unit">${s}</span>`;
const quant = (s, p) => { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

/* one aggregation over values. f: { type, dp, signed } of the result. Returns { v, html, csv }:
   v sorts, html shows, csv copies. */
function aggregate(a, vals, nRows, f) {
  const dash = { v: null, html: "—", csv: "" };
  if (a === "none") return { v: null, html: "", csv: "" };
  const one = (v, dp = f.dp, sg = f.signed) => ({ v, html: fmtNum(v, dp, sg), csv: plain(v, dp) });
  if (f.type === "rows") return a === "count" ? one(nRows, 0, false) : dash;
  const n = vals.length;
  if (a === "count") return { v: n, html: fmtNum(n, 0) + (n < nRows ? unit("of " + fmtNum(nRows, 0)) : ""), csv: String(n) };
  if (a === "distinct") return one(new Set(vals).size, 0, false);
  if (a === "missing") return one(nRows - n, 0, false);
  if (a === "true" || a === "share") {
    // a share of every row covered, a missing value counting as not true
    const k = vals.filter(Boolean).length, pc = nRows ? k / nRows * 100 : null;
    if (a === "share") return pc === null ? dash : { v: pc, html: fmtNum(pc, 1) + "%", csv: plain(pc, 1) };
    return { v: k, html: fmtNum(k, 0) + (pc === null ? "" : unit(fmtNum(pc, 0) + "%")), csv: String(k) };
  }
  if (!n) return dash;
  if (a === "mode") {
    // continuous values are binned to the shown decimals first, or every value would be its own mode
    const key = v => f.type === "num" ? +v.toFixed(f.dp) : v, c = new Map();
    for (const v of vals) { const x = key(v); c.set(x, (c.get(x) || 0) + 1); }
    let best = null, bn = 0;
    for (const [x, m] of c) if (m > bn || (m === bn && x < best)) { best = x; bn = m; }
    if (f.type === "num") return { v: best, html: fmtNum(best, f.dp, f.signed) + unit("×" + bn), csv: plain(best, f.dp) };
    const txt = f.type === "bool" ? (best ? "yes" : "no") : String(best);
    return { v: f.type === "bool" ? +best : best, html: esc(txt) + unit("×" + bn), csv: txt };
  }
  const s = vals.slice().sort((x, y) => x - y), q = p => quant(s, p);
  const sum = s.reduce((t, v) => t + v, 0), mean = sum / n;
  const sd = n > 1 ? Math.sqrt(s.reduce((t, v) => t + (v - mean) * (v - mean), 0) / (n - 1)) : 0;
  const span = (lo, hi) => ({ v: hi - lo,                        // sorts by its width
    html: `${fmtNum(lo, f.dp, f.signed)} – ${fmtNum(hi, f.dp, f.signed)}`, csv: `${plain(lo, f.dp)} – ${plain(hi, f.dp)}` });
  switch (a) {
    case "mean": return one(mean);
    case "median": return one(q(.5));
    case "sum": return one(sum);
    case "sd": return one(sd, f.dp, false);
    case "mad": { const m = q(.5); return one(quant(s.map(v => Math.abs(v - m)).sort((x, y) => x - y), .5), f.dp, false); }
    case "min": return one(s[0]);
    case "max": return one(s[n - 1]);
    case "range": return one(s[n - 1] - s[0], f.dp, false);
    case "iqr": return one(q(.75) - q(.25), f.dp, false);
    case "p05": case "p10": case "p25": case "p75": case "p90": case "p95": return one(q(+a.slice(1) / 100));
    case "meansd": return { v: mean, html: fmtNum(mean, f.dp, f.signed) + unit("± " + fmtNum(sd, f.dp)),
      csv: `${plain(mean, f.dp)} ± ${plain(sd, f.dp)}` };
    case "q1q3": return span(q(.25), q(.75));
    case "p595": return span(q(.05), q(.95));
    case "minmax": return span(s[0], s[n - 1]);
  }
  return dash;
}

/* ---------- the model: fields, functions and expressions for one table ----------
   An expression node is one of
     { f: fieldKey }           a field ("*" is the built-in Rows field of aggregating tables)
     { n: number }
     { fn: NAME, args: [...] }
     { agg: key, args: [x] }   an aggregation inside an expression
     null                      an empty slot, while one is being built
   A column is { id, expr, agg }: agg is an AGGS key, or null for a column computed on totals
   (its expression holds aggregations). In a "rows" table agg is the footer's, "none" when off. */
function makeModel(opts) {
  const kind = opts.kind || "rows";
  const aggregating = kind !== "rows";
  const fields = (opts.fields || []).map(F => Object.assign({ type: "num", label: F.key }, F, { get: F.get || (r => r[F.key]) }));
  if (aggregating) fields.unshift({ key: "*", label: opts.rowsLabel || "Rows", type: "rows", get: () => 1 });
  const FIELD = Object.fromEntries(fields.map(F => [F.key, F]));
  const fns = Object.assign({}, FNS, opts.functions || {});
  const isF = n => !!n && n.f !== undefined, isN = n => !!n && n.n !== undefined;
  const isFn = n => !!n && !!n.fn, isAgg = n => !!n && !!n.agg;

  const M = { kind, aggregating, fields, FIELD, fns, isF, isN, isFn, isAgg };

  /* "row" (reads row values), "total" (reads aggregations) or null (numbers only) */
  M.level = n => !n || isN(n) ? null : isF(n) ? "row" : isAgg(n) ? "total" : n.args.map(M.level).find(Boolean) || null;
  M.hasAgg = n => !!n && (isAgg(n) || (n.args || []).some(M.hasAgg));
  M.type = n => !n ? null : isF(n) ? FIELD[n.f].type : isN(n) ? "num" : isFn(n) ? fns[n.fn].out
    : n.agg === "mode" ? M.type(n.args[0]) : "num";
  M.dp = n => {
    if (!n) return 0;
    if (isF(n)) { const F = FIELD[n.f]; return F.dp !== undefined ? F.dp : F.type === "num" ? 2 : 0; }
    if (isN(n)) return (String(n.n).split(".")[1] || "").length;
    if (isAgg(n)) return aggDp(n.agg, M.dp(n.args[0]));
    const d = fns[n.fn].dp, ds = n.args.map(M.dp);
    return typeof d === "function" ? d(ds) : d !== undefined ? d : Math.max(0, ...ds);
  };
  M.signed = n => {
    if (!n || isN(n)) return false;
    if (isF(n)) { const s = FIELD[n.f].signed; return typeof s === "function" ? !!s() : !!s; }
    if (isAgg(n)) return !UNSIGNED_AGGS.has(n.agg) && M.signed(n.args[0]);
    const d = fns[n.fn];
    return d.out === "num" && (d.signed !== undefined ? d.signed : n.args.some(M.signed));
  };

  /* aggregations a column of this type can take: the footer of a rows table can be off */
  M.aggsFor = t => (aggregating ? [] : ["none"]).concat(AGG_BY_TYPE[t] || []);
  M.defaultAgg = t => !aggregating ? "none" : ({ rows: "count", text: "distinct", bool: "true", num: "median" })[t];

  /* short form for headings (Machine − Human, Σ Machine ÷ Σ Human) and full form for tooltips */
  M.short = (n, inBin) => {
    if (!n) return "▢";
    if (isF(n)) return FIELD[n.f].short || FIELD[n.f].label;
    if (isN(n)) return String(n.n);
    if (isAgg(n)) return `${AGGS[n.agg].sym} ${M.short(n.args[0], true)}`;
    const d = fns[n.fn], s = d.short ? d.short(n.args.map(a => M.short(a, !!d.bin))) : `${n.fn}(${n.args.map(a => M.short(a)).join(", ")})`;
    return inBin && d.bin ? `(${s})` : s;
  };
  M.full = n => !n ? "▢" : isF(n) ? FIELD[n.f].label : isN(n) ? String(n.n)
    : `${isAgg(n) ? AGGS[n.agg].fn : n.fn}(${n.args.map(M.full).join(", ")})`;
  M.colShort = c => M.short(c.expr);
  M.colFull = c => aggregating && c.agg ? `${AGGS[c.agg].fn}(${M.full(c.expr)})` : M.full(c.expr);
  /* a heading as plain text, for the CSV header */
  M.colPlain = c => c.name ? c.name : aggregating && c.agg ?`${AGGS[c.agg].label.replace(/ \(.*\)$/, "")} ${M.short(c.expr)}` : M.short(c.expr);

  /* ---- evaluating ---- */
  M.evalRow = (n, r) => {
    if (!n) return null;
    if (isN(n)) return n.n;
    if (isF(n)) { const v = FIELD[n.f].get(r); return isNil(v) ? null : v; }
    if (isAgg(n)) return null;
    const vals = n.args.map(a => M.evalRow(a, r));
    if (vals.some(isNil)) return null;
    const v = fns[n.fn].op(...vals);
    return isNil(v) ? null : v;
  };
  M.aggOver = (a, arg, rows) => {
    const vals = [];
    for (const r of rows) { const v = M.evalRow(arg, r); if (!isNil(v)) vals.push(v); }
    return aggregate(a, vals, rows.length, { type: M.type(arg), dp: aggDp(a, M.dp(arg)), signed: !UNSIGNED_AGGS.has(a) && M.signed(arg) });
  };
  M.evalTotal = (n, rows) => {
    if (!n) return null;
    if (isN(n)) return n.n;
    if (isAgg(n)) return M.aggOver(n.agg, n.args[0], rows).v;
    if (isF(n)) return null;
    const vals = n.args.map(a => M.evalTotal(a, rows));
    if (vals.some(isNil)) return null;
    const v = fns[n.fn].op(...vals);
    return isNil(v) ? null : v;
  };
  /* a single value of an expression as a cell: { v, html, csv, cls } */
  M.valueCell = (v, n) => {
    const t = M.type(n);
    if (isNil(v)) return { v: null, html: "—", csv: "", cls: t === "text" ? "t" : "" };
    if (t === "text") return { v: String(v), html: esc(v), csv: String(v), cls: "t" };
    if (t === "bool") return { v: v ? 1 : 0, html: v ? "yes" : "no", csv: v ? "true" : "false", cls: "" };
    const dp = M.dp(n), sg = M.signed(n);
    if (isFn(n) && fns[n.fn].span && isN(n.args[1]))
      return { v, html: `${fmtNum(v, dp)} – ${fmtNum(v + n.args[1].n, dp)}`, csv: `${plain(v, dp)} – ${plain(v + n.args[1].n, dp)}`, cls: "" };
    return { v, html: fmtNum(v, dp, sg), csv: plain(v, dp), cls: sg ? (v > 0 ? "up" : v < 0 ? "down" : "") : "" };
  };
  M.rowCell = (c, r) => {
    const cell = M.valueCell(M.evalRow(c.expr, r), c.expr);
    if (isF(c.expr) && FIELD[c.expr.f].html) cell.html = FIELD[c.expr.f].html(r);
    return cell;
  };
  /* a column over some rows: a group's, the summary's, or the footer's */
  M.cell = (c, rows) => {
    if (c.agg === null) return M.valueCell(M.evalTotal(c.expr, rows), c.expr);
    const x = M.aggOver(c.agg, c.expr, rows);
    x.cls = c.agg === "mode" && M.type(c.expr) === "text" ? "t" : "";
    return x;
  };

  /* ---- building ---- */
  M.firstEmpty = (n, path = []) => {
    if (!n) return path;
    for (let i = 0; i < (n.args || []).length; i++) { const p = M.firstEmpty(n.args[i], path.concat(i)); if (p) return p; }
    return null;
  };
  M.at = (n, path) => path.reduce((x, i) => x && x.args[i], n);
  M.setAt = (n, path, v) => {
    if (!path.length) return v;
    const args = n.args.slice();
    args[path[0]] = M.setAt(args[path[0]], path.slice(1), v);
    return Object.assign({}, n, { args });
  };
  /* what may fill the slot at path: level "row" | "total" | "any", and the types it takes.
     rowOnly: a group column's expression, which reads one row */
  M.slot = (expr, path, rowOnly) => {
    const any = aggregating && !rowOnly;
    let level = any ? "any" : "row", types = any ? TYPES.concat("rows") : TYPES, node = expr;
    for (const i of path) {
      if (isAgg(node)) { level = "row"; types = AGG_ACCEPTS(node.agg); }
      else {
        types = fns[node.fn].args[i];
        // outside any aggregation an expression is all row values or all totals
        if (level === "any") level = node.args.map((a, k) => k === i ? null : M.level(a)).find(Boolean) || "any";
      }
      node = node.args[i];
    }
    return { level, types, root: path.length === 0 };
  };
  /* everything that fits a slot: fields, functions (ƒ), aggregations (their symbol), a typed number */
  M.candidates = (slot, q) => {
    const out = [];
    if (q && /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(q) && slot.types.includes("num")) out.push({ kind: "num", n: +q, text: q, mark: "#" });
    if (slot.level !== "total")
      for (const F of fields) if (slot.types.includes(F.type)) out.push({ kind: "field", f: F.key, text: F.label, group: "Fields" });
    for (const name of Object.keys(fns))
      if (slot.types.includes(fns[name].out)) out.push({ kind: "fn", fn: name, text: name, mark: "ƒ", group: "Functions" });
    if (aggregating && slot.level !== "row")
      for (const a of Object.keys(AGGS)) {
        if (a === "none" || !AGG_ACCEPTS(a).length) continue;
        // at the top any aggregation (it becomes the column's); inside, only those giving one number
        if (slot.root || (AGGS[a].inner && slot.types.includes("num")))
          out.push({ kind: "agg", agg: a, text: AGGS[a].label, mark: AGGS[a].sym, group: "Aggregations" });
      }
    return out;
  };
  M.nodeFor = item => item.kind === "field" ? { f: item.f } : item.kind === "num" ? { n: item.n }
    : item.kind === "fn" ? { fn: item.fn, args: fns[item.fn].args.map(() => null) } : { agg: item.agg, args: [null] };
  /* every part of an expression, for editing: picking one empties its slot */
  M.parts = (n, path = [], out = []) => {
    if (!n) return out;
    out.push({ kind: "part", path, text: M.full(n),
      mark: isAgg(n) ? AGGS[n.agg].sym : isFn(n) ? "ƒ" : isN(n) ? "#" : "" });
    (n.args || []).forEach((a, i) => M.parts(a, path.concat(i), out));
    return out;
  };

  /* a finished expression as a column: a top aggregation becomes the column's own; an expression
     holding aggregations is computed on totals; a row expression returns agg undefined, meaning
     the aggregation is still to be chosen */
  M.normalize = expr => {
    if (aggregating && isAgg(expr) && !M.hasAgg(expr.args[0])) return { expr: expr.args[0], agg: expr.agg };
    if (aggregating && (M.hasAgg(expr) || M.level(expr) === null)) return { expr, agg: null };
    if (!aggregating && isAgg(expr)) return { expr: expr.args[0], agg: expr.agg };
    return { expr, agg: undefined };
  };

  /* ---- text form: "DIVIDE(SUM(machine), SUM(human))", fields by key or label, * for Rows ---- */
  M.parse = str => {
    let i = 0;
    const ws = () => { while (i < str.length && /\s/.test(str[i])) i++; };
    const node = () => {
      ws();
      const j = i;
      while (i < str.length && !"(),".includes(str[i])) i++;
      const name = str.slice(j, i).trim();
      ws();
      if (str[i] === "(") {
        i++; ws();
        const args = [];
        if (str[i] !== ")") for (;;) { args.push(node()); ws(); if (str[i] === ",") { i++; continue; } break; }
        if (str[i] !== ")") throw new Error(`Expected ) in "${str}"`);
        i++;
        const fn = Object.keys(fns).find(k => norm(k) === norm(name));
        if (fn) {
          if (args.length !== fns[fn].args.length) throw new Error(`${fn} takes ${fns[fn].args.length} argument(s)`);
          return { fn, args };
        }
        // by its name in the full form first (RANGE), then by key (range)
        const keys = Object.keys(AGGS).filter(k => k !== "none");
        const a = keys.find(k => norm(AGGS[k].fn) === norm(name)) || keys.find(k => k === norm(name));
        if (a) { if (args.length !== 1) throw new Error(`${AGGS[a].fn} takes 1 argument`); return { agg: a, args }; }
        throw new Error(`Unknown function "${name}"`);
      }
      if (/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(name)) return { n: +name };
      const F = FIELD[name] || fields.find(G => norm(G.label) === norm(name));
      if (!F) throw new Error(`Unknown field "${name}"`);
      return { f: F.key };
    };
    const n = node();
    ws();
    if (i < str.length) throw new Error(`Unexpected "${str.slice(i)}"`);
    return n;
  };
  /* a column from a default-column spec: a text expression, or { expr, agg } */
  M.column = spec => {
    if (typeof spec !== "string") {
      const expr = typeof spec.expr === "string" ? M.parse(spec.expr) : spec.expr;
      return Object.assign({ expr, agg: spec.agg === undefined ? M.defaultAgg(M.type(expr)) : spec.agg }, spec.name ? { name: spec.name } : {});
    }
    const c = M.normalize(M.parse(spec));
    if (c.agg === undefined) c.agg = M.defaultAgg(M.type(c.expr));
    return c;
  };
  M.valid = n => !!n && (isN(n) ? typeof n.n === "number" : isF(n) ? !!FIELD[n.f]
    : isFn(n) ? !!fns[n.fn] && Array.isArray(n.args) && n.args.length === fns[n.fn].args.length && n.args.every(M.valid)
    : isAgg(n) ? !!AGGS[n.agg] && Array.isArray(n.args) && n.args.length === 1 && M.valid(n.args[0]) : false);
  M.validGroup = g => !!g && M.valid(g.expr) && M.level(g.expr) === "row" && TYPES.includes(M.type(g.expr));
  M.validCol = c => !!c && M.valid(c.expr) && (c.agg === null ? aggregating : !!AGGS[c.agg] && M.aggsFor(M.type(c.expr)).includes(c.agg));
  return M;
}

/* ---------- fuzzy matching: runs of matches, and matches starting a word, rank first ---------- */
function fuzzy(q, text) {
  const t = text.toLowerCase();
  let score = 0, j = 0, run = 0;
  for (const ch of q) {
    if (ch === " ") { run = 0; continue; }
    const k = t.indexOf(ch, j);
    if (k < 0) return -1;
    run = k === j ? run + 1 : 1;
    score += run + (k === 0 || /[\s·(_−\-–]/.test(t[k - 1]) ? 4 : 0) - Math.min(3, (k - j) * .1);
    j = k + 1;
  }
  return score - t.length * .01;
}
const fuzzyList = (q, items) => q ? items.map(c => ({ c, s: fuzzy(q, c.text) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s).map(x => x.c) : items;

/* text as text, numbers as numbers, and a missing value last either way */
function cmpv(x, y, dir) {
  const none = v => v === null || v === undefined;
  if (none(x) || none(y)) return none(x) - none(y);
  return dir * (typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y), undefined, { numeric: true }) : x - y);
}
function sortBy(list, key, dir) {
  const keys = new Map(list.map(x => [x, key(x)]));
  return list.sort((a, b) => cmpv(keys.get(a), keys.get(b), dir));
}

/* =================================== the DOM part =================================== */
const ICON_COPY = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>`;
const ICON_DONE = ICON_COPY.replace("</svg>", `<path d="m9 14 2 2 4-4"/></svg>`);

const CSS = `
:where(:root){
  --dt-surface:#fff; --dt-surface-2:#f4f6f8; --dt-ink:#16202a; --dt-ink-2:#566570; --dt-ink-3:#8a98a3;
  --dt-line:#dde3e7; --dt-line-strong:#b9c5cc; --dt-accent:#0d7a87; --dt-accent-soft:#dcedef;
  --dt-up:#237a52; --dt-down:#b03a2e; --dt-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 22px -12px rgba(0,0,0,.3);
  --dt-mono:ui-monospace,SFMono-Regular,Menlo,monospace; --dt-sans:system-ui,-apple-system,"Segoe UI",sans-serif;
}
@media (prefers-color-scheme:dark){:where(:root:not([data-theme="light"])){
  --dt-surface:#141c22; --dt-surface-2:#1a242b; --dt-ink:#e7eef2; --dt-ink-2:#93a4b0; --dt-ink-3:#6d7f8b;
  --dt-line:#26333b; --dt-line-strong:#39484f; --dt-accent:#4bcfdf; --dt-accent-soft:#11323a;
  --dt-up:#4cc08a; --dt-down:#e8705f; --dt-shadow:0 1px 2px rgba(0,0,0,.4),0 10px 26px -16px rgba(0,0,0,.8);
}}
:where(:root[data-theme="dark"]){
  --dt-surface:#141c22; --dt-surface-2:#1a242b; --dt-ink:#e7eef2; --dt-ink-2:#93a4b0; --dt-ink-3:#6d7f8b;
  --dt-line:#26333b; --dt-line-strong:#39484f; --dt-accent:#4bcfdf; --dt-accent-soft:#11323a;
  --dt-up:#4cc08a; --dt-down:#e8705f; --dt-shadow:0 1px 2px rgba(0,0,0,.4),0 10px 26px -16px rgba(0,0,0,.8);
}
.dt{font-family:var(--dt-sans); font-size:12.5px; color:var(--dt-ink)}
.dt *{box-sizing:border-box}
.dt-head{display:flex; align-items:center; gap:8px; margin-bottom:6px; min-height:24px}
.dt-title{font-size:13px; font-weight:600; margin:0}
.dt-count{color:var(--dt-ink-3); font-size:11.5px; font-variant-numeric:tabular-nums}
.dt-find{position:relative; margin-left:auto}
.dt-find input{width:180px; font:inherit; font-size:11.5px; color:var(--dt-ink); background:var(--dt-surface);
  border:1px dashed var(--dt-line-strong); border-radius:5px; padding:3px 8px; outline:none}
.dt-find input:hover,.dt-find input:focus{border-style:solid; border-color:var(--dt-accent)}
.dt-list{position:absolute; z-index:60; right:0; top:calc(100% + 3px); min-width:300px; max-width:480px; max-height:340px;
  overflow:auto; background:var(--dt-surface); border:1px solid var(--dt-line-strong); border-radius:6px;
  box-shadow:var(--dt-shadow); padding:4px 0; text-align:left}
.dt-list[hidden]{display:none}
.dt-exprline{font-family:var(--dt-mono); font-size:11.5px; padding:5px 10px 6px; border-bottom:1px solid var(--dt-line);
  margin-bottom:3px; word-break:break-word; color:var(--dt-ink-2)}
.dt-part{cursor:pointer; color:var(--dt-ink); border-radius:2px}
.dt-part:hover{text-decoration:line-through; color:var(--dt-down)}
.dt-slot{color:var(--dt-ink-3)}
.dt-slot.cur{color:var(--dt-accent); background:var(--dt-accent-soft); border-radius:2px; padding:0 2px; font-weight:600}
.dt-grp{font-size:10px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; color:var(--dt-ink-3); padding:6px 10px 2px}
.dt-it{display:flex; gap:8px; align-items:baseline; padding:4px 10px; cursor:pointer; white-space:nowrap; font-size:12px}
.dt-it:hover{background:var(--dt-surface-2)}
.dt-it.on{background:var(--dt-accent-soft)}
.dt-it .dt-nm{overflow:hidden; text-overflow:ellipsis}
.dt-mark{font-family:var(--dt-mono); font-size:11px; color:var(--dt-accent); min-width:34px; flex:none}
.dt-it.reset,.dt-it.sep{border-top:1px dashed var(--dt-line); margin-top:3px; padding-top:6px}
.dt-it.reset{color:var(--dt-ink-3)}
.dt-nomatch{padding:6px 10px; color:var(--dt-ink-3); font-size:12px}
.dt-copy{display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; padding:0;
  border:1px solid transparent; border-radius:5px; background:none; color:var(--dt-ink-2); cursor:pointer}
.dt-copy:hover{border-color:var(--dt-line-strong); color:var(--dt-ink)}
.dt-copy.done{color:var(--dt-up)}
.dt-body{overflow:auto; max-height:var(--dt-max-height,none)}
.dt table{border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums}
.dt th,.dt td{padding:4px 8px; border-bottom:1px solid var(--dt-line); text-align:right; white-space:nowrap}
.dt th.t,.dt td.t{text-align:left}
.dt thead th{font-weight:500; color:var(--dt-ink-2); font-size:11.5px; user-select:none; vertical-align:bottom;
  position:sticky; top:0; background:var(--dt-surface); z-index:1}
.dt th[data-cid]{cursor:grab}
.dt th[data-cid]:hover{color:var(--dt-ink)}
.dt th.csel{color:var(--dt-ink); background:var(--dt-accent-soft); box-shadow:inset 0 -2px var(--dt-accent)}
.dt th.dropbefore{box-shadow:inset 2px 0 var(--dt-accent)}
.dt th.dropafter{box-shadow:inset -2px 0 var(--dt-accent)}
.dt td.up{color:var(--dt-up)}
.dt td.down{color:var(--dt-down)}
.dt tbody tr:hover td{background:var(--dt-surface-2)}
.dt tbody tr.dt-click{cursor:pointer}
.dt tfoot td{border-top:1px solid var(--dt-line-strong); border-bottom:none; font-weight:500; padding-top:6px;
  position:sticky; bottom:0; background:var(--dt-surface)}
.dt-unit{color:var(--dt-ink-3); font-size:10.5px; margin-left:3px; font-weight:400}
.dt button.dt-agg{font-family:var(--dt-mono); font-size:10px; font-weight:500; color:var(--dt-accent); background:var(--dt-surface);
  border:1px solid var(--dt-line); border-radius:3px; padding:0 4px; margin-right:5px; line-height:15px; min-width:18px;
  vertical-align:1px; cursor:pointer}
.dt button.dt-agg.off{color:var(--dt-ink-3); border-style:dashed}
.dt button.dt-agg:hover{border-color:var(--dt-accent)}
.dt button.dt-caret{background:none; border:none; padding:0 2px; margin-left:3px; font-size:8px; line-height:1;
  color:var(--dt-line-strong); vertical-align:1px; cursor:pointer}
.dt button.dt-caret:hover{color:var(--dt-ink-2)}
.dt button.dt-caret.on{color:var(--dt-ink)}
.dt-empty{color:var(--dt-ink-3); padding:14px 0; text-align:center}
.dt-sum .dt-srow{display:flex; align-items:baseline; gap:10px; padding:5px 3px; border-bottom:1px solid var(--dt-line);
  cursor:grab; position:relative; user-select:none}
.dt-sum .dt-srow:last-child{border-bottom:none}
.dt-sum .dt-srow.csel{background:var(--dt-accent-soft); box-shadow:inset 2px 0 var(--dt-accent)}
.dt-sum .dt-srow.dropbefore::before,.dt-sum .dt-srow.dropafter::after{content:""; position:absolute; left:0; right:0;
  height:2px; background:var(--dt-accent); pointer-events:none}
.dt-sum .dt-srow.dropbefore::before{top:-1px}
.dt-sum .dt-srow.dropafter::after{bottom:-1px}
.dt-sum .dt-sl{color:var(--dt-ink-2)}
.dt .dt-named{font-style:italic}
.dt input.dt-rename{font:inherit; font-size:inherit; color:var(--dt-ink); background:var(--dt-surface); border:1px solid var(--dt-accent);
  border-radius:3px; padding:0 4px; outline:none; min-width:6ch}
.dt td.dt-pvcol{cursor:zoom-in}
.dt tbody tr.dt-pvon td{background:var(--dt-accent-soft)}
.dt-pv{position:fixed; z-index:70; width:min(var(--dt-pv-width,460px),calc(100vw - 24px)); background:var(--dt-surface); color:var(--dt-ink);
  border:1px solid var(--dt-line-strong); border-radius:8px; box-shadow:var(--dt-shadow); overflow:hidden; pointer-events:none;
  font-family:var(--dt-sans); font-size:12.5px}
.dt-pv[hidden]{display:none}
.dt-pv.pin{pointer-events:auto}
.dt-pv .dt-pvimg{position:relative; aspect-ratio:var(--dt-pv-aspect,4/3); background:#000}
.dt-pv img,.dt-pv svg{position:absolute; inset:0; width:100%; height:100%; display:block; object-fit:contain}
.dt-pv img[hidden],.dt-pv .dt-pvnone[hidden]{display:none}
.dt-pv .dt-pvnone{position:absolute; inset:0; display:grid; place-items:center; color:#ccc}
.dt-pv .dt-pvcap{padding:7px 10px 9px; line-height:1.45; font-variant-numeric:tabular-nums; white-space:pre-line}
.dt-pv .dt-pvcap:empty{display:none}
.dt-sum .dt-sv{margin-left:auto; text-align:right; font-family:var(--dt-mono); font-size:12px; font-variant-numeric:tabular-nums; white-space:nowrap}
.dt-sum .dt-sv.up{color:var(--dt-up)} .dt-sum .dt-sv.down{color:var(--dt-down)}
.dt-menu{position:fixed; z-index:70; display:flex; flex-direction:column; min-width:190px; max-height:min(420px,70vh); overflow:auto;
  background:var(--dt-surface); border:1px solid var(--dt-line-strong); border-radius:6px; box-shadow:var(--dt-shadow);
  padding:4px 0; font-family:var(--dt-sans)}
.dt-menu[hidden]{display:none}
.dt-menu button{border:none; border-radius:0; background:none; text-align:left; font:inherit; font-size:12px; padding:4px 10px;
  display:flex; gap:10px; align-items:baseline; color:var(--dt-ink); cursor:pointer}
.dt-menu button:hover{background:var(--dt-surface-2)}
.dt-menu button.on{background:var(--dt-accent-soft)}
.dt-menu b{font-family:var(--dt-mono); font-size:11px; font-weight:500; color:var(--dt-accent); min-width:34px}
`;

let COLID = 0, SETUP = false, MENU = null, MENUFOR = null, ACTIVE = null, DRAG = null;
let PV = null;   // the image preview: { el, img, svg, none, cap, T, row, pin }
const SEL = { T: null, ids: new Set(), anchor: null };      // picked columns: one table at a time
const TABLES = new Set();

function setup() {
  if (SETUP) return;
  SETUP = true;
  const st = document.createElement("style");
  st.id = "datatable-css";
  st.textContent = CSS;
  document.head.appendChild(st);
  MENU = document.createElement("div");
  MENU.className = "dt-menu"; MENU.hidden = true;
  document.body.appendChild(MENU);
  MENU.addEventListener("click", e => {
    const b = e.target.closest("[data-agg]");
    if (!b || !MENUFOR) return;
    const { T, ids } = MENUFOR, k = b.dataset.agg;
    setCols(T, T.cols.map(c => Object.assign({}, c)));
    for (const c of T.cols) if (ids.has(c.id) && c.agg !== null && T.M.aggsFor(T.M.type(c.expr)).includes(k)) c.agg = k;
    save(T); closeMenu(); render(T);
  });
  // the table last clicked in takes Delete, Cmd/Ctrl-Z and Esc
  document.addEventListener("pointerdown", e => {
    if (!MENU.hidden && !MENU.contains(e.target) && !e.target.closest(".dt-agg")) closeMenu();
    let hit = null;
    for (const T of TABLES) if (T.el.contains(e.target)) hit = T;
    if (!MENU.contains(e.target)) ACTIVE = hit;
  }, true);
  addEventListener("scroll", e => { if (!MENU.hidden && !MENU.contains(e.target)) closeMenu(); }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && PV && PV.pin && !(e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) {
      e.preventDefault(); e.stopPropagation(); hidePreview(true); return;
    }
    const T = ACTIVE;
    if (!T || !document.contains(T.el)) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
    if ((e.key === "Delete" || e.key === "Backspace") && SEL.T === T && SEL.ids.size) {
      e.preventDefault();
      setCols(T, T.cols.filter(c => !SEL.ids.has(c.id)), T.groups.filter(g => !SEL.ids.has(g.id)));
      SEL.ids = new Set(); render(T);
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && T.undo.length) {
      e.preventDefault();
      const u = T.undo.pop();
      T.cols = u.cols; T.groups = u.groups; save(T);
      SEL.ids = new Set(); render(T);
    } else if ((e.key === "Enter" || e.key === "F2") && SEL.T === T && SEL.ids.size === 1) {
      e.preventDefault();
      startRename(T, [...SEL.ids][0]);
    } else if (e.key === "Escape") {
      if (!MENU.hidden) closeMenu();
      else if (SEL.T === T && SEL.ids.size) { SEL.ids = new Set(); render(T); }
    }
  });
}
const closeMenu = () => { if (MENU) MENU.hidden = true; MENUFOR = null; };

/* columns have ids c1, c2…; group columns (what a "groups" table groups by) g1, g2… */
const named = c => typeof c.name === "string" && c.name ? { name: c.name } : {};
const newCol = c => Object.assign({ id: "c" + ++COLID, expr: c.expr, agg: c.agg }, named(c));
const newGroup = g => Object.assign({ id: "g" + ++COLID, expr: g.expr }, named(g));
const isG = id => id[0] === "g";
const canGroup = T => T.M.kind === "groups" && !T.groupLock;
const storeKey = T => "datatable:" + T.id;
function save(T) {
  if (!T.id) return;
  const cols = T.cols.map(c => Object.assign({ expr: c.expr, agg: c.agg }, named(c)));
  const v = canGroup(T) ? { cols, groups: T.groups.map(g => Object.assign({ expr: g.expr }, named(g))) } : cols;
  try { localStorage.setItem(storeKey(T), JSON.stringify(v)); } catch (e) {}
}
/* { cols, groups }: groups is null when there are none saved */
function load(T) {
  if (!T.id) return null;
  try {
    const s = JSON.parse(localStorage.getItem(storeKey(T)) || "null"), list = Array.isArray(s) ? s : s && s.cols;
    if (Array.isArray(list)) return {
      cols: list.filter(c => T.M.validCol(c)).map(newCol),
      groups: canGroup(T) && Array.isArray(s.groups) ? s.groups.filter(g => T.M.validGroup(g)).map(newGroup) : null,
    };
  } catch (e) {}
  return null;
}
/* every change to the columns goes through here, so Cmd/Ctrl-Z can put them back */
function setCols(T, list, groups) {
  T.undo.push({ cols: T.cols.map(c => Object.assign({}, c)), groups: T.groups.map(g => Object.assign({}, g)) });
  if (T.undo.length > 100) T.undo.shift();
  T.cols = list;
  if (groups) T.groups = groups;
  save(T);
}
const picked = (T, id) => SEL.T === T && SEL.ids.has(id);

function create(el, opts) {
  setup();
  const M = makeModel(opts);
  const T = { el, opts, M, id: opts.id, rows: opts.rows || [], sort: null, undo: [], shown: [] };
  T.defaults = () => (opts.columns || []).map(s => newCol(M.column(s)));
  /* group: "site" | ["site", "BIN(machine, 10)"] | { by, lock } | { key: row => …, header, label } (fixed) */
  const g = M.kind === "groups" ? opts.group : null;
  T.fixed = g && typeof g.key === "function"
    ? { id: "g0", key: g.key, header: g.header || "Group", label: g.label || (k => isNil(k) || k === "" ? "—" : String(k)) } : null;
  T.groupLock = !!T.fixed || !!(g && g.lock);
  const by = !g || T.fixed ? [] : typeof g === "string" || Array.isArray(g) ? [].concat(g) : [].concat(g.by || []);
  T.defaultGroups = () => by.map(x => newGroup(typeof x === "string" ? { expr: M.parse(x) }
    : { expr: typeof x.expr === "string" ? M.parse(x.expr) : x.expr, name: x.name }));
  const saved = load(T);
  T.cols = saved ? saved.cols : T.defaults();
  T.groups = saved && saved.groups ? saved.groups : T.defaultGroups();
  T.find = freshFind();
  TABLES.add(T);
  el.classList.add("dt", "dt-" + M.kind);
  el.innerHTML = `<div class="dt-head">${opts.title ? `<h3 class="dt-title">${esc(opts.title)}</h3>` : ""}<span class="dt-count"></span>`
    + `<div class="dt-find"><input type="text" placeholder="Add a ${noun(T)}" aria-label="Add a ${noun(T)}" spellcheck="false" autocomplete="off">`
    + `<div class="dt-list" hidden></div></div>`
    + `<button type="button" class="dt-copy" title="Copy CSV" aria-label="Copy CSV">${ICON_COPY}</button></div>`
    + `<div class="dt-body"></div>`;
  T.input = el.querySelector(".dt-find input");
  T.list = el.querySelector(".dt-list");
  T.body = el.querySelector(".dt-body");
  T.count = el.querySelector(".dt-count");
  wireFinder(T);
  wireBody(T);
  const copy = el.querySelector(".dt-copy");
  copy.addEventListener("click", async () => {
    const text = csv(T);
    let ok = true;
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
      ta.remove();
    }
    if (!ok) return;
    copy.innerHTML = ICON_DONE; copy.classList.add("done");
    clearTimeout(copy._t);
    copy._t = setTimeout(() => { copy.innerHTML = ICON_COPY; copy.classList.remove("done"); }, 1200);
  });
  render(T);
  return {
    el, model: M,
    setRows(rows) { T.rows = rows || []; if (PV && PV.T === T && PV.row && !T.rows.includes(PV.row)) hidePreview(true); render(T); },
    closePreview() { if (PV && PV.T === T) hidePreview(true); },
    /* show a row's preview from outside the table (a chart's point, say): pin keeps it open; null hides
       an unpinned preview. The same Esc and click-again rules apply. */
    previewRow(r, event, pin) {
      if (!T.opts.preview) return;
      if (r == null) hidePreview();
      else if (pin && PV && PV.pin === r) hidePreview(true);
      else showPreview(T, r, event, !!pin);
    },
    render() { render(T); },
    columns() { return T.cols.map(c => Object.assign({ expr: M.full(c.expr), agg: c.agg }, named(c))); },
    groups() { return T.groups.map(g => Object.assign({ expr: M.full(g.expr) }, named(g))); },
    resetColumns() { setCols(T, T.defaults(), canGroup(T) ? T.defaultGroups() : undefined); render(T); },
    csv() { return csv(T); },
    destroy() { TABLES.delete(T); if (ACTIVE === T) ACTIVE = null; if (SEL.T === T) SEL.T = null; el.innerHTML = ""; },
  };
}

/* ---------- rendering ---------- */
function render(T) {
  const k = T.M.kind;
  if (k === "rows") renderRows(T); else if (k === "groups") renderGroups(T); else renderSummary(T);
}
const caret = (dir, id) => `<button type="button" class="dt-caret${dir ? " on" : ""}" data-sort="${esc(id)}" title="Sort" aria-label="Sort">${dir < 0 ? "▼" : "▲"}</button>`;
const aggBtn = c => c.agg === null ? "" : `<button type="button" class="dt-agg${c.agg === "none" ? " off" : ""}" title="${esc(AGGS[c.agg].label)}" aria-label="Aggregation: ${esc(AGGS[c.agg].label)}">${AGGS[c.agg].sym}</button>`;
function head(T, c) {
  const M = T.M, on = T.sort && T.sort.id === c.id;
  const text = M.type(c.expr) === "text" && (M.kind === "rows" || c.agg === "mode");
  const cls = [text ? "t" : "", picked(T, c.id) ? "csel" : ""].filter(Boolean).join(" ");
  return `<th draggable="true" data-cid="${c.id}"${cls ? ` class="${cls}"` : ""} title="${esc(M.colFull(c))}">`
    + aggBtn(c) + colName(T, c) + caret(on && T.sort.dir, c.id) + `</th>`;
}
/* a user's name for a column shows in italics; otherwise the expression's short form */
const colName = (T, c) => `<span class="dt-hname${c.name ? " dt-named" : ""}">${esc(c.name || T.M.colShort(c))}</span>`;
const td = x =>`<td${x.cls ? ` class="${x.cls}"` : ""}>${x.html}</td>`;

function renderRows(T) {
  const M = T.M, cols = T.cols, list = T.rows.slice();
  const sc = T.sort && cols.find(c => c.id === T.sort.id);
  if (sc) sortBy(list, r => M.rowCell(sc, r).v, T.sort.dir);
  T.sorted = list;
  const limit = T.opts.limit === undefined ? 500 : T.opts.limit;
  const shown = T.shown = list.slice(0, limit);
  T.count.textContent = list.length > shown.length ? `${fmtNum(shown.length, 0)} of ${fmtNum(list.length, 0)}` : fmtNum(list.length, 0);
  if (!cols.length) { T.body.innerHTML = `<div class="dt-empty">No columns</div>`; return; }
  const click = !!T.opts.onRowClick, pvc = cols.map(c => isPreviewCol(T.opts.preview, c));
  let h = `<table><thead><tr>${cols.map(c => head(T, c)).join("")}</tr></thead><tbody>`;
  shown.forEach((r, i) => {
    const extra = T.opts.rowClass ? T.opts.rowClass(r) : "";
    const cls = [click ? "dt-click" : "", PV && PV.pin === r && PV.T === T ? "dt-pvon" : "", extra].filter(Boolean).join(" ");
    h += `<tr data-i="${i}"${cls ? ` class="${cls}"` : ""}>${cols.map((c, k) => {
      const x = M.rowCell(c, r);
      return td(pvc[k] ? Object.assign({}, x, { cls: [x.cls, "dt-pvcol"].filter(Boolean).join(" ") }) : x);
    }).join("")}</tr>`;
  });
  if (!shown.length) h += `<tr><td colspan="${cols.length}" class="dt-empty">No rows</td></tr>`;
  h += `</tbody>`;
  // the footer covers every row given, not only the ones shown
  if (cols.some(c => c.agg !== "none"))
    h += `<tfoot><tr>${cols.map(c => c.agg === "none" ? `<td></td>` : td(M.cell(c, list))).join("")}</tr></tfoot>`;
  T.body.innerHTML = h + `</table>`;
}

/* the group levels: each reads a value from a row and shows it as a cell */
function levelsOf(T) {
  const M = T.M, f = T.fixed;
  if (f) return [{ id: f.id, header: f.header, value: f.key,
    cell: k => { const t = f.label(k); return { v: isNil(k) ? null : k, html: esc(t), csv: t }; } }];
  return T.groups.map(g => ({ id: g.id, g, header: M.colPlain(g), value: r => M.evalRow(g.expr, r), cell: v => M.valueCell(v, g.expr) }));
}
/* one entry per distinct combination of group values, in order of those values unless sorted */
function groupEntries(T) {
  const M = T.M, cols = T.cols, levels = levelsOf(T), map = new Map();
  for (const r of T.rows) {
    const vals = levels.map(L => { const v = L.value(r); return isNil(v) ? null : v; }), k = JSON.stringify(vals);
    let e = map.get(k);
    if (!e) map.set(k, e = { vals, rows: [] });
    e.rows.push(r);
  }
  const entries = [...map.values()];
  for (const e of entries) {
    e.gcells = levels.map((L, i) => L.cell(e.vals[i]));
    e.cells = cols.map(c => M.cell(c, e.rows));
    e.key = levels.length === 1 ? e.vals[0] : levels.length ? e.vals : null;   // what onRowClick and rowClass get
  }
  entries.sort((a, b) => { for (let i = 0; i < levels.length; i++) { const d = cmpv(a.gcells[i].v, b.gcells[i].v, 1); if (d) return d; } return 0; });
  const s = T.sort;
  if (s) {
    const gi = levels.findIndex(L => L.id === s.id), ci = cols.findIndex(c => c.id === s.id);
    if (gi >= 0) sortBy(entries, e => e.gcells[gi].v, s.dir);
    else if (ci >= 0) sortBy(entries, e => e.cells[ci].v, s.dir);
  }
  return { levels, entries };
}
function ghead(T, L) {
  const on = T.sort && T.sort.id === L.id, car = caret(on && T.sort.dir, L.id);
  if (!L.g) return `<th class="t">${esc(L.header)}${car}</th>`;
  const title = ` title="${esc(T.M.full(L.g.expr))}"`;
  if (T.groupLock) return `<th class="t"${title}>${colName(T, L.g)}${car}</th>`;
  return `<th draggable="true" data-cid="${L.id}" class="t${picked(T, L.id) ? " csel" : ""}"${title}>${colName(T, L.g)}${car}</th>`;
}
function renderGroups(T) {
  const cols = T.cols, { levels, entries } = groupEntries(T);
  T.keys = entries.map(e => e.key);
  T.groupRows = entries.map(e => e.rows);
  T.count.textContent = "";
  const click = !!T.opts.onRowClick;
  let h = `<table><thead><tr>${levels.map(L => ghead(T, L)).join("")}${cols.map(c => head(T, c)).join("")}</tr></thead><tbody>`;
  entries.forEach((e, i) => {
    const extra = T.opts.rowClass ? T.opts.rowClass(e.key, e.rows) : "";
    const cls = [click ? "dt-click" : "", extra].filter(Boolean).join(" ");
    h += `<tr data-i="${i}"${cls ? ` class="${cls}"` : ""}>${e.gcells.map(x => `<td class="t">${x.html}</td>`).join("")}${e.cells.map(td).join("")}</tr>`;
  });
  if (!entries.length) h += `<tr><td colspan="${levels.length + cols.length || 1}" class="dt-empty">No rows</td></tr>`;
  T.body.innerHTML = h + `</tbody></table>`;
}

function renderSummary(T) {
  const M = T.M;
  T.count.textContent = "";
  T.body.innerHTML = `<div class="dt-sum">` + (T.cols.map(c => {
    const x = M.cell(c, T.rows);
    return `<div class="dt-srow${picked(T, c.id) ? " csel" : ""}" draggable="true" data-cid="${c.id}" title="${esc(M.colFull(c))}">`
      + `<span class="dt-sl">${aggBtn(c)}${colName(T, c)}</span><span class="dt-sv${x.cls === "up" || x.cls === "down" ? " " + x.cls : ""}">${x.html}</span></div>`;
  }).join("") || `<div class="dt-empty">No statistics</div>`) + `</div>`;
}

/* ---------- CSV: the columns as shown, every row given, the footer when it's on ---------- */
function csv(T) {
  const M = T.M, cols = T.cols;
  const q = s => /[",\n\r]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : String(s);
  const line = cells => cells.map(q).join(",");
  const out = [];
  if (M.kind === "summary") {
    out.push(line(["Statistic", "Value"]));
    for (const c of cols) out.push(line([M.colPlain(c), M.cell(c, T.rows).csv]));
  } else if (M.kind === "groups") {
    const { levels, entries } = groupEntries(T);
    out.push(line(levels.map(L => L.header).concat(cols.map(M.colPlain))));
    for (const e of entries) out.push(line(e.gcells.map(x => x.csv).concat(e.cells.map(x => x.csv))));
  } else {
    render(T);
    out.push(line(cols.map(M.colPlain)));
    for (const r of T.sorted) out.push(line(cols.map(c => M.rowCell(c, r).csv)));
    if (cols.some(c => c.agg !== "none")) out.push(line(cols.map(c => c.agg === "none" ? "" : M.cell(c, T.sorted).csv)));
  }
  return out.join("\n");
}

/* ---------- picking, sorting, aggregation menu, dragging ---------- */
function pick(T, id, ev) {
  const prev = SEL.T;
  // columns or group columns, not both
  if (SEL.T !== T || [...SEL.ids].some(x => isG(x) !== isG(id))) { SEL.T = T; SEL.ids = new Set(); SEL.anchor = null; }
  const ids = (isG(id) ? T.groups : T.cols).map(c => c.id), a = ids.indexOf(SEL.anchor), b = ids.indexOf(id);
  if (ev.shiftKey && a >= 0) {
    if (!(ev.metaKey || ev.ctrlKey)) SEL.ids = new Set();
    for (let k = Math.min(a, b); k <= Math.max(a, b); k++) SEL.ids.add(ids[k]);
  } else if (ev.metaKey || ev.ctrlKey) { if (!SEL.ids.delete(id)) SEL.ids.add(id); SEL.anchor = id; }
  else { SEL.ids = SEL.ids.size === 1 && SEL.ids.has(id) ? new Set() : new Set([id]); SEL.anchor = id; }
  if (prev && prev !== T) render(prev);
  render(T);
}
function openMenu(btn, T, id) {
  const c = T.cols.find(x => x.id === id);
  if (!c) return;
  MENUFOR = { T, ids: picked(T, id) ? new Set(SEL.ids) : new Set([id]) };
  MENU.innerHTML = T.M.aggsFor(T.M.type(c.expr)).map(k =>
    `<button type="button" data-agg="${k}"${k === c.agg ? ' class="on"' : ""}><b>${AGGS[k].sym}</b>${esc(AGGS[k].label)}</button>`).join("");
  MENU.hidden = false;
  const b = btn.getBoundingClientRect(), r = MENU.getBoundingClientRect();
  MENU.style.left = Math.max(8, Math.min(b.left, innerWidth - r.width - 8)) + "px";
  MENU.style.top = (b.bottom + r.height + 4 > innerHeight ? Math.max(8, b.top - r.height - 4) : b.bottom + 4) + "px";
}
/* renaming in place: Enter (or leaving the box) keeps the name, Esc drops it; an empty name, or
   the expression's own short form, goes back to the automatic one */
function startRename(T, id) {
  const list = isG(id) ? T.groups : T.cols, c = list.find(x => x.id === id), host = T.body.querySelector(`[data-cid="${id}"]`);
  const span = host && host.querySelector(".dt-hname");
  if (!c || !span) return;
  host.draggable = false;
  const inp = document.createElement("input");
  inp.className = "dt-rename";
  inp.value = c.name || T.M.short(c.expr);
  inp.setAttribute("aria-label", isG(id) ? "Group name" : T.M.kind === "summary" ? "Statistic name" : "Column name");
  inp.size = Math.max(6, inp.value.length + 2);
  span.replaceWith(inp);
  inp.focus(); inp.select();
  let done = false;
  const finish = keep => {
    if (done) return;
    done = true;
    const v = inp.value.trim(), name = !v || v === T.M.short(c.expr) ? undefined : v;
    if (keep && name !== c.name) {
      const next = list.map(x => {
        if (x.id !== id) return x;
        const y = Object.assign({}, x);
        if (name) y.name = name; else delete y.name;
        return y;
      });
      if (isG(id)) setCols(T, T.cols, next); else setCols(T, next);
    }
    render(T);
  };
  inp.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  inp.addEventListener("input", () => { inp.size = Math.max(6, inp.value.length + 2); });
  for (const ev of ["click", "dblclick", "pointerdown", "dragstart"]) inp.addEventListener(ev, e => e.stopPropagation());
  inp.addEventListener("blur", () => finish(true));
}
function moveCols(T, ids, before) {
  const grp = [...ids].some(isG), all = grp ? T.groups : T.cols, moving = all.filter(c => ids.has(c.id)), rest = all.filter(c => !ids.has(c.id));
  let at = before === null ? rest.length : rest.findIndex(c => c.id === before);
  if (at < 0) at = rest.length;
  const next = rest.slice(0, at).concat(moving, rest.slice(at));
  if (next.every((c, k) => c === all[k])) return;
  if (grp) setCols(T, T.cols, next); else setCols(T, next);
  render(T);
}
/* ---------- image preview ("rows" tables with opts.preview) ----------
   Hovering a cell of the preview field's column shows that row's image beside the cursor; clicking the
   cell pins it (the touch path), clicking again or Esc unpins. The column is found by its expression,
   so it works wherever the user moves it, and nowhere once it is removed. */
const isPreviewCol = (pv, c) => !!pv && !!c && c.agg !== null && !!c.expr && c.expr.f === pv.field;
/* SVG for annotations in 0..1 image coordinates, drawn at the image's pixel size W × H:
   { type: "point", u, v, color }, { type: "line", u1, v1, u2, v2 }, { type: "box", u, v, w, h, color } */
function previewMarks(marks, W, H) {
  const n = x => Number.isFinite(+x) ? +(+x).toFixed(2) : 0, col = c => esc(c || "#ffd400");
  const ok = m => m && typeof m === "object";
  const lines = (marks || []).filter(m => ok(m) && m.type === "line").map(m => {
    const a = `x1="${n(m.u1 * W)}" y1="${n(m.v1 * H)}" x2="${n(m.u2 * W)}" y2="${n(m.v2 * H)}"`;
    return `<line ${a} stroke="#000" stroke-opacity=".6" stroke-width="4"/><line ${a} stroke="#fff" stroke-width="2" stroke-dasharray="5 4"/>`;
  });
  const boxes = (marks || []).filter(m => ok(m) && m.type === "box").map(m => {
    const a = `x="${n(m.u * W)}" y="${n(m.v * H)}" width="${n(m.w * W)}" height="${n(m.h * H)}"`;
    return `<rect ${a} fill="none" stroke="#000" stroke-width="5"/><rect ${a} fill="none" stroke="${col(m.color)}" stroke-width="2.5"/>`;
  });
  const points = (marks || []).filter(m => ok(m) && m.type === "point").map(m => {
    const x = n(m.u * W), y = n(m.v * H);
    return `<circle cx="${x}" cy="${y}" r="9" fill="none" stroke="#000" stroke-width="5"/>`
      + `<circle cx="${x}" cy="${y}" r="9" fill="none" stroke="${col(m.color)}" stroke-width="2.5"/>`
      + `<circle cx="${x}" cy="${y}" r="1.6" fill="#fff" stroke="#000" stroke-width="1"/>`;
  });
  return lines.concat(boxes, points).join("");
}
function previewEl() {
  if (PV) return PV;
  const el = document.createElement("div");
  el.className = "dt-pv"; el.hidden = true;
  el.innerHTML = `<div class="dt-pvimg"><img alt=""><svg aria-hidden="true"></svg><div class="dt-pvnone" hidden>No preview</div></div><div class="dt-pvcap"></div>`;
  document.body.appendChild(el);
  PV = { el, img: el.querySelector("img"), svg: el.querySelector("svg"), none: el.querySelector(".dt-pvnone"), cap: el.querySelector(".dt-pvcap"), T: null, row: null, pin: null };
  const drawMarks = () => {
    const W = PV.img.naturalWidth || 1, H = PV.img.naturalHeight || 1, pv = PV.T && PV.T.opts.preview;
    PV.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    PV.svg.innerHTML = pv && pv.marks && PV.row ? previewMarks(pv.marks(PV.row), W, H) : "";
  };
  PV.draw = drawMarks;
  PV.img.addEventListener("load", () => { PV.none.hidden = true; PV.img.hidden = false; drawMarks(); });
  PV.img.addEventListener("error", () => { PV.none.hidden = false; PV.img.hidden = true; PV.svg.innerHTML = ""; });
  return PV;
}
function placePreview(e) {
  const el = PV.el, w = el.offsetWidth, h = el.offsetHeight, gap = 18, vw = innerWidth, vh = innerHeight;
  let x = e.clientX + gap;
  if (x + w > vw - 8) x = e.clientX - gap - w;
  if (x < 8) x = Math.max(8, (vw - w) / 2);
  const y = Math.min(Math.max(8, e.clientY - h / 2), vh - h - 8);
  el.style.left = x + "px"; el.style.top = Math.max(8, y) + "px";
}
function showPreview(T, r, e, pin) {
  const P = previewEl(), pv = T.opts.preview;
  if (P.pin && !pin) return;
  const repaint = P.pin || pin ? (P.T || T) : null;
  P.pin = pin ? r : null;
  if (P.row !== r || P.T !== T) {
    P.T = T; P.row = r;
    const src = pv.src(r);
    P.svg.innerHTML = "";
    if (src) {
      P.none.hidden = true; P.img.hidden = false; P.img.src = src;
      if (P.img.complete && P.img.naturalWidth) P.draw();   // already loaded: no load event comes
    }
    else { P.img.removeAttribute("src"); P.img.hidden = true; P.none.hidden = false; }
    const cap = pv.caption ? pv.caption(r) : "";
    P.cap.textContent = cap == null ? "" : String(cap);
  }
  P.el.classList.toggle("pin", !!pin);
  P.el.hidden = false;
  if (e) placePreview(e);
  if (repaint) { render(repaint); if (repaint !== T) render(T); }
}
function hidePreview(unpin) {
  if (!PV || (PV.pin && !unpin)) return;
  const was = PV.pin ? PV.T : null;
  PV.pin = null; PV.row = null; PV.el.hidden = true; PV.el.classList.remove("pin");
  if (was) render(was);
}
function wirePreview(T) {
  const box = T.body;
  const rowAt = target => {
    const cell = target.closest && target.closest("td.dt-pvcol"), tr = cell && cell.closest("tbody tr[data-i]");
    return tr ? T.shown[+tr.dataset.i] : null;
  };
  box.addEventListener("mouseover", e => { const r = rowAt(e.target); if (r) showPreview(T, r, e); else hidePreview(); });
  box.addEventListener("mousemove", e => { if (PV && !PV.pin && !PV.el.hidden && PV.T === T) placePreview(e); });
  box.addEventListener("mouseleave", () => hidePreview());
  box.addEventListener("click", e => {
    const r = rowAt(e.target);
    if (!r) return;
    if (PV && PV.pin === r) hidePreview(true); else showPreview(T, r, e, true);
  });
}

function wireBody(T) {
  const box = T.body, vertical = T.M.kind === "summary";
  if (T.opts.preview && T.M.kind === "rows") wirePreview(T);
  box.addEventListener("click", e => {
    const car = e.target.closest(".dt-caret");
    if (car) {
      const id = car.dataset.sort;
      T.sort = { id, dir: T.sort && T.sort.id === id ? -T.sort.dir : 1 };   // new column ascending, same one flips
      render(T); return;
    }
    const h = e.target.closest("[data-cid]");
    if (h) {
      const ab = e.target.closest(".dt-agg");
      if (ab) { if (MENUFOR && MENUFOR.T === T && !MENU.hidden) closeMenu(); else openMenu(ab, T, h.dataset.cid); return; }
      if (e.detail > 1) return;                    // the second click of a double-click edits instead
      pick(T, h.dataset.cid, e); return;
    }
    const tr = e.target.closest("tbody tr[data-i]");
    if (tr && T.opts.onRowClick) {
      const i = +tr.dataset.i;
      if (T.M.kind === "rows") T.opts.onRowClick(T.shown[i], e);
      else T.opts.onRowClick(T.keys[i], e, T.groupRows[i]);
    }
  });
  box.addEventListener("dblclick", e => {
    const h = e.target.closest("[data-cid]");
    if (!h || e.target.closest(".dt-agg, .dt-caret")) return;
    const id = h.dataset.cid, c = (isG(id) ? T.groups : T.cols).find(x => x.id === id);
    if (c) startEdit(T, c, isG(id));
  });
  box.addEventListener("dragstart", e => {
    const h = e.target.closest("[data-cid]");
    if (!h) return;
    const cid = h.dataset.cid;
    // marked by hand: re-rendering now would take the dragged element away and end the drag
    if (!picked(T, cid)) {
      if (SEL.T && SEL.T !== T) { const p = SEL.T; SEL.T = null; render(p); }
      SEL.T = T; SEL.ids = new Set([cid]); SEL.anchor = cid;
      for (const x of box.querySelectorAll("[data-cid].csel")) x.classList.remove("csel");
      h.classList.add("csel");
    }
    DRAG = { T, ids: new Set(SEL.ids), grp: isG(cid) };
    e.dataTransfer.setData("application/x-dt-column", cid);
    e.dataTransfer.effectAllowed = "move";
  });
  // a column drops among the columns, a group column among the group columns
  const target = e => {
    const h = e.target.closest("[data-cid]");
    if (!h || isG(h.dataset.cid) !== DRAG.grp) return null;
    const b = h.getBoundingClientRect();
    return { h, after: vertical ? e.clientY > b.top + b.height / 2 : e.clientX > b.left + b.width / 2 };
  };
  const unmark = () => { for (const x of box.querySelectorAll(".dropbefore,.dropafter")) x.classList.remove("dropbefore", "dropafter"); };
  box.addEventListener("dragover", e => {
    if (!DRAG || DRAG.T !== T) return;
    const g = target(e);
    if (!g) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    unmark(); g.h.classList.add(g.after ? "dropafter" : "dropbefore");
  });
  box.addEventListener("dragleave", e => { if (!box.contains(e.relatedTarget)) unmark(); });
  box.addEventListener("drop", e => {
    if (!DRAG || DRAG.T !== T) return;
    const g = target(e);
    unmark();
    if (!g) return;
    e.preventDefault();
    const ids = (DRAG.grp ? T.groups : T.cols).map(c => c.id);
    let k = ids.indexOf(g.h.dataset.cid) + (g.after ? 1 : 0);
    while (k < ids.length && DRAG.ids.has(ids[k])) k++;     // just past the block being moved
    const moving = DRAG.ids;
    DRAG = null;
    moveCols(T, moving, k < ids.length ? ids[k] : null);
  });
  box.addEventListener("dragend", () => { DRAG = null; unmark(); });
}

/* ---------- the finder: adds columns, builds expressions, edits a column ----------
   expr: the expression so far (null at the start); hist: earlier exprs, for Backspace;
   aggStep: the expression is finished and its aggregation is being picked;
   editId/oldAgg: the column being edited, and its aggregation to keep when it still fits;
   group: the column being edited is a group column, whose expression reads one row */
const freshFind = () => ({ expr: null, hist: [], aggStep: false, editId: null, oldAgg: null, group: false, items: [], on: -1 });
/* what the finder calls one item: a summary lists statistics, the other tables have columns */
const noun = T => T.M.kind === "summary" ? "statistic" : "column";
const placeholder = (T, S) => S.aggStep ? "Aggregate by" : !S.editId ? `Add a ${noun(T)}` : S.group ? "Edit group" : `Edit ${noun(T)}`;

function exprHtml(M, n, path, cur) {
  const p = path.join("."), isCur = cur && cur.join(".") === p;
  if (!n) return `<span class="dt-slot${isCur ? " cur" : ""}">▢</span>`;
  if (M.isF(n) || M.isN(n)) return `<span class="dt-part" data-path="${p}">${esc(M.full(n))}</span>`;
  const name = M.isAgg(n) ? AGGS[n.agg].fn : n.fn;
  return `<span class="dt-part" data-path="${p}">${esc(name)}</span>(`
    + n.args.map((a, i) => exprHtml(M, a, path.concat(i), cur)).join(", ") + `)`;
}

function findRun(T) {
  const M = T.M, S = T.find, q = T.input.value.trim(), ql = q.toLowerCase();
  let line = "", items;
  if (S.aggStep) {
    line = `<span class="dt-slot cur">▢</span>(${exprHtml(M, S.expr, [], null)})`;
    items = fuzzyList(ql, (AGG_BY_TYPE[M.type(S.expr)] || []).map(a => ({ kind: "aggpick", agg: a, text: AGGS[a].label, mark: AGGS[a].sym })));
    if (canGroup(T) && !S.editId && (!ql || fuzzy(ql, "group by") >= 0)) items.push({ kind: "groupby", text: "Group by", mark: "by" });
    S.on = items.length ? 0 : -1;                  // Enter takes the first
  } else {
    const path = M.firstEmpty(S.expr);
    if (S.expr) line = exprHtml(M, S.expr, [], path);
    if (path) {
      items = fuzzyList(ql, M.candidates(M.slot(S.expr, path, S.group), q));
      const reset = `Restore default ${noun(T)}s`;
      if (!S.expr && !S.editId && (!ql || fuzzy(ql, reset.toLowerCase()) >= 0)) items.push({ kind: "reset", text: reset });
    } else {                                        // editing, nothing emptied yet
      items = fuzzyList(ql, M.parts(S.expr));
      const rename = `Rename ${S.group ? "group" : noun(T)}`;
      if (!ql || fuzzy(ql, rename.toLowerCase()) >= 0) items.push({ kind: "rename", text: rename });
    }
    S.on = ql && items.length ? 0 : -1;
  }
  S.items = items;
  let h = line ? `<div class="dt-exprline">${line}</div>` : "", grp = null;
  items.forEach((c, k) => {
    if (!ql && c.group && c.group !== grp) { grp = c.group; h += `<div class="dt-grp">${grp}</div>`; }
    h += `<div class="dt-it${c.kind === "reset" ? " reset" : c.kind === "groupby" ? " sep" : ""}${k === S.on ? " on" : ""}" data-k="${k}">`
      + (c.mark !== undefined ? `<span class="dt-mark">${esc(c.mark)}</span>` : "")
      + `<span class="dt-nm">${esc(c.text)}</span></div>`;
  });
  if (!items.length) h += `<div class="dt-nomatch">No match</div>`;
  T.list.innerHTML = h;
  T.list.hidden = false;
  // hangs left from the box's right edge, unless that would run off the page
  T.list.style.left = ""; T.list.style.right = "";
  if (T.list.getBoundingClientRect().left < 8) { T.list.style.left = "0"; T.list.style.right = "auto"; }
}
function findReset(T, keepOpen) {
  T.find = freshFind();
  T.input.value = "";
  T.input.placeholder = placeholder(T, T.find);
  if (keepOpen) findRun(T);
}
function startEdit(T, c, group) {
  const M = T.M;
  T.find = Object.assign(freshFind(), {
    expr: !group && M.aggregating && c.agg ? { agg: c.agg, args: [c.expr] } : c.expr,
    editId: c.id, oldAgg: group ? null : c.agg, group: !!group,
  });
  T.input.value = "";
  T.input.placeholder = placeholder(T, T.find);
  if (document.activeElement === T.input) findRun(T); else T.input.focus();
}
function findPick(T, k) {
  const M = T.M, S = T.find, c = S.items[k];
  if (!c) return;
  if (c.kind === "reset") { setCols(T, T.defaults(), canGroup(T) ? T.defaultGroups() : undefined); SEL.ids = new Set(); findReset(T, true); render(T); return; }
  if (c.kind === "rename") { const id = S.editId; findReset(T, false); T.input.blur(); startRename(T, id); return; }
  if (c.kind === "aggpick") return commit(T, S.expr, c.agg);
  if (c.kind === "groupby") return commitGroup(T, S.expr);
  S.hist.push(S.expr);
  if (c.kind === "part") S.expr = M.setAt(S.expr, c.path, null);
  else S.expr = M.setAt(S.expr, M.firstEmpty(S.expr), M.nodeFor(c));
  T.input.value = "";
  if (M.firstEmpty(S.expr)) findRun(T); else finish(T);
}
function finish(T) {
  const M = T.M, S = T.find;
  if (S.group) return commitGroup(T, S.expr);
  const col = M.normalize(S.expr);
  if (col.agg !== undefined) return commit(T, col.expr, col.agg);
  const type = M.type(col.expr), list = M.aggsFor(type);
  if (S.editId && list.includes(S.oldAgg)) return commit(T, col.expr, S.oldAgg);
  if (!M.aggregating) return commit(T, col.expr, "none");
  if (list.length === 1) return commit(T, col.expr, list[0]);
  S.aggStep = true;
  T.input.value = "";
  T.input.placeholder = placeholder(T, S);
  findRun(T);
}
function commit(T, expr, agg) {
  const S = T.find;
  if (S.editId) {
    setCols(T, T.cols.map(c => c.id === S.editId ? Object.assign({}, c, { expr, agg }) : c));   // a name stays
  } else {
    // after the picked columns when some are picked, else at the end
    const nc = newCol({ expr, agg });
    const at = afterPicked(T, T.cols);
    setCols(T, T.cols.slice(0, at).concat([nc], T.cols.slice(at)));
  }
  committed(T);
}
/* a new or edited group column */
function commitGroup(T, expr) {
  const S = T.find;
  if (S.editId) setCols(T, T.cols, T.groups.map(g => g.id === S.editId ? Object.assign({}, g, { expr }) : g));
  else {
    const at = afterPicked(T, T.groups);
    setCols(T, T.cols, T.groups.slice(0, at).concat([newGroup({ expr })], T.groups.slice(at)));
  }
  committed(T);
}
const afterPicked = (T, list) => {
  const i = SEL.T === T ? Math.max(-1, ...list.map((x, k) => SEL.ids.has(x.id) ? k : -1)) : -1;
  return i >= 0 ? i + 1 : list.length;
};
function committed(T) {
  const wasEdit = !!T.find.editId;
  findReset(T, !wasEdit);
  if (wasEdit) T.input.blur();
  render(T);
}
function wireFinder(T) {
  const inp = T.input, box = T.list;
  inp.addEventListener("input", () => findRun(T));
  inp.addEventListener("focus", () => findRun(T));
  inp.addEventListener("blur", () => { box.hidden = true; findReset(T, false); });
  inp.addEventListener("keydown", ev => {
    const S = T.find, n = S.items.length;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!n) return;
      S.on = S.on < 0 ? (ev.key === "ArrowDown" ? 0 : n - 1) : (S.on + (ev.key === "ArrowDown" ? 1 : -1) + n) % n;
      box.querySelectorAll(".dt-it").forEach((x, i) => x.classList.toggle("on", i === S.on));
      const on = box.querySelector(".dt-it.on");
      if (on) on.scrollIntoView({ block: "nearest" });
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (S.on < 0 && inp.value.trim() && n) S.on = 0;
      if (S.on >= 0) findPick(T, S.on);
    } else if (ev.key === "Escape") {
      // an edit is dropped; otherwise back to the start, then out of the box
      ev.preventDefault(); ev.stopPropagation();
      if (S.editId) { findReset(T, false); inp.blur(); }
      else if (S.expr || S.aggStep || inp.value) findReset(T, true);
      else inp.blur();
    } else if (ev.key === "Backspace" && !inp.value && (S.hist.length || S.aggStep)) {
      // undo the last fill (from the aggregation step, that returns to the expression)
      ev.preventDefault();
      S.aggStep = false;
      if (S.hist.length) S.expr = S.hist.pop();
      inp.placeholder = placeholder(T, S);
      findRun(T);
    }
  });
  box.addEventListener("pointerdown", ev => ev.preventDefault());     // keep the focus in the box
  box.addEventListener("click", ev => {
    const part = ev.target.closest(".dt-exprline [data-path]");
    if (part) {
      const S = T.find, path = part.dataset.path === "" ? [] : part.dataset.path.split(".").map(Number);
      S.hist.push(S.expr);
      S.aggStep = false;
      S.expr = T.M.setAt(S.expr, path, null);
      inp.value = "";
      inp.placeholder = placeholder(T, S);
      findRun(T);
      return;
    }
    const it = ev.target.closest(".dt-it");
    if (it) findPick(T, +it.dataset.k);
  });
}

return { create, makeModel, aggregate, fuzzy, AGGS, AGG_BY_TYPE, FUNCTIONS: FNS, isPreviewCol, previewMarks };
});
