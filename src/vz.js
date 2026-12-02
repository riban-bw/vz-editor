// SPDX-License-Identifier: GPL-3.0-only
// The VZ-1's data, with the same encodings as the FM-1 VZ-1 firmware (riban-bw/fm-1_vz-1: docs/VZ1-DATA.md,
// firmware/src/vz_ui.h prm_get / prm_set): a voice (336 bytes), an operation (100 bytes), their parameters as the VZ-1
// shows them, and Casio's System Exclusive (firmware/src/vz_sysex.h). No DOM here: app.js draws the editor,
// test/editor_test.mjs checks this file under Node.
import { INIT_VOICE, INIT_OP } from "./init.js";

export const VOICE_LEN = 336, OP_LEN = 100, SD_LEN = 18;
export const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const noteName = (n) => NOTE[n % 12] + (Math.floor(n / 12) - 1);   // MIDI 60 = C4, as the VZ-1 names its keys
export const rateOut = (i) => (i >= 127 ? 99 : Math.floor((i * 99 + 63) / 127));   // stored 0..127 -> shown 0..99
export const rateIn = (d) => (d >= 99 ? 127 : Math.floor((d * 127 + 49) / 99));
export const HARM = Array.from({ length: 64 }, (_, h) => Math.round(768 * Math.log2(h + 1)));   // 1/64 semitones
export const initVoice = () => Uint8Array.from(INIT_VOICE);
export const initOp = () => Uint8Array.from(INIT_OP);

const bits = (b, sh, w) => (b >> sh) & ((1 << w) - 1);
const put = (a, at, sh, w, x) => { const m = ((1 << w) - 1) << sh; a[at] = (a[at] & ~m) | ((x << sh) & m); };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.round(x)));
const signed = (b) => (b & 0x80 ? b & 0x7f : -(b & 0x7f));   // bit 7 the polarity (+), bits 6-0 the size
const toSigned = (x) => (x >= 0 ? 0x80 : 0) | Math.abs(x);
export const getName = (a, at) => String.fromCharCode(...a.subarray(at, at + 12));
export const setName = (a, at, s) => { for (let i = 0; i < 12; i++) { const c = (s.charCodeAt(i) || 32); a[at + i] = c >= 32 && c < 127 ? c : 32; } };

export const WAVES = ["SINE", "SAW1", "SAW2", "SAW3", "SAW4", "SAW5", "NOISE1", "NOISE2"];
export const LINE_MODES = ["MIX", "RING", "PHASE"];            // as MENU 1-00 lists them; stored 0 MIX, 2 RING, 1 PHASE
export const LFO_WAVES = ["TRIANGLE", "SAW UP", "SAW DOWN", "SQUARE"];
export const CURVES = ["1", "2", "3", "4", "5", "6", "7", "8"];
export const KEY_ASSIGN = ["1+2", "1/2", "1+2+3+4", "1+2/3+4", "1/3", "1/3+4", "1+2/3", "1+2+3/4", "1/2/3/4"];   // (order: CAL)
export const CTL_NAMES = ["AFTER TOUCH", "WHEEL 1", "WHEEL 2", "FOOT VR"];
export const CTL_DEST = ["ENV BIAS", "TREM RATE", "TREM DEPTH", "PORTA TIME", "PITCH −", "PITCH +", "VIB RATE", "VIB DEPTH"];
export const XF_NAMES = ["POS MIN", "POS MAX", "LOWER MIN", "LOWER MAX", "MIDDLE MIN", "MIDDLE MAX", "UPPER MIN", "UPPER MAX"];

// ---- a parameter: { label, min, max, get(a), set(a, x), names?, fmt? } on a voice or an operation's bytes
const P = (label, min, max, get, set, extra = {}) => ({ label, min, max, get, set, ...extra });
const bool = (label, at, sh, extra) => P(label, 0, 1, (a) => bits(a[at], sh, 1), (a, x) => put(a, at, sh, 1, x ? 1 : 0), { bool: true, ...extra });

// ---- the voice -----------------------------------------------------------------------------------------------------
// m: module 0..7; the pitch (DCO) envelope is "module" 8 in the envelope tables
export const voice = {
    name: { get: (v) => getName(v, 322), set: (v, s) => setName(v, 322, s) },
    lineMode: (l) => P("LINE " + "ABCD"[l], 0, 2, (v) => [0, 2, 1][bits(v[1 + l], 6, 2)] ?? 0,
        (v, x) => put(v, 1 + l, 6, 2, [0, 2, 1][x]), { names: LINE_MODES }),
    ext: (l) => bool("EXT PHASE " + "ABC"[l] + "→" + "BCD"[l], 0, l),
    wave: (m) => P("WAVE M" + (m + 1), 0, 7, (v) => bits(v[1 + (m >> 1)], m & 1 ? 3 : 0, 3),
        (v, x) => put(v, 1 + (m >> 1), m & 1 ? 3 : 0, 3, x), { names: WAVES }),
    on: (m) => P("M" + (m + 1) + " ON", 0, 1, (v) => (v[175 + m] & 0x80 ? 0 : 1), (v, x) => put(v, 175 + m, 7, 1, x ? 0 : 1), { bool: true }),

    // MENU 1-02 DETUNE
    fix: (m) => bool("PITCH FIX", 5 + 2 * m, 1),
    range: (m) => P("RANGE", 0, 1, (v) => v[5 + 2 * m] & 1, (v, x) => put(v, 5 + 2 * m, 0, 1, x), { names: ["×1", "×1/16"] }),
    polarity: (m) => P("POLARITY", 0, 1, (v) => v[6 + 2 * m] >> 7, (v, x) => put(v, 6 + 2 * m, 7, 1, x), { names: ["−", "+"] }),
    octave: (m) => P("OCTAVE", 0, 10, (v) => Math.floor((v[6 + 2 * m] & 0x7f) / 12),
        (v, x) => put(v, 6 + 2 * m, 0, 7, Math.min(127, x * 12 + ((v[6 + 2 * m] & 0x7f) % 12)))),
    note: (m) => P("NOTE", 0, 11, (v) => (v[6 + 2 * m] & 0x7f) % 12,
        (v, x) => put(v, 6 + 2 * m, 0, 7, Math.min(127, Math.floor((v[6 + 2 * m] & 0x7f) / 12) * 12 + x)), { names: NOTE }),
    fine: (m) => P("FINE", 0, 63, (v) => v[5 + 2 * m] >> 2, (v, x) => put(v, 5 + 2 * m, 2, 6, x)),
    harmonic: (m) => P("HARMONIC", 1, 64, (v) => {           // the nearest harmonic of the detune (0: below the note)
        const d = (v[6 + 2 * m] & 0x7f) * 64 + (v[5 + 2 * m] >> 2);
        if (!(v[6 + 2 * m] & 0x80) && d) return 0;
        let best = 1, bd = 1e9;
        HARM.forEach((h, i) => { const e = Math.abs(d - h); if (e < bd) { bd = e; best = i + 1; } });
        return best;
    }, (v, x) => { const d = HARM[clamp(x, 1, 64) - 1]; v[6 + 2 * m] = 0x80 | (d >> 6); put(v, 5 + 2 * m, 2, 6, d & 63); }),
    detuneCents: (v, m) => { const d = (v[6 + 2 * m] & 0x7f) * 100 + (v[5 + 2 * m] >> 2) * 100 / 64; return v[6 + 2 * m] & 0x80 ? d : -d; },
    fixedHz: (v, m) => {                                     // a fixed pitch: note 0 = F-1 (MIDI 5); ×1/16 four octaves down
        const n = 5 + (v[6 + 2 * m] & 0x7f) + (v[5 + 2 * m] >> 2) / 64 - (v[5 + 2 * m] & 1 ? 48 : 0);
        return 442 * 2 ** ((n - 69) / 12);
    },

    // envelopes: e 0..7 a module's DCA envelope, 8 the DCO (pitch) envelope; s the step 0..7
    rate: (e, s) => P("RATE " + (s + 1), 0, 99, (v) => rateOut(v[21 + 18 * s + e] & 0x7f), (v, x) => put(v, 21 + 18 * s + e, 0, 7, rateIn(x))),
    level: (e, s) => e === 8
        ? P("LEVEL " + (s + 1), -63, 63, (v) => (v[30 + 18 * s + 8] & 0x7f) - 64, (v, x) => put(v, 30 + 18 * s + 8, 0, 7, x + 64))
        : P("LEVEL " + (s + 1), 0, 99, (v) => { const b = v[30 + 18 * s + e] & 0x7f; return b > 28 ? b - 28 : 0; },
            (v, x) => put(v, 30 + 18 * s + e, 0, 7, x ? x + 28 : 0)),
    velRate: (e, s) => bool("VEL RATE " + (s + 1), 21 + 18 * s + e, 7),
    sustain: {                                               // the step that holds while the key is down (-1: none)
        get: (v, e) => { for (let s = 0; s < 8; s++) if (v[30 + 18 * s + e] & 0x80) return s; return -1; },
        set: (v, e, st) => { for (let s = 0; s < 8; s++) put(v, 30 + 18 * s + e, 7, 1, s === st ? 1 : 0); },
    },
    end: {
        get: (v, e) => bits(v[e === 8 ? 173 : 165 + e], 4, 3),
        set: (v, e, s) => put(v, e === 8 ? 173 : 165 + e, 4, 3, s),
    },
    dcaDepth: (m) => P("DEPTH", 0, 99, (v) => { const b = v[175 + m] & 0x7f; return b >= 99 ? 0 : 99 - b; },
        (v, x) => put(v, 175 + m, 0, 7, x ? 99 - x : 0x7f)),
    ampSens: (m) => P("AMP SENS", 0, 7, (v) => v[165 + m] & 7, (v, x) => put(v, 165 + m, 0, 3, x)),
    dcoDepth: P("DEPTH", 0, 63, (v) => 63 - (v[183] & 0x3f), (v, x) => put(v, 183, 0, 6, 63 - x)),
    dcoRange: P("RANGE", 0, 1, (v) => v[183] >> 7, (v, x) => put(v, 183, 7, 1, x), { names: ["NARROW", "WIDE"] }),
    totalLevel: P("TOTAL LEVEL", 0, 99, (v) => 99 - Math.min(99, v[174]), (v, x) => { v[174] = 99 - x; }),
    octaveShift: P("OCTAVE", -2, 2, (v) => (v[314] & 0x80 ? 1 : -1) * bits(v[314], 5, 2),
        (v, x) => { put(v, 314, 7, 1, x >= 0 ? 1 : 0); put(v, 314, 5, 2, Math.abs(x)); }),

    // key follow: which 0 a module's DCA (m), 1 the DCO, 2 the rate; i the point 0..5
    kfKey: (which, i, m = 0) => {
        const at = (which === 0 ? 184 + 12 * m : which === 1 ? 280 : 292) + 2 * i;
        return P("KEY " + (i + 1), 0, 127, (v) => v[at] & 0x7f, (v, x) => {   // the points stay in order
            if (i > 0) x = Math.max(x, v[at - 2] & 0x7f);
            if (i < 5) x = Math.min(x, v[at + 2] & 0x7f);
            v[at] = x;
        }, { fmt: noteName });
    },
    kfLevel: (which, i, m = 0) => {
        const at = (which === 0 ? 184 + 12 * m : which === 1 ? 280 : 292) + 2 * i + 1;
        if (which === 0) return P("LEVEL " + (i + 1), 0, 99, (v) => { const b = v[at] & 0x7f; return b >= 99 ? 0 : 99 - b; }, (v, x) => { v[at] = x ? 99 - x : 0x7f; });
        if (which === 1) return P("LEVEL " + (i + 1), 0, 63, (v) => 63 - (v[at] & 0x3f), (v, x) => { v[at] = 63 - x; });
        return P("RATE " + (i + 1), 0, 99, (v) => rateOut(v[at] & 0x7f), (v, x) => { v[at] = rateIn(x); });
    },
    // velocity: which 0 a module's DCA (m), 1 the DCO, 2 the rate
    velCurve: (which, m = 0) => { const at = which === 0 ? 304 + m : which === 1 ? 312 : 313; return P("CURVE", 1, 8, (v) => (v[at] >> 5) + 1, (v, x) => put(v, at, 5, 3, x - 1)); },
    velSens: (which, m = 0) => { const at = which === 0 ? 304 + m : which === 1 ? 312 : 313; return P("SENSITIVITY", 0, 31, (v) => v[at] & 31, (v, x) => put(v, at, 0, 5, x)); },

    // LFOs: t 0 vibrato, 1 tremolo
    lfoWave: (t) => P("WAVE", 0, 3, (v) => v[t ? 318 : 314] & 3, (v, x) => put(v, t ? 318 : 314, 0, 2, x), { names: LFO_WAVES }),
    lfoMulti: (t) => bool("MULTI", t ? 318 : 314, 3),
    lfoDepth: (t) => P("DEPTH", 0, 99, (v) => rateOut(v[(t ? 318 : 314) + 1] & 0x7f), (v, x) => { v[(t ? 318 : 314) + 1] = rateIn(x); }),
    lfoRate: (t) => P("RATE", 0, 99, (v) => rateOut(v[(t ? 318 : 314) + 2] & 0x7f), (v, x) => { v[(t ? 318 : 314) + 2] = rateIn(x); }),
    lfoDelay: (t) => P("DELAY", 0, 99, (v) => rateOut(v[(t ? 318 : 314) + 3] & 0x7f), (v, x) => { v[(t ? 318 : 314) + 3] = rateIn(x); }),
};

// MENU 1 COPY: a module's own bytes (wave, detune, DCA envelope and end, amp sens, depth, DCA KF, velocity) to another
export function copyModule(v, from, to) {
    if (from === to) return;
    voice.wave(to).set(v, voice.wave(from).get(v));
    v[5 + 2 * to] = v[5 + 2 * from]; v[6 + 2 * to] = v[6 + 2 * from];
    for (let s = 0; s < 8; s++) { v[21 + 18 * s + to] = v[21 + 18 * s + from]; v[30 + 18 * s + to] = v[30 + 18 * s + from]; }
    put(v, 165 + to, 0, 7, v[165 + from] & 0x77);
    put(v, 175 + to, 0, 7, v[175 + from] & 0x7f);
    for (let i = 0; i < 12; i++) v[184 + 12 * to + i] = v[184 + 12 * from + i];
    v[304 + to] = v[304 + from];
}

// ---- the operation (MENU 2) ------------------------------------------------------------------------------------------
// p: the patch 0..3, its 18 bytes of sound data at 28 + 18p
const SD = (p, i) => 28 + SD_LEN * p + i;
export const op = {
    name: { get: (o) => getName(o, 1), set: (o, s) => setName(o, 1, s) },
    keyAssign: P("KEY ASSIGN", 0, 8, (o) => Math.min(8, o[0]), (o, x) => { o[0] = x; }, { names: KEY_ASSIGN }),
    split: P("SPLIT POINT", 0, 127, (o) => o[16], (o, x) => { o[16] = x; }, { fmt: noteName }),
    split3: (i) => P(["LOWER", "MIDDLE", "UPPER"][i] + " SPLIT", 0, 127, (o) => o[17 + i], (o, x) => {   // in order
        if (i > 0) x = Math.max(x, o[16 + i] + 1);
        if (i < 2) x = Math.min(x, o[18 + i] - 1);
        o[17 + i] = clamp(x, 0, 127);
    }, { fmt: noteName }),
    xfOn: bool("POS CROSSFADE", 15, 1),
    xf: (i) => P(XF_NAMES[i], 0, 127, (o) => o[20 + i], (o, x) => { o[20 + i] = x; }, { fmt: noteName }),
    voiceBank: (p) => P("MEMORY", 0, 1, (o) => (o[SD(p, 0)] >> 6) & 1, (o, x) => put(o, SD(p, 0), 6, 1, x), { names: ["INTERNAL", "CARD"] }),
    voiceNum: (p) => P("VOICE", 0, 63, (o) => o[SD(p, 0)] & 63, (o, x) => put(o, SD(p, 0), 0, 6, x),
        { fmt: (x) => "ABCDEFGH"[x >> 3] + "-" + ((x & 7) + 1) }),
    solo: (p) => bool("SOLO", SD(p, 1), 3),
    portaMode: (p) => P("PORTA MODE", 0, 1, (o) => o[SD(p, 2)] >> 7, (o, x) => put(o, SD(p, 2), 7, 1, x), { names: ["TIME", "RATE"] }),
    portaTime: (p) => P("PORTA TIME", 0, 99, (o) => o[SD(p, 2)] & 0x7f, (o, x) => put(o, SD(p, 2), 0, 7, x)),
    bendRange: (p) => P("BEND RANGE", 0, 48, (o) => o[SD(p, 3)] & 0x3f, (o, x) => put(o, SD(p, 3), 0, 6, x)),
    bendRelease: (p) => bool("BEND RELEASE", SD(p, 3), 7),
    ctlSens: (p, c) => P("SENSITIVITY", -99, 99, (o) => signed(o[SD(p, 4 + 2 * c)]), (o, x) => { o[SD(p, 4 + 2 * c)] = toSigned(x); }),
    ctlDest: (p, c, k) => bool(CTL_DEST[k], SD(p, 5 + 2 * c), 7 - k),
    level: (p) => P("LEVEL", 0, 99, (o) => o[SD(p, 12)], (o, x) => { o[SD(p, 12)] = x; }),
    note: (p) => P("NOTE", -71, 71, (o) => signed(o[SD(p, 14)]), (o, x) => { o[SD(p, 14)] = toSigned(x); }),
    fine: (p) => P("FINE", 0, 63, (o) => o[SD(p, 13)] >> 2, (o, x) => put(o, SD(p, 13), 2, 6, x)),
    sustain: (p) => bool("SUSTAIN PEDAL", SD(p, 1), 4),
    velMin: (p) => P("VEL MIN", 1, 127, (o) => o[SD(p, 15)], (o, x) => { o[SD(p, 15)] = Math.min(x, o[SD(p, 16)]); }),
    velMax: (p) => P("VEL MAX", 1, 127, (o) => o[SD(p, 16)], (o, x) => { o[SD(p, 16)] = Math.max(x, o[SD(p, 15)]); }),
    velInv: (p) => bool("VEL INVERSE", SD(p, 1), 5),
    delay: (p) => P("DELAY TRIG", 0, 99, (o) => o[SD(p, 17)], (o, x) => { o[SD(p, 17)] = x; }),
    vibInv: (p) => bool("VIBRATO INV", SD(p, 1), 6),
    tremInv: (p) => bool("TREMOLO INV", SD(p, 1), 7),
};
// MENU 2-17 COMBI COPY: a patch's sound data (not its voice) to another
export const copyPatch = (o, from, to) => { if (from !== to) o.copyWithin(SD(to, 1), SD(from, 1), SD(from, SD_LEN)); };

// ---- velocity curves (a picture only: the firmware's estimates) -------------------------
export function velCurve(c, vel) {
    const x = vel / 127;
    if (c === 0) return x;
    if (c <= 3) return 1 - (1 - x) ** (1 + c);
    if (c <= 6) return x ** (c - 2);
    return 0.5 - 0.5 * Math.cos(Math.PI * x);
}

// ---- System Exclusive (Casio 44h, VZ-1: vz_sysex.h) -----------------------------------------------------------------
export const AREA_NORMAL = 0x40;                             // 41h..44h: COMBINATION patch 1..4
const head = (ch, cmd) => [0xf0, 0x44, 0x03, 0x00, 0x70 | (ch & 15), cmd];
function nibbles(d) {                                        // the bytes as nibbles (high first) and the checksum
    const out = []; let s = 0;
    for (const b of d) { out.push(b >> 4, b & 15); s += b; }
    out.push((128 - (s & 0x7f)) & 0x7f);
    return out;
}
export const voiceMsg = (v, ch = 0, area = AREA_NORMAL) => Uint8Array.from([...head(ch, 0x00), area, ...nibbles(v), 0xf7]);
export const opMsg = (o, ch = 0, area = AREA_NORMAL) => Uint8Array.from([...head(ch, 0x01), area, ...nibbles(o), 0xf7]);
export const requestVoiceMsg = (ch = 0, area = AREA_NORMAL) => Uint8Array.from([...head(ch, 0x10), area, 0xf7]);   // (CAL)
export const requestOpMsg = (ch = 0) => Uint8Array.from([...head(ch, 0x11), AREA_NORMAL, 0xf7]);                  // (CAL)
// a memory as MENU 3-02 SAVE sends it: 70 dd (dd 0 voices, 1 operations, 2 both), 74 the data, 71
export function bankMsgs(bank, ch = 0, what = 2) {
    const data = [];
    if (what !== 1) bank.voices.forEach((v) => data.push(...nibbles(v)));
    if (what !== 0) bank.ops.forEach((o) => data.push(...nibbles(o)));
    return [Uint8Array.from([...head(ch, 0x70), what, 0xf7]), Uint8Array.from([...head(ch, 0x74), ...data, 0xf7]),
            Uint8Array.from([...head(ch, 0x71), 0xf7])];
}
export const newBank = () => ({ voices: Array.from({ length: 64 }, initVoice), ops: Array.from({ length: 64 }, initOp) });

// the messages in a byte stream (a .syx file: one or many)
export function splitSysex(bytes) {
    const out = []; let start = -1;
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0xf0) start = i;
        else if (bytes[i] === 0xf7 && start >= 0) { out.push(bytes.subarray(start, i + 1)); start = -1; }
    }
    return out;
}
function unpack(m, at, n) {                                  // n bytes from nibbles at m[at..]; null on a bad checksum
    if (at + 2 * n >= m.length) return null;
    const d = new Uint8Array(n); let s = 0;
    for (let i = 0; i < n; i++) { d[i] = ((m[at + 2 * i] & 15) << 4) | (m[at + 2 * i + 1] & 15); s += d[i]; }
    return ((s + m[at + 2 * n]) & 0x7f) === 0 ? d : null;
}
// one message -> { type: "voice" | "op" | "bank" | "bankBegin" | "bankEnd" | "request", ch, ... } or null (not a VZ's)
export function parseMsg(m) {
    if (m.length < 7 || m[0] !== 0xf0 || m[1] !== 0x44 || m[2] !== 0x03 || m[3] !== 0x00 || (m[4] & 0xf0) !== 0x70) return null;
    const ch = m[4] & 15, cmd = m[5];
    if (cmd === 0x00 || cmd === 0x01) {
        const n = cmd ? OP_LEN : VOICE_LEN, d = unpack(m, 7, n);
        return d ? { type: cmd ? "op" : "voice", ch, area: m[6], data: d } : { type: "error", ch, why: "checksum" };
    }
    if (cmd === 0x70) return { type: "bankBegin", ch, what: m[6] };
    if (cmd === 0x71) return { type: "bankEnd", ch };
    if (cmd === 0x10 || cmd === 0x11) return { type: "request", ch, what: cmd === 0x10 ? "voice" : "op" };
    if (cmd === 0x74) {                                      // what the 70 said, or what the length says
        const n = m.length - 7, VR = 2 * VOICE_LEN + 1, OR = 2 * OP_LEN + 1;
        const what = n === 64 * (VR + OR) ? 2 : n === 64 * VR ? 0 : n === 64 * OR ? 1 : -1;
        if (what < 0) return { type: "error", ch, why: "a memory dump of an unknown length (" + n + " bytes)" };
        const bank = newBank(); let at = 6, bad = 0;
        if (what !== 1) for (let i = 0; i < 64; i++, at += VR) { const d = unpack(m, at, VOICE_LEN); if (d) bank.voices[i] = d; else bad++; }
        if (what !== 0) for (let i = 0; i < 64; i++, at += OR) { const d = unpack(m, at, OP_LEN); if (d) bank.ops[i] = d; else bad++; }
        return { type: "bank", ch, what, bank, bad };
    }
    return { type: "other", ch, cmd };
}
