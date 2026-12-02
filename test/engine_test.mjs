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
        if (b === 150) e.vzw_bend(4096);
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
fs.rmSync(tmp, { recursive: true, force: true });
console.log(checks + " checks, " + fails + " failed");
process.exit(fails ? 1 : 0);
