// SPDX-License-Identifier: GPL-3.0-only
// The editor's data layer (src/vz.js) under Node: memories encode and decode byte for byte, every parameter reads back
// what it was set to and moves nothing else, and the single dumps are framed as the VZ-1 (and the FM-1 firmware) take.
//   node test/editor_test.mjs [banks-dir] [out-dir]
//     banks-dir  also: every .syx memory dump in it decodes and re-encodes byte for byte
//     out-dir    also: writes editor-voice.syx / editor-op.syx, an edited voice and operation to try on a synth
import fs from "fs";
import path from "path";
import * as vz from "../src/vz.js";

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const vParams = [], oParams = [];
const V = vz.voice, O = vz.op;
for (let l = 0; l < 4; l++) vParams.push(V.lineMode(l));
for (let l = 0; l < 3; l++) vParams.push(V.ext(l));
for (let m = 0; m < 8; m++) {
    vParams.push(V.wave(m), V.on(m), V.fix(m), V.range(m), V.polarity(m), V.octave(m), Object.assign(V.note(m), { mod: m }), V.fine(m), V.dcaDepth(m),
                 V.ampSens(m), V.velCurve(0, m), V.velSens(0, m));
    for (let i = 0; i < 6; i++) vParams.push(V.kfLevel(0, i, m));
}
for (let e = 0; e < 9; e++) for (let s = 0; s < 8; s++) vParams.push(V.rate(e, s), V.level(e, s), V.velRate(e, s));
vParams.push(V.dcoDepth, V.dcoRange, V.totalLevel, V.octaveShift);
for (const w of [1, 2]) { for (let i = 0; i < 6; i++) vParams.push(V.kfLevel(w, i)); vParams.push(V.velCurve(w), V.velSens(w)); }
for (const t of [0, 1]) vParams.push(V.lfoWave(t), V.lfoMulti(t), V.lfoDepth(t), V.lfoRate(t), V.lfoDelay(t));
oParams.push(O.keyAssign, O.split, O.xfOn);
for (let i = 0; i < 8; i++) oParams.push(O.xf(i));
for (let p = 0; p < 4; p++) {
    oParams.push(O.voiceBank(p), O.voiceNum(p), O.solo(p), O.portaMode(p), O.portaTime(p), O.bendRange(p), O.bendRelease(p),
                 O.level(p), O.note(p), O.fine(p), O.sustain(p), O.velInv(p), O.delay(p), O.vibInv(p), O.tremInv(p));
    for (let c = 0; c < 4; c++) { oParams.push(O.ctlSens(p, c)); for (let k = 0; k < 8; k++) oParams.push(O.ctlDest(p, c, k)); }
}

const [banksDir, outDir] = process.argv.slice(2).map((a) => (a === "-" ? null : a));

// 1. memories: made here (seeded: every parameter random), and any memory dumps in banks-dir
let seed = 0x5eed1;
const rnd = (lo, hi) => { seed = (seed * 1103515245 + 12345) >>> 0; return lo + ((seed >>> 8) % (hi - lo + 1)); };
const banks = [];
const madeBank = () => {
    const b = vz.newBank();
    b.voices.forEach((v, i) => { for (const p of vParams) p.set(v, rnd(p.min, p.max)); vz.voice.name.set(v, "RANDOM " + i); });
    b.ops.forEach((o, i) => { for (const p of oParams) p.set(o, rnd(p.min, p.max)); vz.op.name.set(o, "RANDOM OP " + i); });
    return b;
};
const bankFiles = banksDir ? fs.readdirSync(banksDir).filter((f) => /\.syx$/i.test(f)) : [];
if (banksDir) ok(bankFiles.length > 0, banksDir + ": .syx files");
for (const f of bankFiles) {
    const msgs = vz.splitSysex(new Uint8Array(fs.readFileSync(path.join(banksDir, f))));
    const parsed = msgs.map(vz.parseMsg);
    const bank = parsed.find((p) => p?.type === "bank");
    ok(bank && bank.bad === 0, f + ": a memory dump with good checksums");
    if (!bank) continue;
    banks.push(bank.bank);
    const re = vz.bankMsgs(bank.bank, bank.ch, bank.what);
    msgs.forEach((m, i) => ok(eq(re[i], m), f + ": message " + i + " re-encodes byte for byte"));
}

// 2. every parameter, on every voice and operation of the memories
function sweep(kind, data, params) {
    for (const p of params) {
        const a = data.slice(), x = p.get(a);
        ok(x >= p.min && x <= p.max, kind + " " + p.label + ": " + x + " in " + p.min + ".." + p.max);
        p.set(a, x);
        ok(p.get(a) === x, kind + " " + p.label + ": setting what it reads keeps it");
        for (let y = p.min; y <= p.max; y++) {                      // every value, and nothing else moves
            const b = data.slice();
            p.set(b, y);
            const others = params.filter((q) => q !== p && q.get(data) !== q.get(b) && !(q.label === p.label)
                && !(p.label === "OCTAVE" && q.label === "NOTE" && y === 10));   // (G9, MIDI 127, is the top)
            if (p.label === "NOTE" && y > 7 && p.get(b) === 7 && V.octave(p.mod).get(b) === 10) continue;   // (G9 is the top)
            if (p.get(b) !== y || others.length) {
                ok(false, kind + " " + p.label + " = " + y + ": reads " + p.get(b) + (others.length ? ", moved " + others.map((q) => q.label).join(", ") : ""));
                break;
            }
        }
    }
}
for (const what of [0, 1, 2]) {                                     // a made memory: voices, operations, both
    const b = madeBank(), msgs = vz.bankMsgs(b, 5, what), p = vz.parseMsg(msgs[1]);
    ok(msgs[1].length === 7 + 64 * [673, 201, 874][what] && p.type === "bank" && p.what === what && p.bad === 0, "a made memory (" + what + ")");
    const re = vz.bankMsgs(p.bank, 5, what)[1];
    ok(eq(re, msgs[1]), "a made memory (" + what + ") decodes and re-encodes byte for byte");
    banks.push(b);
}
for (const b of banks) {
    for (const v of b.voices.slice(0, 8)) sweep("voice " + V.name.get(v), v, vParams);
    for (const o of b.ops.slice(0, 8)) sweep("op " + O.name.get(o), o, oParams);
}
// the parameters with an order to keep, or a nearest value
{
    const v = vz.initVoice();
    for (let h = 1; h <= 64; h++) { V.harmonic(0).set(v, h); ok(V.harmonic(0).get(v) === h, "harmonic " + h); }
    V.harmonic(0).set(v, 2); ok(Math.abs(V.detuneCents(v, 0) - 1200) < 1, "harmonic 2: an octave");
    V.kfKey(0, 2, 0).set(v, 0); ok(V.kfKey(0, 2, 0).get(v) === V.kfKey(0, 1, 0).get(v), "a key follow point stays after the one before");
    const o = vz.initOp();
    O.velMin(0).set(o, 120); O.velMax(0).set(o, 10); ok(O.velMax(0).get(o) >= O.velMin(0).get(o), "VEL MAX stays at or above VEL MIN");
    V.name.set(v, "web editoré"); ok(V.name.get(v) === "web editor  ", "a name: 12 printable characters");
    const w = vz.initVoice(); w[175 + 3] |= 0x80; vz.copyModule(w, 0, 3);
    ok(!V.on(3).get(w), "MENU 1 COPY keeps the target's ON");
}
// 3. single dumps: vz_sysex.h's framing, round trip
{
    const v = banks[0].voices[5], o = banks[0].ops[5];
    const vm = vz.voiceMsg(v, 3, 0x42), om = vz.opMsg(o, 3);
    ok(vm.length === 7 + 672 + 2 && eq(vm.subarray(0, 7), [0xf0, 0x44, 0x03, 0x00, 0x73, 0x00, 0x42]) && vm.at(-1) === 0xf7, "voice dump framing");
    ok(om.length === 7 + 200 + 2 && om[5] === 0x01, "operation dump framing");
    const pv = vz.parseMsg(vm), po = vz.parseMsg(om);
    ok(pv.type === "voice" && pv.ch === 3 && pv.area === 0x42 && eq(pv.data, v), "voice dump round trip");
    ok(po.type === "op" && eq(po.data, o), "operation dump round trip");
    const bad = vm.slice(); bad[20] ^= 1; ok(vz.parseMsg(bad).type === "error", "a bad checksum is refused");
    ok(vz.parseMsg(Uint8Array.of(0xf0, 0x43, 0x10, 0xf7)) === null, "another maker's SysEx is not ours");
    ok(eq(vz.requestVoiceMsg(0), [0xf0, 0x44, 0x03, 0x00, 0x70, 0x10, 0x40, 0xf7]), "voice request");

    const out = outDir;                                              // to try on a synth: a voice and an operation, edited
    if (out) {
        const ev = banks[0].voices[0].slice();
        V.name.set(ev, "WEB EDITOR");
        V.wave(0).set(ev, 1);
        fs.writeFileSync(path.join(out, "editor-voice.syx"), vz.voiceMsg(ev, 0));
        const eo = banks[0].ops[0].slice();
        O.name.set(eo, "WEB OPERATE");
        fs.writeFileSync(path.join(out, "editor-op.syx"), vz.opMsg(eo, 0));
    }
}

console.log(checks + " checks, " + fails + " failed");
process.exit(fails ? 1 : 0);
