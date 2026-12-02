// SPDX-License-Identifier: GPL-3.0-only
// The built-in sound: the FM-1 VZ-1 firmware's engine (engine/vz_engine.wasm) in an AudioWorklet. app.js sends it the
// module's bytes, then the voice being edited and the notes; it renders 128 frames at a time (the engine's 44.1 kHz:
// app.js asks the AudioContext for that rate).
class VZEngine extends AudioWorkletProcessor {
    constructor() {
        super();
        this.e = null;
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
            case "on": e.vzw_note_on(m.note, m.vel); break;
            case "off": e.vzw_note_off(m.note); break;
            case "sustain": e.vzw_sustain(m.on ? 1 : 0); break;
            case "bend": e.vzw_bend(m.q12 | 0); break;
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
        return true;
    }
}
registerProcessor("vz-engine", VZEngine);
