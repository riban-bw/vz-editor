/* SPDX-License-Identifier: GPL-3.0-only */
/* The same wrapper built natively, for test/engine_test.mjs: plays what the test plays and writes the floats.
 *   native VOICE.bin < (nothing)  -> stdout: the frames of a fixed phrase, as 32-bit floats */
#include <stdio.h>
#include "vz_wasm.c"

int main(int argc, char **argv)
{
    FILE *f = argc > 1 ? fopen(argv[1], "rb") : 0;
    uint32_t b;
    if (!f || fread(voice, 1, 336, f) != 336) { fprintf(stderr, "usage: native VOICE.bin (336 bytes)\n"); return 1; }
    vzw_load();
    for (b = 0; b < 400u; b++) {                /* the phrase engine_test.mjs plays: 400 blocks of 128 frames */
        if (b == 0) { vzw_note_on(60, 100); vzw_note_on(64, 80); vzw_note_on(67, 127); }
        if (b == 120) vzw_note_off(64);
        if (b == 150) vzw_bend(12288);    /* +1 semitone at MENU 2's range 2 */
        if (b == 200) { vzw_note_off(60); vzw_note_off(67); }
        vzw_render(128);
        fwrite(out, sizeof(float), 256, stdout);
    }
    return 0;
}
