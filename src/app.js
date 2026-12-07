// SPDX-License-Identifier: GPL-3.0-only
// The VZ-1 editor: every MENU 1 parameter of a voice, every MENU 2 parameter of an operation, a library of 64 + 64,
// .syx files in and out, and the synth over Web MIDI (Casio's System Exclusive: vz.js). Plain modules, no build step.
import * as vz from "./vz.js";

const V = vz.voice, O = vz.op;
const S = {                                    // the editor's state
    voice: vz.initVoice(), op: vz.initOp(), bank: vz.newBank(), bankName: "(INIT)",
    tab: "voice", mod: 0, step: { 8: 0 }, libSel: { kind: "voice", i: 0 },
    access: null, out: null, inp: null, ch: 0, area: 0x40, auto: true, sound: true, vol: 70,
    hist: [], fut: [], lastPush: 0, refresh: [],
    envPos: null, posDraw: [], posFrame: 0,     // the playheads: where each note is in each envelope (the built-in sound)
};
const MIDI_GAP_MS = 120;                       // live sending: at most one dump per this (a voice is 680 bytes)

// ---- small DOM helpers ------------------------------------------------------------------------------------------------
function h(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") e.className = v;
        else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
        else if (k in e && typeof v !== "string") e[k] = v;
        else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
}
const $ = (id) => document.getElementById(id);
const card = (title, cls, ...kids) => h("section", { class: "card " + (cls || "") }, h("h2", {}, ...[].concat(title)), ...kids);
const onRefresh = (fn) => { S.refresh.push(fn); fn(); };
function status(msg, err) { const s = $("status"); s.textContent = msg; s.className = "status" + (err ? " err" : ""); }
const buf = (kind) => (kind === "op" ? S.op : S.voice);

// ---- changes: undo, refresh, live send, saved in the browser ---------------------------------------------------------
function pushUndo() {
    const now = performance.now();
    if (now - S.lastPush > 600) S.hist.push({ voice: S.voice.slice(), op: S.op.slice() });
    if (S.hist.length > 200) S.hist.shift();
    S.lastPush = now; S.fut = [];
}
function change(kind, fn, rebuild) {
    pushUndo();
    fn();
    if (rebuild) render(); else refreshAll();
    sendLive(kind);
    persist();
}
function refreshAll() { for (const f of S.refresh) f(); updateActions(); soundVoice(); }
function undo(redo) {
    const from = redo ? S.fut : S.hist, to = redo ? S.hist : S.fut;
    if (!from.length) return;
    to.push({ voice: S.voice.slice(), op: S.op.slice() });
    const st = from.pop();
    S.voice = st.voice; S.op = st.op; S.lastPush = 0;
    render(); sendLive("voice"); sendLive("op"); persist();
}

// ---- controls bound to a parameter (vz.js): a slider and its value, a list, a switch --------------------------------
function ctl(kind, p, opts = {}) {
    const label = opts.label ?? p.label;
    const set = (x) => change(kind, () => p.set(buf(kind), Math.max(p.min, Math.min(p.max, x))), opts.rebuild);
    if (p.bool) {
        const box = h("input", { type: "checkbox", onchange: () => set(box.checked ? 1 : 0) });
        const row = h("div", { class: "ctl chk" }, h("label", {}, label), h("span", {}, box));
        onRefresh(() => { box.checked = !!p.get(buf(kind)); });
        return row;
    }
    if (p.names) {
        const sel = h("select", { onchange: () => set(+sel.value) }, p.names.map((n, i) => h("option", { value: p.min + i }, n)));
        const row = h("div", { class: "ctl sel" }, h("label", {}, label), sel);
        onRefresh(() => { sel.value = p.get(buf(kind)); });
        return row;
    }
    const range = h("input", { type: "range", min: p.min, max: p.max, step: 1, "aria-label": label, oninput: () => set(+range.value) });
    const val = h("span", { class: "val" });
    val.addEventListener("wheel", (e) => { e.preventDefault(); set(p.get(buf(kind)) + (e.deltaY < 0 ? 1 : -1)); }, { passive: false });
    const row = h("div", { class: "ctl" }, h("label", { title: label }, label), range, val);
    onRefresh(() => {
        const x = p.get(buf(kind));
        if (document.activeElement !== range) range.value = x;
        val.textContent = opts.fmt ? opts.fmt(x) : p.fmt ? p.fmt(x) : x;
    });
    return row;
}
function num(kind, p, cls) {                      // a number box in a table
    const n = h("input", { type: "number", min: p.min, max: p.max, class: cls, "aria-label": p.label,
        onchange: () => change(kind, () => p.set(buf(kind), Math.max(p.min, Math.min(p.max, +n.value || 0)))) });
    onRefresh(() => { if (document.activeElement !== n) n.value = p.get(buf(kind)); });
    return n;
}
function check(kind, p) {
    const b = h("input", { type: "checkbox", "aria-label": p.label, onchange: () => change(kind, () => p.set(buf(kind), b.checked ? 1 : 0)) });
    onRefresh(() => { b.checked = !!p.get(buf(kind)); });
    return b;
}

// ---- graphs -------------------------------------------------------------------------------------------------------------
const C = { lcd: "#b7c45f", dim: "#4f5a2a", grid: "#2c3420", acc: "#ffaa28", txt: "#8b9299",
    pos: "rgba(255, 69, 200, 0.75)" };   // pos: the playheads (magenta: no other mark is), a little translucent
function canvas(w, h2, cls = "graph") {        // w: the width until the page lays it out; then the element's own
    const c = h("canvas", { class: cls, style: `height:${h2}px` });
    const cv = { c, g: c.getContext("2d"), w, h: h2, draw: null };
    const size = (cw) => {
        const dpr = window.devicePixelRatio || 1;
        cv.w = Math.max(60, Math.round(cw || w));
        c.width = cv.w * dpr; c.height = h2 * dpr;
        cv.g.setTransform(dpr, 0, 0, dpr, 0, 0);
        cv.draw?.();
    };
    size(w);
    new ResizeObserver((es) => { const cw = es[0].contentRect.width; if (cw && Math.round(cw) !== cv.w) size(cw); }).observe(c);
    return cv;
}
const mouse = (cv, e) => { const r = cv.c.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.w / r.width, y: (e.clientY - r.top) * cv.h / r.height }; };
function dragger(cv, pick, move) {               // pointer drag: pick(x, y) -> a handle or null, move(handle, x, y)
    let d = null;
    cv.c.addEventListener("pointerdown", (e) => { d = pick(mouse(cv, e)); if (d) { cv.c.setPointerCapture(e.pointerId); move(d, mouse(cv, e)); } });
    cv.c.addEventListener("pointermove", (e) => { if (d) move(d, mouse(cv, e)); });
    cv.c.addEventListener("pointerup", () => { d = null; });
}
function gridLines(cv, rows) {
    const { g, w, h: hh } = cv;
    g.clearRect(0, 0, w, hh);
    g.strokeStyle = C.grid; g.lineWidth = 1;
    for (let i = 1; i < rows; i++) { const y = Math.round(10 + (hh - 20) * i / rows) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
}

// an envelope (e 0..7: a module's DCA; 8: the DCO): its steps up to END, the SUSTAIN hold, drag a point (rate, level)
const STEP_W = (r) => 6 + (99 - r) * 0.58;
function envGraph(e) {
    const cv = canvas(560, 160), top = 12, bot = cv.h - 12;
    const yOf = e === 8 ? (l) => (top + bot) / 2 - l * (bot - top) / 126 : (l) => bot - l * (bot - top) / 99;
    const lOf = e === 8 ? (y) => Math.round(((top + bot) / 2 - y) * 126 / (bot - top)) : (y) => Math.round((bot - y) * 99 / (bot - top));
    const points = () => {
        const v = S.voice, end = V.end.get(v, e), ss = V.sustain.get(v, e), pts = [];
        let x = 14;
        pts.push({ x, y: yOf(0), s: -1 });
        for (let s = 0; s <= end; s++) {
            const w = STEP_W(V.rate(e, s).get(v)) * cv.w / 600, y = yOf(V.level(e, s).get(v));
            x += w; pts.push({ x, y, s, w });
            if (s === ss && s < end) { x += 30 * cv.w / 600; pts.push({ x, y, s: -2 }); }
        }
        return pts;
    };
    const draw = () => {
        const { g } = cv, pts = points(), ss = V.sustain.get(S.voice, e);
        gridLines(cv, 4);
        if (e === 8) { g.strokeStyle = C.dim; g.beginPath(); g.moveTo(0, yOf(0) + 0.5); g.lineTo(cv.w, yOf(0) + 0.5); g.stroke(); }
        g.strokeStyle = C.lcd; g.lineWidth = 2; g.beginPath();
        pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.stroke();
        g.font = "10px monospace"; g.textAlign = "center";
        for (const p of pts) {
            if (p.s === -2) { g.setLineDash([3, 3]); g.strokeStyle = C.acc; g.lineWidth = 1; g.beginPath(); g.moveTo(p.x, top); g.lineTo(p.x, bot); g.stroke(); g.setLineDash([]); g.fillStyle = C.acc; g.fillText("SUS", p.x - 15 * cv.w / 600, top + 8); continue; }
            if (p.s < 0) continue;
            g.fillStyle = p.s === S.step[e] ? C.acc : C.lcd;
            g.beginPath(); g.arc(p.x, p.y, p.s === S.step[e] ? 5 : 3.5, 0, 7); g.fill();
            g.fillStyle = C.txt; g.fillText(String(p.s + 1) + (p.s === ss ? "" : ""), p.x, p.y < 26 ? p.y + 16 : p.y - 8);
        }
        const last = pts[pts.length - 1];
        g.fillStyle = C.txt; g.textAlign = "left"; g.fillText("END", Math.min(last.x + 6, cv.w - 24), last.y + 4);
        drawPos(g, pts, ss);
    };
    // the playheads: a dot where each note sounding is (S.envPos, vz_engine.h vz_env_pos: 0 none; else bits 10-11
    // the phase, 0 a step, 1 sustained, 2 held at the end, 3 the release's fade; 7-9 the step; 0-6 how far, 0..127,
    // by level: on the step's line). A little translucent: notes on the same spot show brighter.
    const drawPos = (g, pts, ss) => {
        const P = S.envPos;
        if (!P) return;
        const at = [];
        let hold = null;
        for (const p of pts) { if (p.s >= 0) at[p.s] = p; else if (p.s === -2) hold = p; }
        g.fillStyle = C.pos;
        for (let n = 0; n < 16; n++) {
            const f = P[e * 16 + n];
            if (!f) continue;
            const phase = f >> 10 & 3, s = f >> 7 & 7, k = (f & 127) / 127, b = at[s];
            if (!b) continue;                   // (past END: the voice changed and the note has not caught up)
            const a = s === 0 ? pts[0] : hold && s === ss + 1 ? hold : at[s - 1];
            let x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k;
            if (phase === 1 && s === ss && hold) { x = (b.x + hold.x) / 2; y = b.y; }   // sustained: in the hold
            else if (phase === 3) { x = b.x; y = b.y + (yOf(0) - b.y) * k; }            // the fade: down from the end
            g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill();
        }
    };
    dragger(cv, (m) => {
        let best = null, bd = 14;
        for (const p of points()) if (p.s >= 0) { const d = Math.hypot(p.x - m.x, p.y - m.y); if (d < bd) { bd = d; best = { s: p.s, x0: p.x - p.w }; } }
        if (best) { S.step[e] = best.s; pushUndo(); S.lastPush = performance.now() + 1e9; }   // (one undo step for the drag)
        return best;
    }, (d, m) => {
        const r = Math.round(99 - (Math.max(6, (m.x - d.x0) * 600 / cv.w) - 6) / 0.58), l = lOf(m.y);
        const rp = V.rate(e, d.s), lp = V.level(e, d.s);
        rp.set(S.voice, Math.max(0, Math.min(99, r)));
        lp.set(S.voice, Math.max(lp.min, Math.min(lp.max, l)));
        refreshAll(); sendLive("voice"); persist();
    });
    cv.c.addEventListener("pointerup", () => { S.lastPush = 0; });
    cv.draw = draw; onRefresh(draw); S.posDraw.push(draw);
    return cv.c;
}
function envTable(e) {                           // RATE, LEVEL, SUSTAIN, END, VEL RATE for the 8 steps
    const kind = "voice", cols = [...Array(8).keys()];
    const radio = (name, get, set, s) => {
        const r = h("input", { type: "radio", name, "aria-label": name + " " + (s + 1),
            onclick: () => change(kind, () => set(get() === s && name.startsWith("sus") ? -1 : s)) });
        onRefresh(() => { r.checked = get() === s; });
        return r;
    };
    const uid = "e" + e + "_" + Math.random().toString(36).slice(2, 7);
    const sus = () => V.sustain.get(S.voice, e), end = () => V.end.get(S.voice, e);
    const row = (name, cell, title) => h("tr", {}, h("th", { title }, name), cols.map((s) => h("td", { "data-s": s }, cell(s))));
    const t = h("table", { class: "steps" },
        h("tr", { class: "hd" }, h("th", {}, "STEP"), cols.map((s) => h("th", {}, s + 1))),
        row("RATE", (s) => num(kind, V.rate(e, s))),
        row("LEVEL", (s) => num(kind, V.level(e, s))),
        row("SUSTAIN", (s) => radio("sus" + uid, sus, (x) => V.sustain.set(S.voice, e, x), s), "Click again to clear"),
        row("END", (s) => radio("end" + uid, end, (x) => V.end.set(S.voice, e, x), s)),
        row("VEL RATE", (s) => check(kind, V.velRate(e, s)), "This step's rate follows MENU 1-17 VEL RATE"));
    onRefresh(() => {
        const en = end();
        t.querySelectorAll("td[data-s]").forEach((td) => {
            const s = +td.dataset.s;
            td.classList.toggle("past", s > en);
            td.classList.toggle("cur", s === S.step[e]);
        });
    });
    return t;
}

// a key follow curve (which 0 a module's DCA, 1 the DCO, 2 the rate): 6 points, drag them (key, level)
function kfGraph(which, m) {
    const cv = canvas(560, 120), max = which === 1 ? 63 : 99, l0 = 14, top = 10, bot = cv.h - 14;
    const xOf = (k) => l0 + k * (cv.w - 14 - l0) / 127, yOf = (l) => bot - l * (bot - top) / max;
    const pts = () => [...Array(6).keys()].map((i) => ({ i, x: xOf(V.kfKey(which, i, m).get(S.voice)), y: yOf(V.kfLevel(which, i, m).get(S.voice)) }));
    const draw = () => {
        const { g } = cv, p = pts();
        gridLines(cv, 4);
        g.fillStyle = C.txt; g.font = "10px monospace"; g.textAlign = "center";
        for (let o = 0; o <= 10; o += 2) g.fillText("C" + (o - 1), xOf(o * 12), cv.h - 2);
        g.strokeStyle = C.lcd; g.lineWidth = 2; g.beginPath(); g.moveTo(l0, p[0].y);
        p.forEach((q) => g.lineTo(q.x, q.y)); g.lineTo(cv.w - 14, p[5].y); g.stroke();
        p.forEach((q) => { g.fillStyle = C.lcd; g.beginPath(); g.arc(q.x, q.y, 4, 0, 7); g.fill(); g.fillStyle = C.txt; g.fillText(q.i + 1, q.x, q.y < 22 ? q.y + 15 : q.y - 7); });
    };
    dragger(cv, (mm) => {
        let best = null, bd = 14;
        for (const q of pts()) { const d = Math.hypot(q.x - mm.x, q.y - mm.y); if (d < bd) { bd = d; best = q.i; } }
        if (best !== null) pushUndo();
        return best === null ? null : { i: best };
    }, (d, mm) => {
        V.kfKey(which, d.i, m).set(S.voice, Math.max(0, Math.min(127, Math.round((mm.x - l0) * 127 / (cv.w - 14 - l0)))));
        V.kfLevel(which, d.i, m).set(S.voice, Math.max(0, Math.min(max, Math.round((bot - mm.y) * max / (bot - top)))));
        refreshAll(); sendLive("voice"); persist();
    });
    cv.draw = draw; onRefresh(draw);
    return cv.c;
}
function kfTable(which, m) {
    const cols = [...Array(6).keys()];
    const keyCell = (i) => {
        const p = V.kfKey(which, i, m), n = num("voice", p), lbl = h("div", { class: "val" });
        onRefresh(() => { lbl.textContent = vz.noteName(p.get(S.voice)); });
        return [n, lbl];
    };
    return h("table", { class: "steps" },
        h("tr", { class: "hd" }, h("th", {}, "POINT"), cols.map((i) => h("th", {}, i + 1))),
        h("tr", {}, h("th", {}, "KEY"), cols.map((i) => h("td", {}, keyCell(i)))),
        h("tr", {}, h("th", {}, which === 2 ? "RATE" : "LEVEL"), cols.map((i) => h("td", {}, num("voice", V.kfLevel(which, i, m))))));
}
function velGraph(curveP) {                      // the curve's shape (the firmware's estimate)
    const cv = canvas(150, 64, "graph small");
    const draw = () => {
        const { g } = cv, c = curveP.get(S.voice) - 1;
        gridLines(cv, 2);
        g.strokeStyle = C.lcd; g.lineWidth = 2; g.beginPath();
        for (let x = 0; x <= 127; x += 3) { const px = 8 + x * (cv.w - 16) / 127, py = cv.h - 8 - vz.velCurve(c, x) * (cv.h - 16); x ? g.lineTo(px, py) : g.moveTo(px, py); }
        g.stroke();
    };
    cv.draw = draw; onRefresh(draw);
    return cv.c;
}
const velBlock = (which, m) => h("div", { class: "velb" },
    ctl("voice", V.velCurve(which, m)), ctl("voice", V.velSens(which, m)), velGraph(V.velCurve(which, m)));

// ---- the VOICE page (MENU 1) ---------------------------------------------------------------------------------------------
function linesCard() {
    const rows = [0, 1, 2, 3].map((l) => {
        const mod = (m) => {
            const b = h("button", { class: "mod", title: "Click: edit M" + (m + 1) + ". Double-click: on / off",
                onclick: () => { S.mod = m; render(); },
                ondblclick: () => change("voice", () => V.on(m).set(S.voice, V.on(m).get(S.voice) ? 0 : 1)) },
                h("b", {}, "M" + (m + 1)), h("small", {}));
            onRefresh(() => {
                b.classList.toggle("off", !V.on(m).get(S.voice));
                b.classList.toggle("sel", m === S.mod);
                b.lastChild.textContent = vz.WAVES[V.wave(m).get(S.voice)];
            });
            return b;
        };
        const p = V.lineMode(l);
        const sel = h("select", { "aria-label": p.label, onchange: () => change("voice", () => p.set(S.voice, +sel.value)) },
            vz.LINE_MODES.map((n, i) => h("option", { value: i }, n)));
        onRefresh(() => { sel.value = p.get(S.voice); });
        let out;
        if (l < 3) {
            const ex = V.ext(l), box = check("voice", ex), txt = h("span", {});
            onRefresh(() => { txt.textContent = ex.get(S.voice) ? "EXT → M" + (2 * l + 4) + " (" + "BCD"[l] + ")" : "→ OUT"; });
            out = h("label", { class: "out", title: "EXT PHASE: line " + "ABC"[l] + " modulates line " + "BCD"[l] + "'s second module and is not heard" }, box, txt);
        } else out = h("span", { class: "out" }, "→ OUT");
        return h("div", { class: "lrow" }, h("span", { class: "ln" }, "ABCD"[l]), mod(2 * l), sel, mod(2 * l + 1), out);
    });
    return card(["LINES  (MENU 1-00)", h("span", { class: "tools" }, "click a module to edit it, double-click to switch it off")], "wide",
        h("div", { class: "lines" }, rows),
        h("p", { class: "note" }, "MIX: M1 + M2.  RING: M2 + M1 × M2.  PHASE: M1 modulates the phase of M2."));
}

function moduleCard() {
    const m = S.mod, k = "voice";
    const tabs = h("div", { class: "mtabs" }, [...Array(8).keys()].map((i) => {
        const b = h("button", { onclick: () => { S.mod = i; render(); } }, "M" + (i + 1));
        onRefresh(() => { b.classList.toggle("on", i === m); b.classList.toggle("off", !V.on(i).get(S.voice)); });
        return b;
    }));
    const copySel = h("select", { "aria-label": "Copy this module to", onchange: () => {
        const to = +copySel.value; copySel.value = "";
        if (to >= 0) change(k, () => vz.copyModule(S.voice, m, to));
    } }, h("option", { value: "" }, "COPY TO…"), [...Array(8).keys()].filter((i) => i !== m).map((i) => h("option", { value: i }, "M" + (i + 1))));
    const fixed = V.fix(m).get(S.voice);
    const readout = h("div", { class: "readout" });
    onRefresh(() => {
        readout.textContent = V.fix(m).get(S.voice)
            ? "FIXED " + V.fixedHz(S.voice, m).toFixed(2) + " Hz"
            : "DETUNE " + (V.detuneCents(S.voice, m) >= 0 ? "+" : "") + V.detuneCents(S.voice, m).toFixed(1) + " cents  (×" + (2 ** (V.detuneCents(S.voice, m) / 1200)).toFixed(3) + ")";
    });
    const harm = V.harmonic(m);
    return card(["MODULE M" + (m + 1), h("span", { class: "tools" }, copySel)], "full",
        tabs,
        h("div", { class: "grid2" },
            h("div", {},
                h("h3", {}, "OSCILLATOR  (1-01, 1-02)"),
                ctl(k, V.on(m), { label: "MODULE ON" }), ctl(k, V.wave(m), { label: "WAVE FORM" }),
                ctl(k, V.fix(m), { rebuild: true }),
                fixed ? [ctl(k, V.range(m)), ctl(k, V.octave(m)), ctl(k, V.note(m)), ctl(k, V.fine(m))]
                      : [ctl(k, harm, { fmt: (x) => (x ? x : "—"), label: "HARMONIC" }), ctl(k, V.polarity(m)), ctl(k, V.octave(m)), ctl(k, V.note(m)), ctl(k, V.fine(m))],
                readout,
                h("h3", {}, "AMPLITUDE  (1-10, 1-14)"),
                ctl(k, V.dcaDepth(m), { label: "ENV DEPTH" }), ctl(k, V.ampSens(m))),
            h("div", {},
                h("h3", {}, "DCA VELOCITY  (1-12)"), velBlock(0, m),
                h("h3", {}, "DCA KEY FOLLOW  (1-11)"), kfGraph(0, m), kfTable(0, m))),
        h("h3", {}, "DCA ENVELOPE  (1-09)  — drag a point: across for the rate, up and down for the level"),
        envGraph(m), envTable(m));
}

function voicePage() {
    const k = "voice";
    const name = h("input", { type: "text", maxlength: 12, spellcheck: false, "aria-label": "Voice name",
        oninput: () => change(k, () => V.name.set(S.voice, name.value.toUpperCase())) });
    onRefresh(() => { if (document.activeElement !== name) name.value = V.name.get(S.voice).trimEnd(); });
    return [
        card("VOICE  (1-18, 1-15, 1-08)", "", h("div", { class: "name" }, name),
            ctl(k, V.totalLevel), ctl(k, V.octaveShift)),
        linesCard(),
        moduleCard(),
        card("PITCH ENVELOPE  (DCO 1-03, 1-04)", "wide",
            h("div", { class: "grid2" }, ctl(k, V.dcoDepth, { label: "ENV DEPTH" }), ctl(k, V.dcoRange)),
            envGraph(8), envTable(8)),
        card("PITCH KEY FOLLOW & VELOCITY  (1-05, 1-06)", "", kfGraph(1, 0), kfTable(1, 0), h("h3", {}, "VELOCITY"), velBlock(1, 0)),
        card("VIBRATO  (1-07)", "", lfoCtl(0)),
        card("TREMOLO  (1-13)", "", lfoCtl(1)),
        card("RATE KEY FOLLOW  (1-16)", "", kfGraph(2, 0), kfTable(2, 0)),
        card("RATE VELOCITY  (1-17)", "", velBlock(2, 0),
            h("p", { class: "note" }, "Which steps follow it: the VEL RATE row of each envelope.")),
    ];
}
const lfoCtl = (t) => [ctl("voice", V.lfoWave(t)), ctl("voice", V.lfoDepth(t)), ctl("voice", V.lfoRate(t)), ctl("voice", V.lfoDelay(t)), ctl("voice", V.lfoMulti(t))];

// ---- the OPERATION page (MENU 2) ----------------------------------------------------------------------------------------
function opPage() {
    const k = "op";
    const name = h("input", { type: "text", maxlength: 12, spellcheck: false, "aria-label": "Operation name",
        oninput: () => change(k, () => O.name.set(S.op, name.value.toUpperCase())) });
    onRefresh(() => { if (document.activeElement !== name) name.value = O.name.get(S.op).trimEnd(); });
    const ka = () => O.keyAssign.get(S.op);
    const patchCard = (p) => {
        const vname = h("div", { class: "readout" });
        onRefresh(() => {
            const n = O.voiceNum(p).get(S.op), card2 = O.voiceBank(p).get(S.op);
            vname.textContent = (card2 ? "CRD " : "INT ") + "ABCDEFGH"[n >> 3] + "-" + ((n & 7) + 1) + "  " +
                (card2 ? "" : vz.voice.name.get(S.bank.voices[n]));
        });
        const copy = h("select", { "aria-label": "Copy this patch's settings to", onchange: () => {
            const to = +copy.value; copy.value = "";
            if (to >= 0) change(k, () => vz.copyPatch(S.op, p, to));
        } }, h("option", { value: "" }, "COPY TO…"), [0, 1, 2, 3].filter((i) => i !== p).map((i) => h("option", { value: i }, "PATCH " + (i + 1))));
        const ctlTable = h("table", { class: "ctlmap" },
            h("tr", {}, h("th", {}), vz.CTL_NAMES.map((n) => h("th", {}, n.replace("AFTER TOUCH", "A.TOUCH")))),
            h("tr", {}, h("th", { class: "r" }, "SENS"), [0, 1, 2, 3].map((c) => h("td", {}, num(k, O.ctlSens(p, c))))),
            vz.CTL_DEST.map((d, j) => h("tr", {}, h("th", { class: "r" }, d), [0, 1, 2, 3].map((c) => h("td", {}, check(k, O.ctlDest(p, c, j)))))));
        const own = p === 0 ? h("span", { style: "color:var(--dim);font-weight:normal", title: "The built-in sound plays as the VZ-1 plays NORMAL mode, with these settings: portamento, solo, pitch bend, the controllers, level, sustain pedal and vibrato / tremolo inverse" }, " · built-in sound") : "";
        return card(["PATCH " + (p + 1), own, h("span", { class: "tools" }, copy)], "",
            ctl(k, O.voiceBank(p)), ctl(k, O.voiceNum(p)), vname,
            ctl(k, O.level(p), { label: "LEVEL (2-07)" }), ctl(k, O.note(p), { label: "NOTE (2-08)" }), ctl(k, O.fine(p)),
            h("h3", {}, "PORTAMENTO / SOLO (2-01)"), ctl(k, O.portaMode(p), { label: "MODE" }), ctl(k, O.portaTime(p), { label: "TIME" }), ctl(k, O.solo(p)),
            h("h3", {}, "PITCH BEND (2-02)"), ctl(k, O.bendRange(p), { label: "RANGE" }), ctl(k, O.bendRelease(p), { label: "RELEASE" }),
            h("h3", {}, "CONTROLLERS (2-03 … 2-06)"), ctlTable,
            h("h3", {}, "PLAYING (2-10 … 2-16)"), ctl(k, O.sustain(p)), ctl(k, O.velMin(p)), ctl(k, O.velMax(p)), ctl(k, O.velInv(p)),
            ctl(k, O.delay(p)), ctl(k, O.vibInv(p)), ctl(k, O.tremInv(p)));
    };
    const splits = h("div", {});
    onRefresh(() => {                            // which split points the key assign uses
        const four = ka() === 8;
        splits.querySelectorAll("[data-sp]").forEach((e) => e.classList.toggle("dis", four ? e.dataset.sp === "0" : e.dataset.sp !== "0"));
    });
    splits.append(h("div", { "data-sp": "0" }, ctl(k, O.split)), ...[0, 1, 2].map((i) => h("div", { "data-sp": "3" }, ctl(k, O.split3(i)))));
    return [
        card("OPERATION  (2-00, KEY ASSIGN)", "", h("div", { class: "name" }, name), ctl(k, O.keyAssign),
            h("p", { class: "note" }, "“+” layers patches, “/” splits the keyboard (below / above). The order of these 9 is the firmware's estimate."),
            h("h3", {}, "SPLIT POINT  (2-09)"), splits),
        card("POS CROSSFADE  (2-13)", "", ctl(k, O.xfOn), [...Array(8).keys()].map((i) => ctl(k, O.xf(i))),
            h("p", { class: "note" }, "Two layered patches use POS MIN / MAX; four use the LOWER, MIDDLE and UPPER pairs.")),
        card("ABOUT OPERATIONS", "", h("p", { class: "note" },
            "An operation plays in COMBINATION and OPERATION MEMORY modes. Sent to the synth, it replaces the combination being edited (or the operation playing). NORMAL mode's MENU 2 settings and MULTI CHANNEL areas are the synth's own and have no SysEx message.")),
        h("div", { class: "patches" }, [0, 1, 2, 3].map(patchCard)),
    ];
}

// ---- the LIBRARY page: a memory of 64 voices and 64 operations -----------------------------------------------------------
function libPage() {
    const slotName = (i) => "ABCDEFGH"[i >> 3] + "-" + ((i & 7) + 1);
    const grid = (kind) => h("div", { class: "bank" }, [...Array(64).keys()].map((i) => {
        const b = h("button", { class: "slot", title: "Click: select. Double-click: open in the editor",
            onclick: () => { S.libSel = { kind, i }; refreshAll(); },
            ondblclick: () => libLoad(kind, i) }, h("span", {}, slotName(i)), h("b", {}));
        onRefresh(() => {
            const a = kind === "voice" ? S.bank.voices[i] : S.bank.ops[i];
            b.lastChild.textContent = (kind === "voice" ? V.name : O.name).get(a);
            b.classList.toggle("sel", S.libSel.kind === kind && S.libSel.i === i);
        });
        return b;
    }));
    const selTxt = h("b", {});
    onRefresh(() => { selTxt.textContent = (S.libSel.kind === "voice" ? "VOICE " : "OPERATION ") + slotName(S.libSel.i); });
    const bankLbl = h("span", { class: "readout" });
    onRefresh(() => { bankLbl.textContent = S.bankName; });
    return [
        card(["MEMORY", bankLbl], "full",
            h("div", { class: "libtools" },
                h("button", { onclick: () => $("file").click() }, "OPEN .SYX…"),
                h("button", { onclick: () => download(vz.bankMsgs(S.bank, S.ch, 2), fileName(S.bankName, "vz1-memory")) }, "SAVE MEMORY .SYX"),
                h("button", { onclick: () => { if (confirm("Replace the library with 64 INIT voices and operations?")) { S.bank = vz.newBank(); S.bankName = "(INIT)"; persist(); refreshAll(); } } }, "NEW (INIT)"),
                h("span", { class: "sep" }),
                h("button", { onclick: () => sendBank(2) }, "SEND MEMORY TO SYNTH"),
                h("button", { onclick: () => sendBank(0) }, "SEND VOICES"),
                h("button", { onclick: () => sendBank(1) }, "SEND OPERATIONS")),
            h("p", { class: "note" }, "Get the synth's memory: on the synth, MENU 3-02 SAVE / MIDI / VC+OP, EXECUTE; it lands here. Sending writes the synth's INTERNAL memory (MENU 3-01 INTERNAL protect OFF, EXCLUSIVE ENA; a VZ-1 waits in MENU 3-02 LOAD / MIDI)."),
            h("div", { class: "libtools" }, "Selected: ", selTxt,
                h("button", { onclick: () => libLoad(S.libSel.kind, S.libSel.i) }, "OPEN IN EDITOR"),
                h("button", { onclick: () => libStore(S.libSel.kind, S.libSel.i) }, "STORE EDITOR HERE"),
                h("button", { onclick: () => { libLoad(S.libSel.kind, S.libSel.i); sendNow(S.libSel.kind); } }, "OPEN AND SEND"))),
        card("VOICES", "full", grid("voice")),
        card("OPERATIONS", "full", grid("op")),
    ];
}
function libLoad(kind, i) {
    pushUndo(); S.lastPush = 0;
    if (kind === "voice") S.voice = S.bank.voices[i].slice(); else S.op = S.bank.ops[i].slice();
    S.tab = kind === "voice" ? "voice" : "op";
    render(); persist();
    status("Opened " + (kind === "voice" ? "voice " : "operation ") + "ABCDEFGH"[i >> 3] + "-" + ((i & 7) + 1) + " in the editor.");
}
function libStore(kind, i) {
    const name = kind === "voice" ? V.name.get(S.voice) : O.name.get(S.op);
    if (!confirm("Store the editor's " + (kind === "voice" ? "voice" : "operation") + " (" + name.trim() + ") in slot " + "ABCDEFGH"[i >> 3] + "-" + ((i & 7) + 1) + "?")) return;
    if (kind === "voice") S.bank.voices[i] = S.voice.slice(); else S.bank.ops[i] = S.op.slice();
    persist(); refreshAll();
}

// ---- the page --------------------------------------------------------------------------------------------------------------
function render() {
    S.refresh = []; S.posDraw = [];
    const view = $("view");
    view.replaceChildren(...(S.tab === "voice" ? voicePage() : S.tab === "op" ? opPage() : libPage()).flat(Infinity));
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab));
    renderActions();
    refreshAll();
}
function renderActions() {
    const a = $("actions"), isOp = S.tab === "op";
    const what = isOp ? "OPERATION" : "VOICE";
    a.replaceChildren(...[
        h("button", { id: "undoB", onclick: () => undo(false), title: "Ctrl+Z" }, "UNDO"),
        h("button", { id: "redoB", onclick: () => undo(true), title: "Ctrl+Shift+Z" }, "REDO"),
        S.tab !== "lib" && [
            h("span", { class: "sep" }),
            h("button", { onclick: () => { if (confirm("INITIALIZE the " + what.toLowerCase() + "?")) change(isOp ? "op" : "voice", () => { if (isOp) S.op = vz.initOp(); else S.voice = vz.initVoice(); }, true); } }, "INIT"),
            h("button", { onclick: () => $("file").click() }, "OPEN…"),
            h("button", { onclick: () => download([isOp ? vz.opMsg(S.op, S.ch) : vz.voiceMsg(S.voice, S.ch)], fileName(isOp ? O.name.get(S.op) : V.name.get(S.voice), what.toLowerCase())) }, "SAVE .SYX"),
            h("span", { class: "sep" }),
            h("button", { onclick: () => sendNow(isOp ? "op" : "voice") }, "SEND " + what),
            h("button", { onclick: () => request(isOp ? "op" : "voice"), title: "Ask the synth for its " + what.toLowerCase() + " (the VZ-riban firmware answers; a Casio VZ-1 may not: send from its panel)" }, "GET " + what),
        ]].flat(Infinity).filter(Boolean));
    updateActions();
}
function updateActions() {
    const u = $("undoB"), r = $("redoB");
    if (u) u.disabled = !S.hist.length;
    if (r) r.disabled = !S.fut.length;
}
const fileName = (n, dflt) => (n.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "_") || dflt) + ".syx";
function download(msgs, name) {
    const blob = new Blob(msgs, { type: "application/octet-stream" });
    const a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    status("Saved " + name + ".");
}

// ---- files and incoming SysEx: a voice, an operation, a memory -----------------------------------------------------------
function takeSysex(bytes, from) {
    const msgs = vz.splitSysex(bytes), singles = { voice: [], op: [] };
    let got = [];
    for (const m of msgs) {
        const p = vz.parseMsg(m);
        if (!p) continue;
        if (p.type === "voice" || p.type === "op") singles[p.type].push(p.data);
        else if (p.type === "bank") {
            S.bank = p.bank; S.bankName = from;
            got.push((p.what === 0 ? "64 voices" : p.what === 1 ? "64 operations" : "64 voices and 64 operations") + (p.bad ? " (" + p.bad + " with bad checksums: INIT)" : ""));
        } else if (p.type === "error") { status(from + ": " + p.why, true); return; }
    }
    if (singles.voice.length > 1 || singles.op.length > 1) {      // a file of single dumps: into the library, in order
        singles.voice.slice(0, 64).forEach((d, i) => { S.bank.voices[i] = d; });
        singles.op.slice(0, 64).forEach((d, i) => { S.bank.ops[i] = d; });
        S.bankName = from;
        got.push(singles.voice.length + " voices, " + singles.op.length + " operations into the library");
    } else {
        if (singles.voice.length) { pushUndo(); S.lastPush = 0; S.voice = singles.voice[0]; got.push("voice " + V.name.get(S.voice).trim()); if (S.tab === "lib") S.tab = "voice"; }
        if (singles.op.length) { pushUndo(); S.lastPush = 0; S.op = singles.op[0]; got.push("operation " + O.name.get(S.op).trim()); if (!singles.voice.length && S.tab !== "op") S.tab = "op"; }
    }
    if (!got.length) { status(from + ": no VZ-1 data in it.", true); return; }
    if (got.some((g) => g.startsWith("64") || g.includes("library"))) S.tab = "lib";
    render(); persist();
    status(from + ": " + got.join(", ") + ".");
}
$("file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) takeSysex(new Uint8Array(await f.arrayBuffer()), f.name);
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) takeSysex(new Uint8Array(await f.arrayBuffer()), f.name);
});

// ---- MIDI -------------------------------------------------------------------------------------------------------------------
function blink(cls) { const d = $("midiDot"); d.classList.add(cls); setTimeout(() => d.classList.remove(cls), 80); }
function send(msg) {
    if (!S.out) { status("No MIDI output: pick the synth under OUT.", true); return false; }
    try { S.out.send(msg); blink("tx"); return true; } catch (e) { status("MIDI: " + e.message, true); return false; }
}
const live = { voice: { t: 0, timer: 0 }, op: { t: 0, timer: 0 } };
function sendNow(kind) {
    const ok = send(kind === "op" ? vz.opMsg(S.op, S.ch) : vz.voiceMsg(S.voice, S.ch, S.area));
    live[kind].t = performance.now();
    if (ok) status("Sent the " + (kind === "op" ? "operation " + O.name.get(S.op).trim() : "voice " + V.name.get(S.voice).trim()) + " on channel " + (S.ch + 1) + ".");
}
function sendLive(kind) {                        // while editing: the latest state, at most every MIDI_GAP_MS
    if (!S.auto || !S.out) return;
    const L = live[kind], wait = L.t + MIDI_GAP_MS - performance.now();
    if (L.timer) return;
    if (wait <= 0) { send(kind === "op" ? vz.opMsg(S.op, S.ch) : vz.voiceMsg(S.voice, S.ch, S.area)); L.t = performance.now(); return; }
    L.timer = setTimeout(() => { L.timer = 0; L.t = performance.now(); send(kind === "op" ? vz.opMsg(S.op, S.ch) : vz.voiceMsg(S.voice, S.ch, S.area)); }, wait);
}
function request(kind) {
    if (send(kind === "op" ? vz.requestOpMsg(S.ch) : vz.requestVoiceMsg(S.ch, S.area)))
        status("Asked the synth for its " + (kind === "op" ? "operation" : "voice") + "…");
}
function sendBank(what) {
    const n = ["64 voices", "64 operations", "64 voices and 64 operations"][what];
    if (!S.out) { status("No MIDI output: pick the synth under OUT.", true); return; }
    if (!confirm("Send " + n + " to the synth? They replace its INTERNAL memory.")) return;
    const msgs = vz.bankMsgs(S.bank, S.ch, what);
    msgs.forEach((m, i) => setTimeout(() => send(m), i * 300));
    status("Sent " + n + " (" + msgs.reduce((a, m) => a + m.length, 0) + " bytes).");
}
function onMidi(e) {
    const d = e.data, st = d[0] & 0xf0;
    blink("rx");
    if (d[0] === 0xf0) { takeSysex(d, "From the synth"); return; }
    if (!S.sound) return;                        // notes from a keyboard on MIDI IN play the built-in sound
    if (st === 0x90 && d[2]) snd({ type: "on", note: d[1], vel: d[2] });
    else if (st === 0x80 || st === 0x90) snd({ type: "off", note: d[1] });
    else if (st === 0xb0 && (d[1] === 120 || d[1] === 123)) snd({ type: "alloff" });
    else if (st === 0xb0) snd({ type: "cc", n: d[1], value: d[2] });     // the engine takes the ones the VZ does
    else if (st === 0xd0) snd({ type: "at", value: d[1] });
    else if (st === 0xe0) snd({ type: "bend", value: d[2] << 7 | d[1] });   // MENU 2-02's range
}
function fillPorts() {
    const fill = (sel, ports, cur, key) => {
        const list = [...ports.values()];
        sel.replaceChildren(h("option", { value: "" }, "—"), ...list.map((p) => h("option", { value: p.id }, p.name)));
        const want = localStorage.getItem(key);
        const pick = list.find((p) => p.id === (cur?.id ?? want)) || list.find((p) => /FM-1|VZ|VAVE/i.test(p.name));
        sel.value = pick ? pick.id : "";
        return pick || null;
    };
    S.out = fill($("midiOut"), S.access.outputs, S.out, "vz1ed.out");
    const inp = fill($("midiIn"), S.access.inputs, S.inp, "vz1ed.in");
    setInput(inp);
}
function setInput(p) {
    if (S.inp) S.inp.onmidimessage = null;
    S.inp = p;
    if (p) p.onmidimessage = onMidi;
}
async function midiInit() {
    if (!navigator.requestMIDIAccess) { status("This browser has no Web MIDI: use Chrome, Edge or Opera (Firefox asks to install a site permission). Files still work.", true); return; }
    try { S.access = await navigator.requestMIDIAccess({ sysex: true }); }
    catch (err) { status("MIDI with SysEx was not allowed (" + err.message + "). Files still work.", true); return; }
    S.access.onstatechange = fillPorts;
    fillPorts();
    status(S.out ? "MIDI ready: " + S.out.name + "." : "MIDI ready: pick the synth under OUT and IN.");
}
$("midiOut").addEventListener("change", (e) => { S.out = S.access?.outputs.get(e.target.value) || null; localStorage.setItem("vz1ed.out", e.target.value); });
$("midiIn").addEventListener("change", (e) => { setInput(S.access?.inputs.get(e.target.value) || null); localStorage.setItem("vz1ed.in", e.target.value); });
$("midiCh").append(...[...Array(16).keys()].map((i) => h("option", { value: i }, i + 1)));
$("midiCh").addEventListener("change", (e) => { S.ch = +e.target.value; persist(); });
$("area").addEventListener("change", (e) => { S.area = +e.target.value; persist(); });
$("auto").addEventListener("change", (e) => { S.auto = e.target.checked; persist(); });

// ---- the test keyboard: notes to the synth on the channel ---------------------------------------------------------------
// As many keys as fit at KB_WHITE_PX a white key (3 octaves at least), from KB.base. Where a key is pressed sets the
// velocity (back soft, front loud, past a dead zone at each end); dragging toward the front while holding it sends
// channel aftertouch. The VEL slider is for the computer keys.
const KB = { base: 48, down: new Map(), keys: {}, top: 84, at: 0 };
const KB_WHITE_PX = 22, KB_DEAD = 0.12;                  // a white key's least width; dead zone, a fraction of the key
const isBlack = (n) => [1, 3, 6, 8, 10].includes(n % 12);
function noteOn(n, vel = +$("kvel").value) {
    if (KB.down.has(n)) return;
    KB.down.set(n, 1);
    S.out && send(Uint8Array.of(0x90 | S.ch, n, vel));
    S.sound && snd({ type: "on", note: n, vel });
    KB.keys[n]?.classList.add("down");
}
function noteOff(n) {
    if (!KB.down.delete(n)) return;
    S.out && send(Uint8Array.of(0x80 | S.ch, n, 64));
    S.sound && snd({ type: "off", note: n });
    KB.keys[n]?.classList.remove("down");
}
function aftertouch(v) {
    if (v === KB.at) return;
    KB.at = v;
    S.out && send(Uint8Array.of(0xd0 | S.ch, v));
    S.sound && snd({ type: "at", value: v });
}
function drawKeyboard() {
    const kb = $("kbd"), whites = [], fit = Math.max(22, Math.floor(kb.clientWidth / KB_WHITE_PX));
    for (let n = KB.base; n <= 127 && whites.length < fit; n++) if (!isBlack(n)) whites.push(n);
    KB.top = whites[whites.length - 1];
    kb.replaceChildren(); KB.keys = {};
    const W = 100 / whites.length;
    whites.forEach((n, i) => { const k = h("div", { class: "key w", style: `left:${i * W}%;width:${W}%` }); k.dataset.n = n; kb.append(k); KB.keys[n] = k; });
    for (let n = KB.base; n < KB.top; n++) if (isBlack(n)) {
        const i = whites.indexOf(n - 1), k = h("div", { class: "key b", style: `left:${(i + 0.68) * W}%;width:${W * 0.64}%` });
        k.dataset.n = n; kb.append(k); KB.keys[n] = k;
    }
    for (const n of KB.down.keys()) KB.keys[n]?.classList.add("down");
    $("octLbl").textContent = vz.noteName(KB.base);
}
let kbFit = 0;                                            // redraw when the width fits another white key, or one fewer
new ResizeObserver(() => { const f = Math.floor($("kbd").clientWidth / KB_WHITE_PX); if (f !== kbFit) { kbFit = f; drawKeyboard(); } }).observe($("kbd"));
const keyDepth = (el, y) => {                            // 0..1 down the key, past the dead zones
    const r = el.getBoundingClientRect(), d = r.height * KB_DEAD;
    return Math.min(1, Math.max(0, (y - r.top - d) / (r.height - 2 * d)));
};
// The held keys, one per pointer (a mouse, each finger): its note, where it was pressed, aftertouch's full travel. A
// note ends when the last pointer on its key lets go. Aftertouch is the channel's: the deepest press of those held.
const kb = new Map();
function kbPress(id, el, y) {
    const r = el.getBoundingClientRect(), n = +el.dataset.n;
    kb.set(id, { n, y0: y, span: r.height * (1 - 2 * KB_DEAD), at: 0 });
    noteOn(n, 1 + Math.round(keyDepth(el, y) * 126));
}
function kbRelease(id) {                                 // the pointer's key: its note ends unless another holds it
    const p = kb.get(id);
    if (!p) return;
    kb.delete(id);
    if (![...kb.values()].some((q) => q.n === p.n)) noteOff(p.n);
}
const kbAftertouch = () => aftertouch(Math.max(0, ...[...kb.values()].map((q) => q.at)));
$("kbd").addEventListener("pointerdown", (e) => {
    if (!e.target.dataset.n) return;
    kbRelease(e.pointerId);
    kbPress(e.pointerId, e.target, e.clientY);
    $("kbd").setPointerCapture(e.pointerId);
});
$("kbd").addEventListener("pointermove", (e) => {
    const p = kb.get(e.pointerId);
    if (!p) return;
    const t = document.elementFromPoint(e.clientX, e.clientY), n = t?.dataset?.n ? +t.dataset.n : null;
    if (n !== null && n !== p.n) { kbRelease(e.pointerId); kbPress(e.pointerId, t, e.clientY); kbAftertouch(); return; }
    p.at = Math.min(127, Math.max(0, Math.round((e.clientY - p.y0) / p.span * 127)));
    kbAftertouch();
});
const kbUp = (e) => { if (kb.has(e.pointerId)) { kbRelease(e.pointerId); kbAftertouch(); } };
$("kbd").addEventListener("pointerup", kbUp);
$("kbd").addEventListener("pointercancel", kbUp);
$("octDn").onclick = () => { if (KB.base > 12) { KB.base -= 12; drawKeyboard(); } };
$("octUp").onclick = () => { if (KB.base < 84) { KB.base += 12; drawKeyboard(); } };
$("kvel").oninput = () => { $("kvelOut").textContent = $("kvel").value; };
const QWERTY = "awsedftgyhujk";
const typing = (e) => /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== "checkbox" && e.target.type !== "range" && e.target.type !== "radio";
document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !typing(e)) { e.preventDefault(); undo(e.shiftKey); return; }
    if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const i = QWERTY.indexOf(e.key.toLowerCase());
    if (i >= 0) noteOn(KB.base + 12 + i);
});
document.addEventListener("keyup", (e) => { const i = QWERTY.indexOf(e.key.toLowerCase()); if (i >= 0) noteOff(KB.base + 12 + i); });

// ---- the built-in sound: the firmware's engine as WebAssembly in an AudioWorklet (engine/, src/worklet.js) --------------
// The page made by build.py carries both inline (globalThis.VZ_EMBED); src/index.html served as it is fetches them.
const SND = { ctx: null, node: null, gain: null, ready: false, starting: null, queue: [], sent: null, sentFx: null };
globalThis.vzSound = SND;                        // (for the browser console and the tests)
async function engineAssets() {
    const E = globalThis.VZ_EMBED;
    if (E) return { worklet: E.worklet, wasm: Uint8Array.from(atob(E.wasm), (c) => c.charCodeAt(0)).buffer };
    const [w, b] = await Promise.all([fetch("worklet.js"), fetch("../engine/vz_engine.wasm")]);
    if (!w.ok || !b.ok) throw new Error("worklet.js or engine/vz_engine.wasm not found");
    return { worklet: await w.text(), wasm: await b.arrayBuffer() };
}
function soundStart() {                          // on the first click or key (browsers start audio only then)
    if (SND.starting || !S.sound) return SND.starting;
    // The context is made and resumed here, before any await: Safari lets audio start only within the click or key
    // itself, and a context made later stays suspended and silent.
    try {
        SND.ctx = new AudioContext({ sampleRate: 44100, latencyHint: "interactive" });       // the engine's rate
        SND.ctx.resume().catch(() => {});
    } catch (err) {
        S.sound = false; $("sound").checked = false; soundState();
        status("The built-in sound could not start: " + err.message, true);
        return null;
    }
    SND.starting = (async () => {
        try {
            const a = await engineAssets();
            // (a data: URL: a page opened from disk has no origin, and Chrome then refuses a blob: worklet)
            await SND.ctx.audioWorklet.addModule("data:text/javascript;charset=utf-8," + encodeURIComponent(a.worklet));
            SND.node = new AudioWorkletNode(SND.ctx, "vz-engine", { numberOfInputs: 0, outputChannelCount: [2] });
            SND.gain = SND.ctx.createGain();
            const lim = SND.ctx.createDynamicsCompressor();                 // a limiter: loud chords do not clip
            lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.1;
            SND.node.connect(SND.gain).connect(lim).connect(SND.ctx.destination);
            setVolume();
            await new Promise((ok) => { SND.node.port.onmessage = (m) => m.data.type === "ready" && ok(); SND.node.port.postMessage({ type: "init", wasm: a.wasm }, [a.wasm]); });
            SND.node.port.onmessage = (m) => { if (m.data.type === "pos") showPos(m.data.data); };
            SND.ready = true;
            SND.sent = SND.sentFx = null; soundVoice();
            SND.queue.splice(0).forEach((m) => SND.node.port.postMessage(m));
            soundState();
        } catch (err) {
            SND.ctx.close().catch(() => {}); SND.ctx = null;
            S.sound = false; $("sound").checked = false; soundState();
            status("The built-in sound could not start: " + err.message, true);
        }
    })();
    return SND.starting;
}
function showPos(p) {                           // new playheads: the envelope graphs drawn again, at the next frame
    S.envPos = p;
    if (!S.posFrame) S.posFrame = requestAnimationFrame(() => { S.posFrame = 0; S.posDraw.forEach((f) => f()); });
}
function snd(m) {                                // a message to the engine (queued while it starts)
    if (!S.sound) return;
    if (SND.ready) SND.node.port.postMessage(m);
    else { if (m.type !== "voice" && m.type !== "fx") SND.queue.push(m); soundStart(); }
}
// The voice being edited, and the operation's patch 1 sound data (its MENU 2: portamento, solo, bend range, what the
// controllers do, level, sustain pedal, vibrato / tremolo inverse; the firmware plays NORMAL mode with such a block),
// to the engine whenever they change.
const SD1 = [28, 46];                            // patch 1's 18 bytes in an operation
function soundVoice() {
    if (!SND.ready || !S.sound) return;
    const fx = S.op.slice(...SD1);
    if (!SND.sent || SND.sent.some((x, i) => x !== S.voice[i])) {
        SND.sent = S.voice.slice();
        SND.node.port.postMessage({ type: "voice", data: SND.sent });
    }
    if (!SND.sentFx || SND.sentFx.some((x, i) => x !== fx[i])) {
        SND.sentFx = fx;
        SND.node.port.postMessage({ type: "fx", data: fx });
    }
}
function setVolume() { if (SND.gain) SND.gain.gain.value = (S.vol / 100) ** 2 * 3; }
function soundState() {
    $("soundState").textContent = !S.sound ? "" : SND.ready ? "♪ " + SND.ctx.sampleRate / 1000 + " kHz" : "(starts on a click)";
}
$("sound").addEventListener("change", (e) => {
    S.sound = e.target.checked;
    if (!S.sound && SND.ready) SND.node.port.postMessage({ type: "alloff" });
    if (!S.sound) showPos(null);                 // (the engine stops: no playheads)
    if (S.sound) soundStart();
    if (SND.ctx) (S.sound ? SND.ctx.resume() : SND.ctx.suspend()).catch(() => {});
    soundState(); persist();
});
$("vol").addEventListener("input", (e) => { S.vol = +e.target.value; setVolume(); persist(); });
function soundWake() {                           // every click or key: start the sound, or resume it if the
    soundStart();                                // browser left it suspended (started from MIDI IN, or iOS interrupted it)
    if (S.sound && SND.ctx && SND.ctx.state !== "running") SND.ctx.resume().catch(() => {});
}
document.addEventListener("pointerdown", soundWake, { capture: true });
document.addEventListener("keydown", soundWake, { capture: true });

// ---- kept in the browser between visits ---------------------------------------------------------------------------------
const b64 = (a) => btoa(String.fromCharCode(...a));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let persistTimer = 0;
function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
        try {
            localStorage.setItem("vz1ed.state", JSON.stringify({
                voice: b64(S.voice), op: b64(S.op), bankName: S.bankName, ch: S.ch, area: S.area, auto: S.auto, sound: S.sound, vol: S.vol,
                voices: S.bank.voices.map(b64), ops: S.bank.ops.map(b64) }));
        } catch { /* (full or not allowed: the editor still works) */ }
    }, 300);
}
function restore() {
    try {
        const s = JSON.parse(localStorage.getItem("vz1ed.state") || "null");
        if (!s) return;
        const v = unb64(s.voice), o = unb64(s.op);
        if (v.length === vz.VOICE_LEN) S.voice = v;
        if (o.length === vz.OP_LEN) S.op = o;
        if (s.voices?.length === 64 && s.ops?.length === 64) { S.bank = { voices: s.voices.map(unb64), ops: s.ops.map(unb64) }; S.bankName = s.bankName || "(saved)"; }
        S.ch = s.ch | 0; S.area = s.area || 0x40; S.auto = s.auto !== false;
        S.sound = s.sound !== false; S.vol = s.vol ?? 70;
    } catch { /* (an old or broken state: start fresh) */ }
}

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { S.tab = b.dataset.tab; render(); }));
restore();
$("midiCh").value = S.ch; $("area").value = S.area; $("auto").checked = S.auto;
$("sound").checked = S.sound; $("vol").value = S.vol; soundState();
drawKeyboard();
render();
midiInit();

// ---- the editor's version (package.json) in the header; its tooltip says where the sound engine came from (engine/SOURCE)
// The page made by build.py carries both (globalThis.VZ_EMBED); src/index.html served as it is fetches them.
(async () => {
    const E = globalThis.VZ_EMBED;
    let version = E?.version, engine = E?.engine;
    if (!version) {
        try {
            version = (await (await fetch("../package.json")).json()).version;
            engine = await (await fetch("../engine/SOURCE")).text();
        } catch { return; }
    }
    const commit = /commit ([0-9a-f]{7})/.exec(engine || "")?.[1], local = /local changes/.test(engine || "");
    $("ver").textContent = "v" + version;
    $("ver").title = "VZ-1 Editor " + version + "\nSound engine: VZ-riban firmware" +
        (commit ? ", commit " + commit + (local ? " with local changes" : "") : "");
})();
