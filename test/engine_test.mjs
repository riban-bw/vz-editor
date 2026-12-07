// SPDX-License-Identifier: GPL-3.0-only
// The built-in sound (engine/vz_engine.wasm) under Node: it needs nothing from outside, plays a voice, stays in range,
// its notes end after the release, and (when a C compiler is here) it is bit for bit the same C engine built natively.
//   node test/engine_test.mjs [engine.wasm] [banks-dir]
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import * as vz from "../src/vz.js";

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const wasmPath = process.argv[2] && process.argv[2] !== "-" ? process.argv[2] : path.join(ROOT, "engine", "vz_engine.wasm");
const banksDir = process.argv[3];
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

const mod = new WebAssembly.Module(fs.readFileSync(wasmPath));
ok(WebAssembly.Module.imports(mod).length === 0, "the engine imports nothing");
const fresh = () => {
    const e = new WebAssembly.Instance(mod, {}).exports;
    return { e, mem: () => e.memory.buffer };
};

// the phrase native.c plays: 400 blocks of 128 frames, a chord, a note up, a bend, the rest up
function play(voice) {
    const { e, mem } = fresh();
    new Uint8Array(mem(), e.vzw_voice(), 336).set(voice);
    e.vzw_load();
    const all = new Float32Array(400 * 256);
    let activeAtEnd = 0;
    for (let b = 0; b < 400; b++) {
        if (b === 0) { e.vzw_note_on(60, 100); e.vzw_note_on(64, 80); e.vzw_note_on(67, 127); }
        if (b === 120) e.vzw_note_off(64);
        if (b === 150) e.vzw_bend(12288);
        if (b === 200) { e.vzw_note_off(60); e.vzw_note_off(67); }
        e.vzw_render(128);
        all.set(new Float32Array(mem(), e.vzw_out(), 256), b * 256);
    }
    activeAtEnd = e.vzw_active();
    return { all, activeAtEnd, e, mem };
}

const voices = [["INIT VOICE", vz.initVoice()]];
let seed = 0xabc;
const rnd = (lo, hi) => { seed = (seed * 1103515245 + 12345) >>> 0; return lo + ((seed >>> 8) % (hi - lo + 1)); };
for (let i = 0; i < 6; i++) {                                    // random lines, waves, detunes, LFOs on INIT's envelopes
    const v = vz.initVoice(), V = vz.voice;
    for (let m = 0; m < 8; m++) { V.on(m).set(v, rnd(0, 1)); V.wave(m).set(v, rnd(0, 7)); V.harmonic(m).set(v, rnd(1, 16)); }
    V.on(0).set(v, 1);
    for (let l = 0; l < 4; l++) V.lineMode(l).set(v, rnd(0, 2));
    for (let l = 0; l < 3; l++) V.ext(l).set(v, rnd(0, 1));
    for (const t of [0, 1]) { V.lfoDepth(t).set(v, rnd(0, 99)); V.lfoRate(t).set(v, rnd(0, 99)); }
    voices.push(["random " + i, v]);
}
if (banksDir) for (const f of fs.readdirSync(banksDir).filter((f) => /\.syx$/i.test(f)))
    for (const m of vz.splitSysex(new Uint8Array(fs.readFileSync(path.join(banksDir, f))))) {
        const p = vz.parseMsg(m);
        if (p?.type === "bank" && p.what !== 1) p.bank.voices.slice(0, 16).forEach((v) => voices.push([f + " " + vz.voice.name.get(v).trim(), v]));
    }

let native = null;                                               // native.c, if there is a compiler
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vz-engine-"));
for (const cc of [process.env.CC, "cc", "gcc", "clang"].filter(Boolean)) {
    try {
        execFileSync(cc, ["-O2", "-w", "-o", path.join(tmp, "native"), path.join(ROOT, "engine", "native.c")], { stdio: "ignore" });
        native = path.join(tmp, "native");
        break;
    } catch { /* (the next one) */ }
}
if (!native) console.log("(no C compiler: the native comparison is skipped)");

for (const [name, v] of voices) {
    const { all, activeAtEnd } = play(v);
    let peak = 0, finite = true;
    for (const x of all) { if (!Number.isFinite(x)) finite = false; else if (Math.abs(x) > peak) peak = Math.abs(x); }
    ok(finite && peak <= 1, name + ": finite and within full scale (peak " + peak.toFixed(3) + ")");
    if (name === "INIT VOICE") {
        ok(peak > 0.05, name + ": sounds (peak " + peak.toFixed(3) + ")");
        ok(activeAtEnd === 0, name + ": its notes end after the release (" + activeAtEnd + " still on)");
    }
    if (native) {
        const vf = path.join(tmp, "voice.bin");
        fs.writeFileSync(vf, v);
        const nb = execFileSync(native, [vf], { maxBuffer: 1 << 24 });
        const nat = new Float32Array(nb.buffer, nb.byteOffset, nb.length / 4);
        let diff = -1;
        if (nat.length !== all.length) diff = -2;
        else for (let i = 0; i < all.length; i++) if (nat[i] !== all[i]) { diff = i; break; }
        ok(diff === -1, name + ": the same as the native build" + (diff >= 0 ? " (differs at sample " + diff + ")" : diff === -2 ? " (length)" : ""));
    }
}
{                                                               // sustain pedal, the same key twice, all off
    const { e, mem } = fresh();
    new Uint8Array(mem(), e.vzw_voice(), 336).set(vz.initVoice());
    e.vzw_load();
    e.vzw_sustain(1); e.vzw_note_on(60, 100); e.vzw_note_off(60);
    for (let b = 0; b < 300; b++) e.vzw_render(128);
    ok(e.vzw_active() === 1, "the sustain pedal holds a released key");
    e.vzw_sustain(0);
    for (let b = 0; b < 400; b++) e.vzw_render(128);
    ok(e.vzw_active() === 0, "pedal up: it ends");
    e.vzw_note_on(60, 100); e.vzw_note_on(60, 100);
    ok(e.vzw_active() === 1, "the same key again takes over its note");
    for (let n = 40; n < 70; n++) e.vzw_note_on(n, 100);
    ok(e.vzw_active() === 16, "16 notes at most");
    e.vzw_all_off();
    ok(e.vzw_active() === 0, "all notes off");
}
{                                                               // NORMAL mode's MENU 2: patch 1's sound data
    const setup = (fx) => {
        const { e, mem } = fresh();
        new Uint8Array(mem(), e.vzw_voice(), 336).set(vz.initVoice());
        e.vzw_load();
        if (fx) { new Uint8Array(mem(), e.vzw_fx(), 18).set(fx); e.vzw_fx_load(); }
        return { e, mem };
    };
    const crossings = (fx, ctl) => {                            // zero crossings of one held A4 over 100 blocks
        const { e, mem } = setup(fx);
        ctl(e);
        e.vzw_note_on(69, 127);
        let n = 0, last = 0;
        for (let b = 0; b < 100; b++) {
            e.vzw_render(128);
            const f = new Float32Array(mem(), e.vzw_out(), 256);
            for (let i = 0; i < 256; i += 2) { if (last <= 0 && f[i] > 0) n++; last = f[i]; }
        }
        return n;
    };
    const sd = (f) => { const x = vz.initOp().slice(28, 46); f(x); return x; };
    const none = crossings(null, () => {});
    const at = sd((x) => { x[4] = 0x80 | 99; x[5] = 0x04; });   // AFTER TOUCH: SENS +99, PITCH +
    ok(crossings(null, (e) => e.vzw_aftertouch(127)) === none && crossings(at, (e) => e.vzw_aftertouch(0)) === none,
        "aftertouch does nothing where MENU 2 sends it nowhere, or at 0");
    ok(crossings(at, (e) => e.vzw_aftertouch(127)) > none * 1.5, "aftertouch with PITCH + raises the pitch");
    const w1 = sd((x) => { x[6] = 0x80 | 99; x[7] = 0x08; });   // WHEEL 1: SENS +99, PITCH -
    ok(crossings(w1, (e) => e.vzw_cc(1, 127)) < none * 0.7, "the mod wheel (CC 1) with PITCH - lowers it");
    const r12 = sd((x) => { x[3] = 0x80 | 12; });               // BEND RANGE 12
    ok(Math.abs(crossings(r12, (e) => e.vzw_bend(16383)) - 2 * none) <= 2, "full bend at range 12: an octave up");
    ok(Math.abs(crossings(null, (e) => e.vzw_bend(16383)) - none * 2 ** (2 / 12)) <= 2, "the default range: 2 semitones");

    let { e } = setup(sd((x) => { x[1] |= 0x08; }));            // SOLO
    e.vzw_note_on(60, 100); e.vzw_note_on(64, 100);
    ok(e.vzw_active() === 1, "SOLO: one note");
    ({ e } = setup(sd((x) => { x[1] &= ~0x10; })));             // SUSTAIN PEDAL off
    e.vzw_cc(64, 127); e.vzw_note_on(60, 100); e.vzw_note_off(60);
    for (let b = 0; b < 300; b++) e.vzw_render(128);
    ok(e.vzw_active() === 0, "SUSTAIN PEDAL DIS: the pedal holds nothing");
}
{                                                               // an edit under a sounding note: the envelope follows it
    const { e, mem } = fresh();
    const v = vz.initVoice().slice();                           // M1: one step to 99, no sustain, the end there
    for (let s = 0; s < 8; s++) v[30 + 18 * s] &= 0x7F;
    v[165] &= 0x0F; v[21] = 90; v[30] = 127;
    const load = () => { new Uint8Array(mem(), e.vzw_voice(), 336).set(v); e.vzw_load(); };
    const peak = (blocks) => {                                  // the loudest sample of the last 20 of these blocks
        let p = 0;
        for (let b = 0; b < blocks; b++) {
            e.vzw_render(128);
            if (b >= blocks - 20) for (const x of new Float32Array(mem(), e.vzw_out(), 256)) p = Math.max(p, Math.abs(x));
        }
        return p;
    };
    load();
    e.vzw_note_on(69, 127);
    const held = peak(200);
    ok(held > 0.05, "end at 99, key held: held there (" + held.toFixed(3) + ")");
    v[30] = 0; load();                                          // the end set to 0
    ok(peak(400) === 0 && e.vzw_active() === 1, "  the end set to 0: decays to 0, the key still held");
    v[30] = 127; load();
    ok(peak(400) > 0.05, "  and back to 99: up again");
    v[21] = 50; load();                                         // a slow step: released before the end, held for ever
    e.vzw_note_off(69); peak(50);
    e.vzw_note_on(72, 127); peak(10); e.vzw_note_off(72);
    ok(peak(1000) > 0.05 && e.vzw_active() === 1, "  released mid-step, end at 99: still sounding 3 s on");
    v[21] = 90; v[30] = 0; load();
    peak(400);
    ok(e.vzw_active() === 0, "  the end set to 0: decays and ends");
}
{                                                               // the playheads: where each note is in each envelope
    const { e, mem } = fresh();
    const v = vz.initVoice().slice();                           // M1: a slow step 1 to 99, step 2 to 50 held, step 3 to 0
    for (let s = 0; s < 8; s++) v[30 + 18 * s] &= 0x7F;
    v[21] = 40; v[30] = 127; v[21 + 18] = 110; v[30 + 18] = 0x80 | 90; v[21 + 36] = 30; v[30 + 36] = 0;
    v[165] = (v[165] & 0x0F) | 2 << 4;
    new Uint8Array(mem(), e.vzw_voice(), 336).set(v); e.vzw_load();
    const pos = () => Array.from(new Uint16Array(mem(), e.vzw_env_pos(), 9 * 16));
    const f = (x) => ({ phase: x >> 10 & 3, step: x >> 7 & 7, k: x & 127 });
    const run = (blocks) => { for (let b = 0; b < blocks; b++) e.vzw_render(128); };
    ok(pos().every((x) => x === 0), "playheads: none with no notes");
    e.vzw_note_on(60, 100); run(20);
    const p1 = pos(), a = f(p1[0]);
    ok(a.phase === 0 && a.step === 0 && a.k > 0 && a.k < 127, "  a note: M1 in step 1 (" + JSON.stringify(a) + ")");
    ok(p1.slice(16, 128).every((x) => x === 0), "  M2..M8 (off): none");
    ok(p1[128] !== 0, "  the DCO's envelope: there (" + p1[128] + ")");
    e.vzw_note_on(64, 100); run(5);
    const p2 = pos(), b = f(p2[1]);
    ok(p2[1] && b.step === 0 && (f(p2[0]).step > 0 || f(p2[0]).k > b.k), "  a second note, in voice 2, behind the first");
    run(1000);
    ok(f(pos()[0]).phase === 1 && f(pos()[0]).step === 1 && f(pos()[1]).phase === 1, "  both held at the sustain, step 2");
    e.vzw_note_off(60); run(10);
    const r = f(pos()[0]);
    ok(r.phase === 0 && r.step === 2 && f(pos()[1]).phase === 1, "  the first released: in step 3, the second held (" + JSON.stringify(r) + ")");
    e.vzw_all_off();
    ok(pos().every((x) => x === 0), "  all off: none");
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(checks + " checks, " + fails + " failed");
process.exit(fails ? 1 : 0);
