# VZ Editor

A voice and operation editor for the **Casio VZ-1 / VZ-10M / VZ-8M** in a single web page. It edits every MENU 1 (voice) and
MENU 2 (operation) parameter, keeps a library of 64 voices and 64 operations, reads and writes `.syx` files, and
talks to the synth over MIDI System Exclusive. It also has a VZ sound engine built in, so you can hear the voice you
are editing with no synth connected.

It works with:

* the [VZ-riban firmware](https://github.com/riban-bw/VZ-riban), which turns an M-VAVE FM-1 into a VZ-1 compatible synth;
* that firmware as an FM1VST core in FM1Player on Zynthian;
* a Casio VZ-1, VZ-10M or VZ-8M, as far as Casio's SysEx format goes (see [Limits](#limits)).

## Use it

**[Open VZ Editor](https://riban-bw.github.io/vz-editor/)** in **Chrome, Edge, Opera or Firefox**. That is all: it
runs in the page, with nothing to install. Safari runs it too, but without MIDI (see below).

To use it offline, download **[`VZ-1-editor.html`](VZ-1-editor.html)** and open it: double-click it, or drag it onto
the browser. It is the same page in one self-contained file, so it needs no server and no internet. You can copy it
anywhere. The browser keeps the online page's library and settings apart from the downloaded file's.

When the browser asks to let the page "control and reprogram your MIDI devices", allow it. That is Web MIDI with
System Exclusive. Without it the editor still works with files.

Firefox (108 or newer) gives Web MIDI only through a site permission add-on: when the online page asks for MIDI,
Firefox offers to install one for it. A page opened from disk cannot have one, so in Firefox use the online page for
MIDI. Safari has no Web MIDI at all, and neither has any browser on an iPhone or iPad. There the editor, files,
library and built-in sound all work, but it cannot talk to a synth.

## Connect

* **OUT / IN:** the synth's MIDI ports. The editor picks an FM-1 by its USB name if it finds one.
* **CH:** the synth's **RECEIVE** channel (MENU 3-03). Casio's messages carry the channel, and the synth ignores dumps
  on any other. The synth's **EXCLUSIVE** setting (MENU 3-03) must be **ENA**.
* **TO:** where a voice goes. **NORMAL** is the voice being played and edited in NORMAL mode. **COMBI 1..4** is that
  patch of the combination being edited; the synth must be in COMBINATION mode for those.
* **LIVE:** sends the voice or operation as you change it, at most about eight times a second. With it off, use
  **SEND**.

The test keyboard at the bottom plays notes on the channel. Use the mouse, or the computer keys
A W S E D F T G Y H U J K.

## Built-in sound

With **SOUND** on (beside the test keyboard), the page plays the voice being edited through the computer's speakers.
It is the [VZ-riban firmware](https://github.com/riban-bw/VZ-riban)'s own sound engine, compiled to WebAssembly and
running inside the page, so it sounds as the FM-1 does: 16 notes at 44.1 kHz. Every edit is heard at once, including
on notes that are already sounding.

* The test keyboard plays it, and so does a MIDI keyboard on **IN**: notes, the sustain pedal and pitch bend (±2
  semitones).
* The envelope graphs show where each sounding note is: a magenta dot on the line that moves through the steps, waits in
  the sustain and follows the release.
* **VOL** sets its volume. The sound starts on your first click or key press, because browsers only start audio then.
* With a synth connected as well, the test keyboard plays both. Turn SOUND off to hear only the synth.
* It plays the voice as NORMAL mode does. An operation's patches, splits and layers are heard only on the synth.

## Pages

* **VOICE (MENU 1):**
  * the name, TOTAL LEVEL and OCTAVE
  * the four lines: their mode (MIX, RING, PHASE), EXT PHASE, and which modules are on (double-click a module)
  * each module's wave and detune (as a harmonic, or octave, note and fine; or a fixed pitch and range), shown in cents
    or Hz
  * each module's DCA envelope: drag the points on the graph, or use the table of RATE, LEVEL, SUSTAIN, END and
    VEL RATE for the 8 steps
  * envelope depth, AMP SENS, key follow (drag the 6 points) and velocity curve
  * the pitch (DCO) envelope, its depth and range, key follow and velocity
  * vibrato, tremolo, rate key follow and rate velocity
  * **COPY TO** copies a module to another (MENU 1 COPY)
* **OPERATION (MENU 2):**
  * the name, KEY ASSIGN, the split points and POS crossfade
  * for each of the 4 patches:
    * the voice (INTERNAL or CARD, A-1..H-8), level, note and fine
    * portamento and solo, pitch bend
    * the after touch, wheel 1, wheel 2 and foot controllers: sensitivity and what each moves
    * sustain pedal, velocity window and inversion, delay trigger, vibrato and tremolo inversion
  * **COPY TO** copies a patch's settings to another (MENU 2 COMBI COPY)
* **LIBRARY:** a memory of 64 voices and 64 operations. Double-click a slot to edit it. **STORE EDITOR HERE** puts the
  editor's voice or operation in the selected slot.

UNDO and REDO are Ctrl+Z and Ctrl+Shift+Z. The browser keeps the editor's voice, operation, library and MIDI
settings between visits.

## Files and dumps

* **OPEN** (or drop a file on the page) takes any of:
  * a voice dump
  * an operation dump
  * a memory, as MENU 3-02 SAVE sends it, or a Casio ROM card dump
  * a file of many single dumps, which go into the library in order
* **SAVE .SYX** saves the voice or the operation as one dump. **SAVE MEMORY .SYX** saves the library as a memory.
* **SEND VOICE / OPERATION** and **GET VOICE / OPERATION** go to and from the synth's edit buffer.
* **SEND MEMORY / VOICES / OPERATIONS** write the library into the synth's **INTERNAL** memory. MENU 3-01's INTERNAL
  protect must be OFF.
* To get the synth's memory, on the synth choose MENU 3-02 SAVE / MIDI / VC+OP, then EXECUTE. It lands in the library.

## Limits

* The system settings (MENU 3) and the MULTI CHANNEL areas have no SysEx message, so they stay on the synth.
* **GET** uses request codes that the VZ-riban firmware answers. Casio's own request codes are not known here, so on
  a real VZ-1 send the voice or operation from its panel instead.
* A Casio VZ-1 must be waiting in MENU 3-02 LOAD / MIDI before you send it a memory.
* The order of the nine KEY ASSIGN options and the shapes of the velocity curves are estimates, the same ones the
  FM-1 firmware uses.
* The built-in sound is the FM-1 firmware's emulation of the VZ-1, not a recording of one. Where Casio's design is not
  documented, it uses the firmware's estimates.

## Develop

```
src/index.html, style.css   the page
src/app.js                  the editor: pages, graphs, files, MIDI, the test keyboard, the built-in sound
src/vz.js                   the data model and SysEx codec (no DOM)
src/init.js                 the INIT voice and operation
src/worklet.js              the AudioWorklet that runs the sound engine
engine/vz_engine.h, vz_tables.h   the VZ-riban firmware's sound engine (copied by update.sh; SOURCE says from where)
engine/vz_wasm.c            the engine's WebAssembly interface: load a voice, notes, sustain, bend, render
engine/vz_engine.wasm       the built engine (committed, so the page builds without a C compiler)
engine/build.sh             vz_wasm.c -> vz_engine.wasm
engine/update.sh            takes a newer engine from a VZ-riban checkout and rebuilds vz_engine.wasm
engine/native.c             the same engine built natively, for the tests to compare against
build.py                    src/ + engine/vz_engine.wasm -> VZ-1-editor.html (everything inline)
test/editor_test.mjs        tests for vz.js
test/engine_test.mjs        tests for vz_engine.wasm
```

`vz.js` describes every parameter as `{label, min, max, get(bytes), set(bytes, x)}` on the VZ-1's 336-byte voice and
100-byte operation, with the same encodings as the FM-1 firmware (its `docs/VZ1-DATA.md`).

You need Python 3 and Node 18 or newer. Rebuilding the engine also needs clang with the wasm32 target and wasm-ld
(on Debian or Ubuntu: `sudo apt install clang lld`); no Emscripten.

The editor's version is `version` in `package.json` (MAJOR.MINOR.PATCH); the page shows it beside its title, and its
tooltip names the VZ-riban commit the sound engine came from. Change it there, then `python3 build.py`.

```sh
python3 build.py                       # src/ + engine -> VZ-1-editor.html: commit it with the sources
npm test                               # the tests, and a check that VZ-1-editor.html is up to date
sh engine/build.sh                     # engine/vz_wasm.c -> engine/vz_engine.wasm
sh engine/update.sh ~/fm-1/vz-1        # a newer engine from the firmware, then python3 build.py && npm test
```

The tests check that:

* memories encode and decode byte for byte;
* every value of every parameter reads back as set and moves nothing else;
* single dumps have the VZ-1's framing and checksums;
* the engine needs nothing from outside the page, plays, stays within full scale, and ends its notes after the release;
  sustain, retriggering and the 16-note limit work;
* with a C compiler present, the WebAssembly engine's output is bit for bit the same as the same C built natively.

To also check real dumps: `node test/editor_test.mjs <folder of .syx memories>` and
`node test/engine_test.mjs - <folder>`, for example with the FM-1 firmware's `assets/banks`.

GitHub Actions (`.github/workflows/test.yml`) runs `npm test` on every push and pull request. It also rebuilds the
engine with the runner's clang and tests that build, and keeps the page as an artifact of the run.
`.github/workflows/pages.yml` tests each push to `main` and publishes `VZ-1-editor.html` as the online page (GitHub
Pages, with Settings -> Pages -> Source set to GitHub Actions).

While working on `src/`, serve the repository and open the sources directly. Browsers only load separate module files
from a server; the built page has everything inline, so it doesn't need one.

```sh
python3 -m http.server 8000            # then http://localhost:8000/src/
```

## License

GPL-3.0-only: see [LICENSE](LICENSE). The sound engine in `engine/` is from the VZ-riban firmware, under the same
license.

Casio, VZ-1, VZ-8 and VZ-10 are registered trademarks of Casio Electronics Co Ltd.

## Gratitude

If you find this app useful, feel free to make a gesture of your appreciation by [buying me a coffee](https://buymeacoffee.com/riban).
