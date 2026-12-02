/* SPDX-License-Identifier: GPL-3.0-only */
/* The FM-1 VZ-1 firmware's sound engine (vz_engine.h, vz_tables.h: copied from riban-bw/fm-1_vz-1 by update.sh) as a
 * WebAssembly module for the editor's built-in sound: one part playing the voice being edited, 16 notes, 44.1 kHz,
 * as the firmware plays NORMAL mode (its voice stealing and its soft limiter). No C library: built by build.sh.
 *
 * JavaScript (src/worklet.js): write 336 bytes at vzw_voice() and call vzw_load(); vzw_note_on / vzw_note_off;
 * vzw_render(n) (n a multiple of 16, at most VZW_MAX) leaves n frames, L R L R, as floats at vzw_out(). */
#include "vz_engine.h"

#ifdef __wasm__
#define EXPORT(name) __attribute__((export_name(#name)))
#else
#define EXPORT(name)                            /* (built natively by test/engine_test.mjs, to compare) */
#endif
#define VZW_MAX 256u

static vz_patch_t patch;
static uint8_t voice[336];
static int32_t mix[2u * VZW_MAX];
static float out[2u * VZW_MAX];
static uint8_t sustain, loaded;

EXPORT(vzw_voice) uint8_t *vzw_voice(void) { return voice; }
EXPORT(vzw_out) float *vzw_out(void) { return out; }
EXPORT(vzw_max) uint32_t vzw_max(void) { return VZW_MAX; }

EXPORT(vzw_load) void vzw_load(void)            /* the voice at vzw_voice(): sounding notes take it at once */
{
    vz_decode(&patch, voice);
    vz_part[0].patch = &patch;
    vz_part[0].level_q15 = 32767;
    loaded = 1;
}

static vz_voice_t *alloc(void)                  /* as the firmware: free, else the oldest released, else the oldest */
{
    uint32_t v, best = 0xFFFFFFFFu;
    vz_voice_t *pick = &vz_voice[0];
    for (v = 0; v < VZ_NVOICE; v++) {
        vz_voice_t *x = &vz_voice[v];
        uint32_t score = !x->active ? 0u : !x->gate ? 0x40000000u + x->age : 0x80000000u + x->age;
        if (score < best) { best = score; pick = x; }
    }
    if (pick->active) vz_voice_kill(pick);
    return pick;
}

EXPORT(vzw_note_off) void vzw_note_off(uint32_t note);
EXPORT(vzw_note_on) void vzw_note_on(uint32_t note, uint32_t vel)
{
    vz_voice_t *v;
    uint32_t i;
    if (!loaded || note > 127u) return;
    if (!vel) { vzw_note_off(note); return; }
    for (i = 0; i < VZ_NVOICE; i++)             /* the same key again: that note goes */
        if (vz_voice[i].active && vz_voice[i].key == note) vz_voice_kill(&vz_voice[i]);
    v = alloc();
    vz_note_on(v, 0, note, vel > 127u ? 127u : vel, (int32_t)0x80000000);
    v->key = (uint8_t)note;
}

EXPORT(vzw_note_off) void vzw_note_off(uint32_t note)
{
    uint32_t i;
    for (i = 0; i < VZ_NVOICE; i++) {
        vz_voice_t *v = &vz_voice[i];
        if (!v->active || !v->gate || v->key != note) continue;
        if (sustain) v->held = 0;               /* (the pedal's up: then) */
        else vz_note_off(v);
    }
}

EXPORT(vzw_sustain) void vzw_sustain(uint32_t on)
{
    uint32_t i;
    sustain = on != 0;
    if (!sustain)
        for (i = 0; i < VZ_NVOICE; i++)
            if (vz_voice[i].active && vz_voice[i].gate && !vz_voice[i].held) vz_note_off(&vz_voice[i]);
}

EXPORT(vzw_bend) void vzw_bend(int32_t q12) { vz_part[0].bend_q12 = q12; }   /* semitones, Q12 */

EXPORT(vzw_all_off) void vzw_all_off(void)
{
    uint32_t i;
    for (i = 0; i < VZ_NVOICE; i++) vz_voice_kill(&vz_voice[i]);
    vz_part[0].notes = 0;
    sustain = 0;
}

EXPORT(vzw_active) uint32_t vzw_active(void)
{
    uint32_t i, n = 0;
    for (i = 0; i < VZ_NVOICE; i++) n += vz_voice[i].active;
    return n;
}

EXPORT(vzw_render) void vzw_render(uint32_t n)
{
    uint32_t i;
    if (n > VZW_MAX) n = VZW_MAX;
    n -= n % VZ_BLOCK;
    for (i = 0; i < 2u * n; i++) mix[i] = 0;
    if (loaded) vz_render(mix, n);
    for (i = 0; i < 2u * n; i++) {              /* the firmware's soft knee above -6 dBFS */
        int32_t x = mix[i], a = x < 0 ? -x : x;
        if (a > 16384) { a = 16384 + ((a - 16384) >> 1); if (a > 32767) a = 32767; x = x < 0 ? -a : a; }
        out[i] = (float)x * (1.0f / 32768.0f);
    }
}
