# ZX Spectrum 48K Emulator

A complete ZX Spectrum 48K emulator running in the browser, written in pure JavaScript.

## File Structure

```
MyZXSpectrum/
├── index.html          Main HTML page (complete UI)
├── css/
│   └── style.css       All styling
├── js/
│   ├── z80.js          Complete Z80 CPU emulator
│   ├── spectrum.js     ZX Spectrum machine (ULA, memory, keyboard)
│   ├── tape.js         TAP file loader and tape emulation
│   └── rom.js          ROM loader infrastructure
└── rom/
    └── (place spectrum48.rom here)
```

## ROM Requirements

The emulator requires the original ZX Spectrum 48K ROM file (`spectrum48.rom`, exactly 16384 bytes). Amstrad released the ZX Spectrum ROMs for free non-commercial use.

**To load the ROM:**

1. **Option 1 (recommended):** Place `spectrum48.rom` in the `rom/` directory, then serve the project via a web server (not file://):
   ```
   cd MyZXSpectrum
   python3 -m http.server 8080
   # then open http://localhost:8080
   ```

2. **Option 2:** Use the "CARICA ROM" button in the header, or drag the ROM file onto the drop zone in the overlay.

3. **Option 3:** Use the "Avvia senza ROM" button to run with a minimal stub ROM (basic CPU test only, no BASIC interpreter).

## How to Run

Serve the directory via HTTP (required for the fetch-based ROM loading):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in a modern browser.

## Features

- **Z80 CPU**: Complete Z80 emulator with all opcodes
  - Standard opcodes (all 256)
  - CB prefix: bit operations (RLC, RRC, RL, RR, SLA, SRA, SLL, SRL, BIT, RES, SET)
  - DD prefix: IX register operations
  - FD prefix: IY register operations
  - ED prefix: extended operations (block transfers, I/O, 16-bit arithmetic)
  - DDCB/FDCB: IX/IY bit operations
  - Interrupts: IM0, IM1, IM2
  - HALT instruction
  - Undocumented opcodes (SLL, IX/IY H/L registers)

- **ULA / Screen**: 256x192 pixel screen with color attributes
  - 8 colors in normal and bright variants
  - Flash attribute
  - Colored border

- **Keyboard**: Italian ZX Spectrum layout
  - Clickable on-screen keyboard
  - Physical keyboard support
  - Arrow keys mapped to CAPS SHIFT + 5/6/7/8
  - Backspace mapped to CAPS SHIFT + 0 (DELETE)

- **Tape Player**: .TAP file loading
  - Accurate pilot tone, sync pulses, data bits
  - Play/Stop/Rewind controls
  - Progress indicator
  - Block information display

- **Sound**: Web Audio API beeper

## Keyboard Shortcuts

| Browser Key | ZX Spectrum |
|-------------|-------------|
| Shift       | CAPS SHIFT  |
| Ctrl        | SYMBOL SHIFT|
| Backspace   | DELETE (CS+0)|
| Arrow Left  | CS + 5      |
| Arrow Right | CS + 8      |
| Arrow Up    | CS + 7      |
| Arrow Down  | CS + 6      |

## Loading a BASIC Program via TAP

1. Load a .TAP file using the "CARICA FILE .TAP" button
2. In the Spectrum BASIC prompt, type: `LOAD ""`
3. Press ENTER
4. Click the Play button on the cassette player
5. The program will load automatically

## Technical Notes

- CPU speed: 3.5 MHz (Z80)
- Frame rate: 50Hz (70000 T-states per frame, actually 69888)
- Screen: 256x192 pixels + border, scaled 2x in the browser
- Memory: 16K ROM + 48K RAM
- Screen memory: 0x4000-0x57FF (pixel data) + 0x5800-0x5AFF (attributes)
