/* SPDX-License-Identifier: GPL-3.0-only */
/* The VZ-riban firmware's sound engine (vz_engine.h, vz_tables.h: copied from riban-bw/VZ-riban by update.sh) as a
 * WebAssembly module for the editor's built-in sound: one part playing the voice being edited, 16 notes, 44.1 kHz,
 * as the firmware plays NORMAL mode (its voice stealing and its soft limiter). No C library: built by build.sh.
 *
 * JavaScript (src/worklet.js): write 336 bytes at vzw_voice() and call vzw_load(); vzw_note_on / vzw_note_off;
 * vzw_render(n) (n a multiple of 16, at most VZW_MAX) leaves n frames, L R L R, as floats at vzw_out();
 * vzw_env_pos() where each note is in each envelope (the graphs' playheads).
 * What NORMAL mode takes from MENU 2, as the firmware does it (firmware/src/vz1.c: part_update, start_voice,
 * note_off): write a patch's 18 bytes of sound data at vzw_fx() and call vzw_fx_load(). PORTAMENTO and SOLO (2-01),
 * PITCH BEND range and release (2-02), the controllers (2-03..06), LEVEL (2-07), SUSTAIN PEDAL (2-10), VIBRATO and
 * TREMOLO INV (2-15, 2-16). Until then: MENU 2 as the firmware initializes it. The controllers from MIDI:
 * vzw_aftertouch(0..127), vzw_bend(0..16383), vzw_cc(number, value) for 1 WHEEL 1, 4 FOOT VR, 5 portamento time,
 * 64 sustain, 65 portamento on, 121 reset. (WHEEL 2 follows the firmware's CONT NO, 0 = off by default: not here.) */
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
static uint8_t fx[18] = { 0, 0x10, 0, 0x80 | 2, 0x80, 0, 0x80, 0, 0x80, 0, 0x80, 0, 99, 0, 0x80, 1, 127, 0 };   /* sd_init */
static uint8_t ctl[4];                          /* AFTER TOUCH, WHEEL 1, WHEEL 2, FOOT VR */
static uint16_t bend = 8192;
static uint8_t porta_on = 1, porta_t = 255;     /* MIDI 65, 5 (255: none came: MENU 2-01's time) */
static uint8_t lastnote = 60, stack[8], nstack; /* portamento's start; SOLO's held keys */

EXPORT(vzw_voice) uint8_t *vzw_voice(void) { return voice; }
EXPORT(vzw_out) float *vzw_out(void) { return out; }
EXPORT(vzw_max) uint32_t vzw_max(void) { return VZW_MAX; }

static void part_update(void);
EXPORT(vzw_load) void vzw_load(void)            /* the voice at vzw_voice(): sounding notes take it at once */
{
    vz_decode(&patch, voice);
    vz_part[0].patch = &patch;
    vz_patch_changed(0);                        /* (their envelopes follow it: vz_engine.h env_retarget) */
    part_update();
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

static void part_update(void)                   /* the firmware's part_update: MENU 2 and the controllers -> the part */
{
    vz_part_t *pt = &vz_part[0];
    int32_t pitch = 0, vd = 0, vr = 0, td = 0, tr = 0, bias = 0;
    uint32_t range = fx[3] & 0x3Fu, s;
    if (range > 48u) range = 48u;
    pt->bend_q12 = ((int32_t)bend - 8192) * (int32_t)range / 2;
    pt->bend_release = fx[3] >> 7;
    for (s = 0; s < 4u; s++) {
        uint8_t sens = fx[4u + 2u * s], en = fx[5u + 2u * s];
        int32_t amt = (int32_t)ctl[s] * (int32_t)(sens & 0x7Fu);       /* 0..12573 */
        if (!amt || !en) continue;
        if (!(sens & 0x80u)) amt = -amt;
        if (en & 0x80u) bias += amt;                                   /* DCA ENV BIAS */
        if (en & 0x40u) tr += amt / 99;
        if (en & 0x20u) td += amt / 99;
        if (en & 0x08u) pitch -= (amt < 0 ? -amt : amt) * 4;           /* PITCH- */
        if (en & 0x04u) pitch += (amt < 0 ? -amt : amt) * 4;           /* PITCH+ */
        if (en & 0x02u) vr += amt / 99;
        if (en & 0x01u) vd += amt / 99;
    }
    pt->mod_pitch_q12 = pitch;
    pt->vib_depth_add = vd; pt->vib_rate_add = vr; pt->trem_depth_add = td; pt->trem_rate_add = tr;
    pt->bias_q8 = bias;
    pt->vib_inv = (fx[1] >> 6) & 1u;
    pt->trem_inv = fx[1] >> 7;
    pt->level_q15 = (fx[12] > 99u ? 99 : fx[12]) * 331;
}

static uint32_t porta_time(void)                /* 0..99; 0 = none */
{
    uint32_t t = fx[2] & 0x7Fu;
    if (!porta_on) return 0;
    if (porta_t != 255u) t = porta_t * 99u / 127u;
    return t > 99u ? 99u : t;
}

static int32_t porta_rate(int32_t dist, uint32_t t)   /* TIME: the same time for any glide; RATE: per octave */
{
    uint32_t blocks = 1u + (t * t * 11u) / 40u;
    if (fx[2] & 0x80u) {
        int32_t s = 49152 / (int32_t)blocks;
        return s ? s : 1;
    }
    return dist / (int32_t)blocks ? dist / (int32_t)blocks : 1;
}

static void glide(vz_voice_t *x, uint32_t note, uint32_t t)   /* a sounding note to another key */
{
    x->pitch_to = ((int32_t)note - 69) * 4096;
    if (!t) x->pitch = x->pitch_to;
    else { int32_t d = x->pitch_to - x->pitch; x->porta_step = porta_rate(d < 0 ? -d : d, t); }
    x->note = (uint8_t)note; x->key = (uint8_t)note;
}

EXPORT(vzw_note_off) void vzw_note_off(uint32_t note);
EXPORT(vzw_note_on) void vzw_note_on(uint32_t note, uint32_t vel)
{
    vz_voice_t *v;
    uint32_t i, t;
    int32_t from = (int32_t)0x80000000;
    if (!loaded || note > 127u) return;
    if (!vel) { vzw_note_off(note); return; }
    if (vel > 127u) vel = 127u;
    if (nstack < 8u) stack[nstack++] = (uint8_t)note;
    t = porta_time();
    if (fx[1] & 0x08u)                          /* SOLO: one note, legato glides */
        for (i = 0; i < VZ_NVOICE; i++)
            if (vz_voice[i].active && vz_voice[i].gate) { glide(&vz_voice[i], note, t); vz_voice[i].held = 1; return; }
    for (i = 0; i < VZ_NVOICE; i++)             /* the same key again: that note goes */
        if (vz_voice[i].active && vz_voice[i].key == note) vz_voice_kill(&vz_voice[i]);
    if (t) from = ((int32_t)lastnote - 69) * 4096;
    v = alloc();
    vz_note_on(v, 0, note, vel, from);
    v->key = (uint8_t)note;
    if (t) { int32_t d = v->pitch_to - from; v->porta_step = porta_rate(d < 0 ? -d : d, t); }
    lastnote = (uint8_t)note;
}

EXPORT(vzw_note_off) void vzw_note_off(uint32_t note)
{
    uint32_t i, j, w = 0;
    for (j = 0; j < nstack; j++) if (stack[j] != note) stack[w++] = stack[j];
    nstack = (uint8_t)w;
    for (i = 0; i < VZ_NVOICE; i++) {
        vz_voice_t *v = &vz_voice[i];
        if (!v->active || !v->held || v->key != note) continue;
        if ((fx[1] & 0x08u) && w) { glide(v, stack[w - 1u], porta_time()); continue; }   /* SOLO: back to the last key held */
        v->held = 0;
        if (sustain && (fx[1] & 0x10u)) continue;   /* the pedal holds it (SUSTAIN PEDAL ENA) */
        vz_note_off(v);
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

EXPORT(vzw_fx) uint8_t *vzw_fx(void) { return fx; }
EXPORT(vzw_fx_load) void vzw_fx_load(void) { part_update(); }
EXPORT(vzw_bend) void vzw_bend(uint32_t value) { bend = (uint16_t)(value > 16383u ? 16383u : value); part_update(); }
EXPORT(vzw_aftertouch) void vzw_aftertouch(uint32_t value) { ctl[0] = (uint8_t)(value > 127u ? 127u : value); part_update(); }
EXPORT(vzw_cc) void vzw_cc(uint32_t n, uint32_t value)
{
    if (value > 127u) value = 127u;
    if (n == 1u) ctl[1] = (uint8_t)value;
    else if (n == 4u) ctl[3] = (uint8_t)value;
    else if (n == 5u) porta_t = (uint8_t)value;
    else if (n == 64u) vzw_sustain(value >= 64u);
    else if (n == 65u) porta_on = value >= 64u;
    else if (n == 121u) { bend = 8192; ctl[0] = ctl[1] = ctl[2] = ctl[3] = 0; vzw_sustain(0); }
    part_update();
}

EXPORT(vzw_all_off) void vzw_all_off(void)
{
    uint32_t i;
    for (i = 0; i < VZ_NVOICE; i++) vz_voice_kill(&vz_voice[i]);
    vz_part[0].notes = 0;
    sustain = 0; nstack = 0;
}

/* where each note is in each envelope, for the graphs' playheads: 9 envelopes (M1..M8's DCA, then the DCO) of 16
 * voices each, [e * 16 + voice], as vz_engine.h vz_env_pos says (0: no note there, or the module off) */
static uint16_t envpos[9u * VZ_NVOICE];
EXPORT(vzw_env_pos) uint16_t *vzw_env_pos(void)
{
    uint32_t i, m;
    for (i = 0; i < 9u * VZ_NVOICE; i++) envpos[i] = 0;
    if (!loaded) return envpos;
    for (i = 0; i < VZ_NVOICE; i++) {
        const vz_voice_t *v = &vz_voice[i];
        if (!v->active) continue;
        for (m = 0; m < 8u; m++)
            if (patch.m[m].on) envpos[m * VZ_NVOICE + i] = (uint16_t)vz_env_pos(&v->env[m], &patch.m[m].env, 1);
        envpos[8u * VZ_NVOICE + i] = (uint16_t)vz_env_pos(&v->penv, &patch.penv, 0);
    }
    return envpos;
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
