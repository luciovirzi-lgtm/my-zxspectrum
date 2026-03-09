'use strict';

// ZX Spectrum 48K ROM loader
// The ROM is 16384 bytes. Amstrad released the ZX Spectrum ROMs for free non-commercial use.
// Load order:
//   1. Try to fetch rom/spectrum48.rom
//   2. If that fails, show UI to let user provide ROM
// This file exports the getROM() async function.

window.ROMLoader = {
    romData: null,

    async load() {
        // Try fetching from local path (various common filenames)
        for (const name of ['rom/48.rom', 'rom/spectrum48.rom', 'rom/spectrum.rom']) {
            try {
                const response = await fetch(name);
                if (response.ok) {
                    const buffer = await response.arrayBuffer();
                    if (buffer.byteLength === 16384) {
                        this.romData = new Uint8Array(buffer);
                        console.log('ROM loaded from ' + name);
                        return this.romData;
                    }
                }
            } catch (e) {
                // try next
            }
        }

        // Return null - caller must handle the ROM loading UI
        return null;
    },

    fromBuffer(buffer) {
        if (buffer.byteLength !== 16384) {
            throw new Error('ROM must be exactly 16384 bytes');
        }
        this.romData = new Uint8Array(buffer);
        return this.romData;
    },

    // Create a minimal stub ROM that just halts - used when real ROM is not available
    // This allows the emulator to start without the real ROM
    createStubROM() {
        const rom = new Uint8Array(16384);
        // Minimal bootstrap: set up basic memory and halt
        // Jump to a simple loop
        let i = 0;
        rom[i++] = 0xF3; // DI
        rom[i++] = 0xAF; // XOR A
        rom[i++] = 0xD3; // OUT (0xFE), A  - set border to black
        rom[i++] = 0xFE;
        // HALT
        rom[i++] = 0x76; // HALT
        // JR back
        rom[i++] = 0x18; // JR -3
        rom[i++] = 0xFD;

        // Fill interrupt vector table for IM 1
        // RST 38H handler: RETI
        rom[0x38] = 0xFB; // EI
        rom[0x39] = 0xED; // RETI
        rom[0x3A] = 0x4D;

        return rom;
    }
};
