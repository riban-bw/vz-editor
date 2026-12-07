/* SPDX-License-Identifier: GPL-3.0-only */
/* The VZ-1 sound source: Casio's iPD (interactive Phase Distortion), 8 modules in 4 lines, as the VZ-1 / VZ-10M
 * owner's manual describes it ("VZ-1 Theory: iPD Modular Sound System", pp. 12-15):
 *
 *   modules     M1..M8, each a DCO (SINE, SAW1..SAW5, NOISE1, NOISE2; detune or fixed pitch) and a DCA (an 8-step
 *               envelope with sustain and end points, envelope depth, 6-point key follow, velocity curve and
 *               sensitivity, AMP SENS for tremolo and the controllers' DCA ENV BIAS)
 *   lines       A = M1,M2  B = M3,M4  C = M5,M6  D = M7,M8, each MIX (M1 + M2), RING (M2 + M1 x M2) or
 *               PHASE (M2(M1)); with EXT PHASE a line does not sound but becomes the phase of the second module of
 *               the next line: B = M3 + M4(A), M4(A) + M3 x M4(A), M4(M3 + A)
 *   per voice   one DCO (pitch) envelope, 8 steps, depth and range; pitch key follow; pitch velocity; key follow
 *               rate and velocity rate (with a per-step enable); vibrato and tremolo (4 waves, depth, rate, delay,
 *               MULTI); octave; total level
 *
 * Integers only (the chip has no FPU). Levels are attenuations in units of 0.75 dB (1/8 of 6 dB), as the VZ's own
 * data is: an envelope level of 99 is 127 inside, 1 is 29, 0 is silence. The constants the real instrument does not
 * document are marked CAL (docs/VZ1-CALIBRATION.md says what they stand for and how to measure them).
 *
 * Use: vz_decode() a 336-byte voice into a vz_patch_t once (main loop); the audio ISR runs vz_render(). */
#ifndef VZ_ENGINE_H
#define VZ_ENGINE_H
#include <stdint.h>
#include "vz_tables.h"

#define VZ_NVOICE 16u                           /* the VZ-1's polyphony: 16 notes */
#define VZ_NPART 8u                             /* combination: 4 patches, multi channel: 8 areas */
#define VZ_PM_SHIFT 18                          /* CAL: a full-scale modulator moves the phase +-2 cycles */
#define VZ_ATT_MAX (127 << 8)                   /* (Q8 units) beyond this a module is silent */

enum { VZ_SINE, VZ_SAW1, VZ_SAW2, VZ_SAW3, VZ_SAW4, VZ_SAW5, VZ_NOISE1, VZ_NOISE2 };
enum { VZ_MIX, VZ_PHASE, VZ_RING };             /* the line byte's top two bits (VZ data 1..4) */
enum { VZ_LFO_TRI, VZ_LFO_SAWUP, VZ_LFO_SAWDOWN, VZ_LFO_SQUARE };

/* ---- a voice (patch, tone) decoded from the VZ's 336-byte internal format (docs/VZ1-DATA.md) */
typedef struct {
    uint8_t rate[8], lvl[8];                    /* rate 0..127; DCA level 0..127 (0, 29..127), DCO level 1..127 (64 = 0) */
    uint8_t velrate;                            /* bit s: VEL RATE acts on step s (MENU 1-17 pages 2, 3) */
    int8_t sus, end;                            /* sustain step (-1: none), end step 0..7 */
} vz_envdata_t;

typedef struct {
    vz_envdata_t env;
    uint8_t on, wave, fix, x16;
    int32_t pitch;                              /* Q12 semitones: the detune (key-tracked), or with fix the pitch */
    uint8_t depth_att;                          /* ENV DEPTH as attenuation units (99 -> 0, 0 -> 127) */
    uint8_t kf_key[6], kf_att[6];               /* KF LEVEL: key (MIDI note), attenuation units (level 99 -> 0) */
    uint8_t vcurve, vsens, amp_sens;            /* VEL LEVEL curve 0..7, sensitivity 0..31; AMP SENS 0..7 */
} vz_module_t;

typedef struct {
    vz_module_t m[8];
    uint8_t line[4], ext[3];                    /* line mode; ext[l]: line l is the phase of line l+1 */
    vz_envdata_t penv;                          /* the DCO (pitch) envelope */
    uint8_t p_depth, p_wide;                    /* ENV DEPTH 0..63, RANGE (1 WIDE: a level step is 100 cents) */
    uint8_t pkf_key[6], pkf_lvl[6];             /* DCO KF LEVEL: 0..63 */
    uint8_t rkf_key[6], rkf_rate[6];            /* KF RATE: added to the envelopes' rates */
    uint8_t p_vcurve, p_vsens, r_vcurve, r_vsens;
    int8_t octave;                              /* -2..+2 */
    uint8_t vib_wave, vib_multi, vib_depth, vib_rate, vib_delay;
    uint8_t trem_wave, trem_multi, trem_depth, trem_rate, trem_delay;
    uint8_t total_att;                          /* TOTAL LEVEL as attenuation (99 -> 0) */
    uint8_t used;                               /* bit m: module m is heard or modulates something */
    char name[13];
} vz_patch_t;

static void vz_envdata(vz_envdata_t *e, const uint8_t *d, uint32_t m, uint32_t endbyte)
{
    uint32_t s;
    e->sus = -1;
    e->velrate = 0;
    for (s = 0; s < 8u; s++) {
        uint8_t r = d[21u + 18u * s + m], l = d[30u + 18u * s + m];
        e->rate[s] = r & 0x7Fu;
        e->lvl[s] = l & 0x7Fu;
        if (r & 0x80u) e->velrate |= (uint8_t)(1u << s);
        if ((l & 0x80u) && e->sus < 0) e->sus = (int8_t)s;
    }
    e->end = (int8_t)((d[endbyte] >> 4) & 7u);
    if (e->sus > e->end) e->sus = -1;
}

static void vz_decode(vz_patch_t *p, const uint8_t *d)
{
    uint32_t m, i;
    for (i = 0; i < 4u; i++) p->line[i] = (uint8_t)(d[1u + i] >> 6) > 2u ? 0u : (uint8_t)(d[1u + i] >> 6);
    for (i = 0; i < 3u; i++) p->ext[i] = (uint8_t)((d[0] >> i) & 1u);   /* (bit 0: A -> B, as VZEdit reads it) */
    for (m = 0; m < 8u; m++) {
        vz_module_t *x = &p->m[m];
        uint8_t lb = d[1u + m / 2u], b0 = d[5u + 2u * m], b1 = d[6u + 2u * m];
        int32_t det = (int32_t)(b1 & 0x7Fu) * 4096 + (int32_t)(b0 >> 2) * 64;   /* notes + 1/64 semitone steps */
        x->wave = (uint8_t)(m & 1u ? (lb >> 3) & 7u : lb & 7u);
        x->fix = (b0 >> 1) & 1u;
        x->x16 = b0 & 1u;
        if (x->fix)                             /* a fixed pitch: note 0 = F-1 (MIDI 5); x1/16 four octaves lower */
            x->pitch = (5 - 69) * 4096 + det - (x->x16 ? 48 * 4096 : 0);
        else
            x->pitch = b1 & 0x80u ? det : -det;
        vz_envdata(&x->env, d, m, 165u + m);
        x->amp_sens = d[165u + m] & 7u;
        x->on = !(d[175u + m] & 0x80u);
        x->depth_att = d[175u + m] & 0x7Fu;
        for (i = 0; i < 6u; i++) {
            x->kf_key[i] = d[184u + 12u * m + 2u * i] & 0x7Fu;
            x->kf_att[i] = d[185u + 12u * m + 2u * i] & 0x7Fu;
        }
        x->vcurve = d[304u + m] >> 5;
        x->vsens = d[304u + m] & 0x1Fu;
    }
    vz_envdata(&p->penv, d, 8u, 173u);
    p->p_wide = d[183] >> 7;
    p->p_depth = (uint8_t)(63u - (d[183] & 0x3Fu));
    for (i = 0; i < 6u; i++) {
        int32_t l = 63 - (int32_t)(d[281u + 2u * i] & 0x3Fu);
        p->pkf_key[i] = d[280u + 2u * i] & 0x7Fu;
        p->pkf_lvl[i] = (uint8_t)l;
        p->rkf_key[i] = d[292u + 2u * i] & 0x7Fu;
        p->rkf_rate[i] = d[293u + 2u * i] & 0x7Fu;
    }
    p->p_vcurve = d[312] >> 5; p->p_vsens = d[312] & 0x1Fu;
    p->r_vcurve = d[313] >> 5; p->r_vsens = d[313] & 0x1Fu;
    p->octave = (int8_t)((d[314] >> 5) & 3u);
    if (p->octave > 2) p->octave = 2;
    if (!(d[314] & 0x80u)) p->octave = (int8_t)-p->octave;
    p->vib_multi = (d[314] >> 3) & 1u; p->vib_wave = d[314] & 3u;
    p->vib_depth = d[315] & 0x7Fu; p->vib_rate = d[316] & 0x7Fu; p->vib_delay = d[317] & 0x7Fu;
    p->trem_multi = (d[318] >> 3) & 1u; p->trem_wave = d[318] & 3u;
    p->trem_depth = d[319] & 0x7Fu; p->trem_rate = d[320] & 0x7Fu; p->trem_delay = d[321] & 0x7Fu;
    p->total_att = d[174] & 0x7Fu;
    for (i = 0; i < 12u; i++) {
        char c = (char)d[322u + i];
        p->name[i] = c >= 32 && c < 127 ? c : ' ';
    }
    p->name[12] = 0;
    /* what is used: the second module of a line that sounds or feeds the next; the first one unless it is muted */
    p->used = 0;
    for (m = 0; m < 8u; m++)
        if (p->m[m].on) p->used |= (uint8_t)(1u << m);
}

/* ---- a key follow curve: 6 points (key, value), straight lines between them, flat outside */
static int32_t vz_kf(const uint8_t *key, const uint8_t *val, uint32_t note)
{
    uint32_t i;
    if (note <= key[0]) return val[0];
    for (i = 1; i < 6u; i++)
        if (note <= key[i]) {
            int32_t k0 = key[i - 1u], k1 = key[i], v0 = val[i - 1u], v1 = val[i];
            if (k1 <= k0) return v1;
            return v0 + (v1 - v0) * ((int32_t)note - k0) / (k1 - k0);
        }
    return val[5];
}

/* ---- the running state of one note */
enum { ENV_OFF, ENV_RUN, ENV_SUS, ENV_HOLD, ENV_FADE };   /* FADE: a release's fade to 0 past the steps */
typedef struct {
    int32_t lvl, tgt;                           /* Q16 level units */
    uint32_t inc;
    uint8_t step, state;
} vz_env_t;

typedef struct {
    vz_env_t env[8], penv;
    uint32_t ph[8], inc[8];
    int32_t amp[8], damp[8];                    /* Q15 now, the step per sample to the next block's */
    uint32_t noise[8];
    int32_t nlp[8];
    uint32_t vib_ph, trem_ph, vib_wait, trem_wait;
    int32_t pitch;                              /* Q12 semitones from A4: the key (with portamento: where it is) */
    int32_t pitch_to;                           /* where portamento goes */
    int32_t kf_att[8], vel_att[8];              /* per note, fixed at the key down: Q8 units */
    int32_t p_scale;                            /* pitch env: Q12 semitones per level step, with depth, kf, velocity */
    int32_t lvl_q15;                            /* this note's level: positional crossfade (1.0 = 32767) */
    int32_t porta_step;                         /* portamento: Q12 semitones per block (0: the part's rate) */
    uint8_t rate_add[8 + 1];                    /* key follow rate (all), velocity rate (the enabled steps) */
    uint8_t vrate;
    uint8_t note, key, vel, part, gate, held, active, release_bend;
    uint32_t age;
    uint32_t gen;                               /* the part's patch generation its envelopes follow */
} vz_voice_t;

/* what a part (NORMAL: the one; COMBINATION: patch 1..4; MULTI CHANNEL: areas 1..8) plays through, block by block.
 * The main loop writes it (vz_part_t), the ISR reads it: values that change together are only taken per block. */
typedef struct {
    vz_patch_t *patch;
    int32_t bend_q12;                           /* pitch bend now (semitones Q12), MENU 2-02 range applied */
    int32_t pitch_q12;                          /* COMBINATION PITCH (MENU 2-08), MULTI PITCH (2-18), master tune */
    int32_t mod_pitch_q12;                      /* controllers' PITCH+/- (aftertouch, wheels, foot VR) */
    int32_t vib_depth_add, vib_rate_add, trem_depth_add, trem_rate_add;   /* controllers, internal units */
    int32_t bias_q8;                            /* DCA ENV BIAS: attenuation (Q8 units, x AMP SENS / 7 in the engine) */
    int32_t level_q15;                          /* LEVEL (MENU 2-07), MIDI volume, the area's level */
    uint32_t porta_q12;                         /* portamento: Q12 semitones per block (0 = off) */
    uint8_t vib_inv, trem_inv, bend_release;
    uint32_t vib_ph, trem_ph, vib_wait, trem_wait;   /* the LFOs when not MULTI: shared by the part's notes */
    uint8_t notes;                              /* notes sounding (for the shared LFO's delay) */
    uint32_t gen;                               /* the patch's generation: vz_patch_changed() counts it up */
} vz_part_t;

static vz_voice_t vz_voice[VZ_NVOICE];
static vz_part_t vz_part[VZ_NPART];
static uint32_t vz_age;
static int32_t vz_master_q12;                   /* MASTER TUNE (MENU 3-00) */

/* attenuation (Q8 units of 0.75 dB) -> Q15 */
static int32_t vz_att_lin(int32_t att)
{
    if (att <= 0) return 32767;
    if (att >= VZ_ATT_MAX) return 0;
    return (int32_t)VZ_EXP2[(att >> 3) & 255] >> (att >> 11);
}

/* pitch (Q12 semitones from A4) -> phase step per sample */
static uint32_t vz_pitch_inc(int32_t p)
{
    int32_t top = 60 * 4096;                    /* VZ_INC_TOP starts at A9 */
    int32_t d = top - p, oct;
    uint32_t k;
    if (d < 0) d = 0;                           /* (nothing above A9 + an octave) */
    oct = d / 49152;
    d -= oct * 49152;
    if (d) { oct++; d = 49152 - d; }            /* the octave below and up from there */
    if (oct > 31) return 0;
    k = (uint32_t)d >> 6;                       /* 1/64 semitone */
    if (k > 767u) k = 767u;
    return VZ_INC_TOP[k] >> oct;
}

static int32_t vz_lfo(uint32_t ph, uint32_t wave, int bipolar_tri)   /* Q15; unipolar 0..32767 except TRI */
{
    uint32_t x = ph >> 17;                      /* 0..32767 */
    switch (wave) {
    case VZ_LFO_SAWUP: return (int32_t)x;
    case VZ_LFO_SAWDOWN: return 32767 - (int32_t)x;
    case VZ_LFO_SQUARE: return ph & 0x80000000u ? 0 : 32767;
    default: {
        int32_t t = x < 16384u ? (int32_t)x * 2 : (32767 - (int32_t)x) * 2;   /* 0..32767..0 */
        return bipolar_tri ? t * 2 - 32767 : t;
    }
    }
}

/* ---- envelopes */
static void env_go(vz_env_t *e, const vz_envdata_t *d, uint32_t step, int32_t rate_add, int dca)
{
    int32_t r = d->rate[step] + rate_add;
    e->step = (uint8_t)step;
    e->tgt = dca ? (int32_t)d->lvl[step] << 16 : ((int32_t)d->lvl[step] - 64) << 16;
    e->inc = VZ_RATE[r > 127 ? 127 : r < 0 ? 0 : r];
    e->state = ENV_RUN;
}

static int32_t vz_step_rate(const vz_voice_t *v, const vz_envdata_t *d, uint32_t step)
{
    return v->rate_add[0] + ((d->velrate >> step) & 1u ? v->vrate : 0);
}

static void env_tick(vz_voice_t *v, vz_env_t *e, const vz_envdata_t *d, int dca)
{
    if (e->state != ENV_RUN && e->state != ENV_FADE) return;
    if (e->lvl < e->tgt) { e->lvl += (int32_t)e->inc; if (e->lvl < e->tgt) return; }
    else if (e->lvl > e->tgt) { e->lvl -= (int32_t)e->inc; if (e->lvl > e->tgt) return; }
    e->lvl = e->tgt;
    if ((int32_t)e->step == d->sus && v->gate) { e->state = ENV_SUS; return; }
    if ((int32_t)e->step >= d->end) { e->state = ENV_HOLD; return; }
    env_go(e, d, e->step + 1u, vz_step_rate(v, d, e->step + 1u), dca);
}

static void env_release(vz_voice_t *v, vz_env_t *e, const vz_envdata_t *d, int dca)
{
    if (e->state == ENV_OFF) return;
    if (d->sus >= 0 && (int32_t)e->step <= d->sus) {
        if (d->sus < d->end) env_go(e, d, (uint32_t)d->sus + 1u, vz_step_rate(v, d, (uint32_t)d->sus + 1u), dca);
        else { e->tgt = 0; e->inc = VZ_RATE[100]; e->state = ENV_FADE; e->step = 7; }   /* (SS at the end: a short fade) */
    } else if (e->state == ENV_HOLD && dca && e->lvl > 0) {
        e->tgt = 0; e->inc = VZ_RATE[100]; e->state = ENV_FADE; e->step = 7;          /* no SS: held level fades */
    }
}

/* the patch changed under a sounding note: its envelope goes on from where it is to the new shape's. The step it is
 * on (the end step, if the end is now before it) is aimed again at its new level and rate; from there it goes on as
 * the new shape says: held at the sustain (with the key down), on to the next step, or held at the (new) end. So an
 * envelope held at a level the shape no longer has moves to the new one (an end now at 0 decays to 0). Unchanged, it
 * is where it was: the step's level is reached at once and the state is as before. A release's fade, and a released
 * note already silent at its end, are left to end. */
static void env_retarget(vz_voice_t *v, vz_env_t *e, const vz_envdata_t *d, int dca)
{
    uint32_t step = e->step;
    if (e->state == ENV_OFF || e->state == ENV_FADE) return;
    if (e->state == ENV_HOLD && !v->gate && e->lvl == 0) return;
    if (step > (uint32_t)d->end) step = (uint32_t)d->end;
    env_go(e, d, step, vz_step_rate(v, d, step), dca);
}

/* a part's patch was decoded again (an edit, a COMPARE, a new voice): its sounding notes' envelopes follow it, each
 * at its next block (main loop: only the count changes here; the ISR does the rest) */
static void vz_patch_changed(uint32_t part)
{
    if (part < VZ_NPART) vz_part[part].gen++;
}

/* ---- where a note is in an envelope, for a display's playhead (not used by the sound): 12 bits. 0: the envelope
 * is off; else the phase (bits 10-11: 0 a step, 1 sustained, 2 held at the end, 3 the release's fade after the end,
 * from the end step's level), the step (7-9) and how far through it (0-6: 0..127; a note at the very start of
 * step 1 says 1, so that it is not 0). How far is by level, not time: the point on the step's drawn line that has
 * the level now (a release that starts mid-step shows where its level meets the line). The LV2 plugin's GUIs and
 * VZ Editor draw it. */
static uint32_t vz_env_pos(const vz_env_t *e, const vz_envdata_t *d, int dca)
{
    uint32_t phase = 0, step = e->step;
    int64_t from, to, frac = 127;
#define VZ_LV(s) (dca ? (int64_t)d->lvl[s] << 16 : ((int64_t)d->lvl[s] - 64) << 16)
    switch (e->state) {
    case ENV_OFF: return 0;
    case ENV_SUS: phase = 1; break;
    case ENV_HOLD: phase = 2; break;
    default:
        if (e->state == ENV_FADE) {             /* env_release's fade: from the end step down to 0 */
            phase = 3;
            step = (uint32_t)d->end;
            from = VZ_LV(step); to = 0;
        } else {
            from = step ? VZ_LV(step - 1u) : 0; to = e->tgt;
        }
        if (to != from) {
            frac = ((int64_t)e->lvl - from) * 127 / (to - from);
            frac = frac < 0 ? 0 : frac > 127 ? 127 : frac;
        }
        break;
    }
#undef VZ_LV
    if (!phase && !step && !frac) frac = 1;
    return phase << 10 | (step & 7u) << 7 | (uint32_t)frac;
}

/* ---- note on / off (main loop; the ISR skips a voice while it is set up: active is written last) */
static void vz_note_on(vz_voice_t *v, uint32_t part, uint32_t note, uint32_t vel, int32_t from_pitch)
{
    const vz_patch_t *p = vz_part[part].patch;
    uint32_t m, rv;
    int32_t pkf, pv;
    v->active = 0;
    v->part = (uint8_t)part;
    v->note = (uint8_t)note;
    v->vel = (uint8_t)vel;
    v->gate = 1;
    v->held = 1;
    v->age = ++vz_age;
    v->gen = vz_part[part].gen;
    v->pitch_to = ((int32_t)note - 69) * 4096;
    v->pitch = from_pitch == (int32_t)0x80000000 ? v->pitch_to : from_pitch;
    v->lvl_q15 = 32767;
    v->porta_step = 0;
    v->rate_add[0] = (uint8_t)vz_kf(p->rkf_key, p->rkf_rate, note);
    rv = VZ_VELCURVE[p->r_vcurve * 128u + vel];
    v->vrate = (uint8_t)((rv * p->r_vsens) >> 6);                     /* CAL: up to +~124 */
    pkf = vz_kf(p->pkf_key, p->pkf_lvl, note);                        /* 0..63 */
    pv = 255 - (int32_t)(((255u - VZ_VELCURVE[p->p_vcurve * 128u + vel]) * p->p_vsens) >> 5);   /* 255: full */
    if (pv < 0) pv = 0;
    /* a step of the pitch envelope: WIDE 100 cents, NARROW 25 (CAL), times depth/63, key follow/63, velocity */
    v->p_scale = (p->p_wide ? 4096 : 1024) * (int32_t)p->p_depth / 63 * pkf / 63 * pv / 255;
    for (m = 0; m < 8u; m++) {
        const vz_module_t *x = &p->m[m];
        uint32_t c = VZ_VELCURVE[x->vcurve * 128u + vel];
        v->kf_att[m] = vz_kf(x->kf_key, x->kf_att, note) << 8;
        v->vel_att[m] = (int32_t)(((255u - c) * x->vsens) << 1);      /* Q8: sens 31 -> up to ~62 units (46 dB) CAL */
        v->env[m].lvl = 0;
        v->env[m].state = ENV_OFF;
        if (x->on) env_go(&v->env[m], &x->env, 0, vz_step_rate(v, &x->env, 0), 1);
        v->ph[m] = 0;
        v->amp[m] = 0;
        v->damp[m] = 0;
        v->noise[m] = 0x9E3779B9u ^ (note << 8) ^ m ^ v->age;
        v->nlp[m] = 0;
    }
    v->penv.lvl = ((int32_t)p->penv.lvl[0] - 64) << 16;
    env_go(&v->penv, &p->penv, 0, vz_step_rate(v, &p->penv, 0), 0);
    v->vib_ph = 0; v->trem_ph = 0;
    v->vib_wait = VZ_LFO_DELAY[p->vib_delay];
    v->trem_wait = VZ_LFO_DELAY[p->trem_delay];
    if (!vz_part[part].notes++) {               /* the shared LFOs restart their delay with the first note */
        vz_part[part].vib_wait = v->vib_wait;
        vz_part[part].trem_wait = v->trem_wait;
    }
    v->active = 1;
}

static void vz_note_off(vz_voice_t *v)
{
    const vz_patch_t *p = vz_part[v->part].patch;
    uint32_t m;
    if (!v->gate) return;
    v->gate = 0;
    for (m = 0; m < 8u; m++)
        env_release(v, &v->env[m], &p->m[m].env, 1);
    env_release(v, &v->penv, &p->penv, 0);
    if (vz_part[v->part].notes) vz_part[v->part].notes--;
}

static void vz_voice_kill(vz_voice_t *v)
{
    if (v->active && v->gate && vz_part[v->part].notes) vz_part[v->part].notes--;
    v->active = 0;
    v->gate = 0;
}

/* ---- one module's next sample */
static inline int32_t vz_osc(vz_voice_t *v, uint32_t m, uint32_t wave, uint32_t ph)
{
    switch (wave) {
    case VZ_NOISE1: {
        uint32_t x = v->noise[m];
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        v->noise[m] = x;
        return (int32_t)x >> 16;
    }
    case VZ_NOISE2: {                           /* a sine whose phase wanders: narrow-band noise at the pitch (CAL) */
        uint32_t x = v->noise[m];
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        v->noise[m] = x;
        v->nlp[m] += (((int32_t)x >> 16) - v->nlp[m]) >> 5;
        ph += (uint32_t)v->nlp[m] << 17;
        return VZ_WAVE[ph >> (32 - VZ_WAVE_BITS)];
    }
    default:
        return VZ_WAVE[(wave << VZ_WAVE_BITS) + (ph >> (32 - VZ_WAVE_BITS))];
    }
}

/* ---- the block: control rate (envelopes, pitch, LFOs) for one voice; returns 0 when it has ended */
static int vz_voice_block(vz_voice_t *v)
{
    vz_part_t *pt = &vz_part[v->part];
    const vz_patch_t *p = pt->patch;
    int32_t pitch, lfo, vdep, tdep, trem_u = 0, any = 0;
    uint32_t m, vr, tr;

    /* portamento */
    if (v->pitch != v->pitch_to) {
        int32_t d = v->pitch_to - v->pitch, s = v->porta_step ? v->porta_step : (int32_t)pt->porta_q12;
        if (!s || (d <= s && d >= -s)) v->pitch = v->pitch_to;
        else v->pitch += d > 0 ? s : -s;
    }
    if (v->gen != pt->gen) {                    /* the patch changed: the envelopes follow it (env_retarget) */
        v->gen = pt->gen;
        env_retarget(v, &v->penv, &p->penv, 0);
        for (m = 0; m < 8u; m++)
            if (p->m[m].on) env_retarget(v, &v->env[m], &p->m[m].env, 1);
    }
    env_tick(v, &v->penv, &p->penv, 0);
    pitch = v->pitch + p->octave * 49152 + pt->pitch_q12 + pt->mod_pitch_q12 + vz_master_q12;
    if (v->gate || pt->bend_release) pitch += pt->bend_q12;
    pitch += ((v->penv.lvl >> 8) * v->p_scale) >> 8;                   /* (+-16128 x <= 4096: fits) */

    /* vibrato */
    vdep = p->vib_depth + pt->vib_depth_add;
    vr = (uint32_t)(p->vib_rate + pt->vib_rate_add);
    if (vr > 127u) vr = (int32_t)vr < 0 ? 0u : 127u;
    if (vdep > 0) {
        uint32_t *ph = p->vib_multi ? &v->vib_ph : &pt->vib_ph;
        if (p->vib_multi && v->vib_wait) v->vib_wait--;
        else if (!p->vib_multi && pt->vib_wait) ;                      /* (the part counts its own delay) */
        else {
            if (vdep > 127) vdep = 127;
            lfo = vz_lfo(*ph, p->vib_wave, 1);
            if (pt->vib_inv) lfo = -lfo;
            pitch += (lfo * vdep) >> 9;                                /* CAL: depth 127 -> +-2 semitones */
        }
        if (p->vib_multi) *ph += VZ_LFO_INC[vr];
    }
    /* tremolo */
    tdep = p->trem_depth + pt->trem_depth_add;
    tr = (uint32_t)(p->trem_rate + pt->trem_rate_add);
    if (tr > 127u) tr = (int32_t)tr < 0 ? 0u : 127u;
    if (tdep > 0) {
        uint32_t *ph = p->trem_multi ? &v->trem_ph : &pt->trem_ph;
        if (p->trem_multi && v->trem_wait) v->trem_wait--;
        else if (!p->trem_multi && pt->trem_wait) ;
        else {
            int32_t u;
            if (tdep > 127) tdep = 127;
            u = vz_lfo(*ph, p->trem_wave, 0);
            if (p->trem_wave == VZ_LFO_SAWUP) u = 32767 - u;          /* the volume rises: the dip falls */
            if (pt->trem_inv) u = 32767 - u;
            trem_u = u * tdep;                                         /* up to ~4.16M */
        }
        if (p->trem_multi) *ph += VZ_LFO_INC[tr];
    }

    for (m = 0; m < 8u; m++) {
        const vz_module_t *x = &p->m[m];
        int32_t att, lin;
        if (!x->on) { v->amp[m] = 0; v->damp[m] = 0; continue; }
        env_tick(v, &v->env[m], &x->env, 1);
        att = ((127 << 8) - (v->env[m].lvl >> 8)) + ((int32_t)x->depth_att << 8) + v->kf_att[m] + v->vel_att[m] +
              ((int32_t)p->total_att << 8);
        if (x->amp_sens) {
            att += (int32_t)((((uint32_t)trem_u >> 12) * x->amp_sens * 7u) >> 3);   /* Q8: sens 7, depth 127: ~ -18 dB  CAL */
            att -= pt->bias_q8 * x->amp_sens / 7;
        }
        lin = vz_att_lin(att);
        if (v->env[m].state != ENV_OFF && (v->env[m].state != ENV_HOLD || v->env[m].lvl > 0)) any = 1;
        v->damp[m] = (lin - v->amp[m]) / (int32_t)VZ_BLOCK;
        if (x->fix) v->inc[m] = vz_pitch_inc(x->pitch + p->octave * 49152 + vz_master_q12);
        else v->inc[m] = vz_pitch_inc(pitch + x->pitch);
    }
    return any || v->gate;
}

/* ---- the audio: n frames (a multiple of VZ_BLOCK) added to out (L R L R, Q15) */
static void vz_render(int32_t *out, uint32_t n)
{
    uint32_t b, vi, i, k;
    for (k = 0; k < VZ_NPART; k++) {            /* the parts' shared LFOs run for the whole buffer */
        const vz_patch_t *p = vz_part[k].patch;
        uint32_t nb = n / VZ_BLOCK;
        if (!p) continue;
        if (vz_part[k].vib_wait) vz_part[k].vib_wait = vz_part[k].vib_wait > nb ? vz_part[k].vib_wait - nb : 0;
        if (vz_part[k].trem_wait) vz_part[k].trem_wait = vz_part[k].trem_wait > nb ? vz_part[k].trem_wait - nb : 0;
        if (!p->vib_multi && !vz_part[k].vib_wait) {
            int32_t r = p->vib_rate + vz_part[k].vib_rate_add;
            vz_part[k].vib_ph += VZ_LFO_INC[r < 0 ? 0 : r > 127 ? 127 : r] * nb;
        }
        if (!p->trem_multi && !vz_part[k].trem_wait) {
            int32_t r = p->trem_rate + vz_part[k].trem_rate_add;
            vz_part[k].trem_ph += VZ_LFO_INC[r < 0 ? 0 : r > 127 ? 127 : r] * nb;
        }
    }
    for (vi = 0; vi < VZ_NVOICE; vi++) {
        vz_voice_t *v = &vz_voice[vi];
        const vz_patch_t *p;
        int32_t lvl;
        if (!v->active) continue;
        p = vz_part[v->part].patch;
        lvl = (vz_part[v->part].level_q15 * v->lvl_q15) >> 15;
        for (b = 0; b < n; b += VZ_BLOCK) {
            uint32_t mods = 0, l;
            if (!vz_voice_block(v)) { v->active = 0; break; }
            for (l = 0; l < 8u; l++)
                if (v->amp[l] || v->damp[l]) mods |= 1u << l;
                else v->ph[l] += v->inc[l] * VZ_BLOCK;     /* a silent module's phase runs on too, as the VZ's
                                                              counters do: else where a modulator and its carrier
                                                              stand would hang on when each became audible */
            if (!mods) continue;
            for (i = 0; i < VZ_BLOCK; i++) {
                int32_t x = 0, sum = 0;
                for (l = 0; l < 4u; l++) {
                    uint32_t a = 2u * l, c = a + 1u;
                    int32_t A = 0, B = 0, y;
                    uint32_t mode = p->line[l];
                    if (mods >> a & 1u) {
                        v->ph[a] += v->inc[a];
                        A = (vz_osc(v, a, p->m[a].wave, v->ph[a]) * v->amp[a]) >> 15;
                        v->amp[a] += v->damp[a];
                    }
                    if (mods >> c & 1u) {
                        uint32_t pm = (uint32_t)x << VZ_PM_SHIFT;          /* EXT PHASE from the line before */
                        if (mode == VZ_PHASE) pm += (uint32_t)A << VZ_PM_SHIFT;
                        v->ph[c] += v->inc[c];
                        B = (vz_osc(v, c, p->m[c].wave, v->ph[c] + pm) * v->amp[c]) >> 15;
                        v->amp[c] += v->damp[c];
                    }
                    y = mode == VZ_MIX ? A + B : mode == VZ_RING ? B + ((A * B) >> 15) : B;
                    if (l < 3u && p->ext[l]) x = y;                    /* the next line's phase: not heard */
                    else { x = 0; sum += y; }
                }
                sum = (sum >> 3) * lvl >> 15;                          /* CAL: 8 full lines = full scale (16 notes: the limiter) */
                out[2u * (b + i)] += sum;
                out[2u * (b + i) + 1u] += sum;
            }
        }
    }
}
#endif
