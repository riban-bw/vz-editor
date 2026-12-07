// SPDX-License-Identifier: GPL-3.0-only
// The built-in sound: the VZ-riban firmware's engine (engine/vz_engine.wasm) in an AudioWorklet. app.js sends it the
// module's bytes, then the voice being edited, the operation's patch 1 sound data (its MENU 2 settings), the notes
// and the controllers; it renders 128 frames at a time (the engine's 44.1 kHz: app.js asks the AudioContext for
// that rate). It sends back where each note is in each envelope (the graphs' playheads), 30 times a second while
// that changes, nothing while it does not.
class VZEngine extends AudioWorkletProcessor {
    constructor() {
        super();
        this.e = null;
        this.posIn = 0;                         // frames since the playheads were last looked at
        this.pos = new Uint16Array(9 * 16);     // as last sent
        this.port.onmessage = ({ data: m }) => {
            if (m.type === "init") {
                this.e = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), {}).exports;
                this.port.postMessage({ type: "ready" });
                return;
            }
            const e = this.e;
            if (!e) return;
            switch (m.type) {
            case "voice": new Uint8Array(e.memory.buffer, e.vzw_voice(), 336).set(m.data); e.vzw_load(); break;
            case "fx": new Uint8Array(e.memory.buffer, e.vzw_fx(), 18).set(m.data); e.vzw_fx_load(); break;
            case "at": e.vzw_aftertouch(m.value); break;
            case "cc": e.vzw_cc(m.n, m.value); break;
            case "on": e.vzw_note_on(m.note, m.vel); break;
            case "off": e.vzw_note_off(m.note); break;
            case "bend": e.vzw_bend(m.value); break;
            case "alloff": e.vzw_all_off(); break;
            }
        };
    }
    process(inputs, outputs) {
        const out = outputs[0], L = out[0], R = out[1] || out[0], n = L.length;
        if (!this.e) return true;
        for (let at = 0; at < n; at += 128) {
            const k = Math.min(128, n - at);
            this.e.vzw_render(k);
            const f = new Float32Array(this.e.memory.buffer, this.e.vzw_out(), 2 * k);
            for (let i = 0; i < k; i++) { L[at + i] = f[2 * i]; R[at + i] = f[2 * i + 1]; }
        }
        if ((this.posIn += n) >= 1470) {        // 30 times a second (44.1 kHz)
            this.posIn = 0;
            const p = new Uint16Array(this.e.memory.buffer, this.e.vzw_env_pos(), 9 * 16);
            let same = true;
            for (let i = 0; i < p.length; i++) if (p[i] !== this.pos[i]) { same = false; break; }
            if (!same) {
                this.pos.set(p);
                this.port.postMessage({ type: "pos", data: this.pos.slice() });
            }
        }
        return true;
    }
}
registerProcessor("vz-engine", VZEngine);
