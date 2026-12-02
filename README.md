# VZ Editor

A voice and operation editor for the **Casio VZ-1 / VZ-10M** in a single web page. It edits every MENU 1 (voice) and
MENU 2 (operation) parameter, keeps a library of 64 voices and 64 operations, reads and writes `.syx` files, and
talks to the synth over MIDI System Exclusive.

It works with:

* the [FM-1 VZ-1 firmware](https://github.com/riban-bw/fm-1_vz-1), which turns an M-VAVE FM-1 into a VZ-1;
* that firmware as an FM1VST core in FM1Player on Zynthian;
* a Casio VZ-1 or VZ-10M, as far as Casio's SysEx format goes (see [Limits](#limits)).

## Use it

Download **[`VZ-1-editor.html`](VZ-1-editor.html)** and open it in **Chrome, Edge or Opera**: double-click it, or
drag it onto the browser. It is one self-contained file, so there is no server, nothing to install and no internet
needed. You can copy it anywhere.

When the browser asks to let the page "control and reprogram your MIDI devices", allow it. That is Web MIDI with
System Exclusive. Without it the editor still works with files.

Firefox gives Web MIDI only to websites that install a permission add-on, which a page opened from disk cannot do.
Safari has no Web MIDI.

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
* **GET** uses request codes that the FM-1 VZ-1 firmware answers. Casio's own request codes are not known here, so on
  a real VZ-1 send the voice or operation from its panel instead.
* A Casio VZ-1 must be waiting in MENU 3-02 LOAD / MIDI before you send it a memory.
* The order of the nine KEY ASSIGN options and the shapes of the velocity curves are estimates, the same ones the
  FM-1 firmware uses.

## Develop

```
src/index.html, style.css   the page
src/app.js                  the editor: pages, graphs, files, MIDI, the test keyboard
src/vz.js                   the data model and SysEx codec (no DOM)
src/init.js                 the INIT voice and operation
build.py                    src/ -> VZ-1-editor.html (inlines the style and scripts)
test/editor_test.mjs        tests for vz.js under Node
```

`vz.js` describes every parameter as `{label, min, max, get(bytes), set(bytes, x)}` on the VZ-1's 336-byte voice and
100-byte operation, with the same encodings as the FM-1 firmware (its `docs/VZ1-DATA.md`).

After changing anything in `src/`, rebuild the page and run the tests (Python 3 and Node 18 or newer):

```sh
python3 build.py      # -> VZ-1-editor.html: commit it with the sources
npm test              # the tests, and a check that VZ-1-editor.html matches src/
```

The tests check that:

* memories encode and decode byte for byte;
* every value of every parameter reads back as set and moves nothing else;
* single dumps have the VZ-1's framing and checksums.

To also check real dumps, run `node test/editor_test.mjs <folder of .syx memories>`, for example the FM-1 firmware's
`assets/banks`.

While working on `src/`, `cd src && python3 -m http.server` serves the separate files. Browsers do not load separate
module files from a page opened from disk, which is why the built page has everything inline.

## License

GPL-3.0-only: see [LICENSE](LICENSE).
