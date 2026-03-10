'use strict';

// ZX Spectrum 48K Machine emulator
// Handles: memory, ULA, keyboard, tape interface, screen rendering

const TSTATES_PER_FRAME = 69888; // 3.5MHz / 50Hz

// ZX Spectrum color palette (RGBA packed Uint32)
// Order: R, G, B  (normal then bright)
const COLORS_RGB = [
    [0, 0, 0],       // 0: Black
    [0, 0, 205],     // 1: Blue
    [205, 0, 0],     // 2: Red
    [205, 0, 205],   // 3: Magenta
    [0, 205, 0],     // 4: Green
    [0, 205, 205],   // 5: Cyan
    [205, 205, 0],   // 6: Yellow
    [205, 205, 205], // 7: White
    [0, 0, 0],       // 8: Bright Black
    [0, 0, 255],     // 9: Bright Blue
    [255, 0, 0],     // 10: Bright Red
    [255, 0, 255],   // 11: Bright Magenta
    [0, 255, 0],     // 12: Bright Green
    [0, 255, 255],   // 13: Bright Cyan
    [255, 255, 0],   // 14: Bright Yellow
    [255, 255, 255], // 15: Bright White
];

// Pre-pack colors as Uint32 for fast pixel writes (ABGR in little-endian)
const COLORS32 = new Uint32Array(16);
for (let i = 0; i < 16; i++) {
    const [r, g, b] = COLORS_RGB[i];
    COLORS32[i] = 0xFF000000 | (b << 16) | (g << 8) | r;
}

class Spectrum48K {
    constructor(canvas, tapePlayer) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.tape = tapePlayer;

        // Memory: 64K total
        // 0x0000-0x3FFF: ROM (16K)
        // 0x4000-0xFFFF: RAM (48K)
        this.rom = new Uint8Array(16384);
        this.ram = new Uint8Array(49152);

        // ULA state
        this.borderColor = 7;  // White border at startup
        this.flashState = false;
        this.flashCounter = 0;

        // Keyboard matrix: 8 rows x 5 columns
        // Row addressed by A8-A15 of port 0xFE
        // keyMatrix[row] = bitmask of pressed keys (bit=0 means pressed)
        this.keyMatrix = new Uint8Array(8);
        this.keyMatrix.fill(0xFF); // All keys released

        // Beeper - high-resolution audio via T-state transitions
        this.beeperLevel = 0;          // current speaker level (0 or 1)
        this.beeperTransitions = [];   // [{tstate, level}] within current frame
        this.frameStartLevel = 0;      // beeper level at start of frame
        this.currentFrameTState = 0;   // T-state counter within running frame
        // Tape EAR audio: EAR input is coupled directly to speaker in real HW
        this.earLevel = 0;
        this.earTransitions = [];
        this.frameStartEar = 0;
        this.audioCtx = null;
        this.gainNode = null;
        this.filterNode = null;
        this.audioScheduledUntil = 0;
        this.initAudio();

        // CPU
        this.cpu = new Z80(this);
        this.running = false;
        this.animFrameId = null;

        // Canvas setup: 320x240 logical canvas
        // 256x192 screen + 32 border sides + 24 border top/bottom
        canvas.width = 320;
        canvas.height = 240;

        // Offscreen canvas for screen pixels
        this.offscreenCanvas = document.createElement('canvas');
        this.offscreenCanvas.width = 256;
        this.offscreenCanvas.height = 192;
        this.offscreenCtx = this.offscreenCanvas.getContext('2d');
        this.imageData = this.offscreenCtx.createImageData(256, 192);
        this.pixels32 = new Uint32Array(this.imageData.data.buffer);

        // Performance
        this.lastFrameTime = 0;
        this.frameCount = 0;
        this.fps = 0;
        this.onFPSUpdate = null;

        // Tape EAR bit
        this.earBit = 0;

        // Save trap: intercept ROM SA-BYTES at 0x04C2 (CF=1 → SAVE)
        this.saveTrapEnabled = true;
        this._tapBuffer    = [];   // accumulated TAP blocks for current save
        this._saveTapTimer = null;
        this.onSaveBlock   = null; // callback(flagByte, byteCount, blocksSoFar)
        this.onSaveDone    = null; // callback(Uint8Array tapData, zxFilename)

        // Load trap: intercept ROM LD-BYTES at 0x0556 (fast tape loading)
        this.loadTrapEnabled = true;
    }

    loadROM(romData) {
        if (romData.length !== 16384) {
            console.error('ROM must be 16384 bytes, got', romData.length);
            return false;
        }
        for (let i = 0; i < 16384; i++) {
            this.rom[i] = romData[i];
        }
        return true;
    }

    // Memory interface for Z80
    read(addr) {
        addr &= 0xFFFF;
        if (addr < 0x4000) {
            return this.rom[addr];
        }
        return this.ram[addr - 0x4000];
    }

    write(addr, val) {
        addr &= 0xFFFF;
        if (addr < 0x4000) return; // ROM is read-only
        this.ram[addr - 0x4000] = val & 0xFF;
    }

    // I/O interface for Z80
    ioRead(port) {
        port &= 0xFFFF;
        // ULA port: any even port address
        if ((port & 0x01) === 0) {
            return this.readULA(port);
        }
        // Kempston joystick on port 0x1F
        if ((port & 0x00FF) === 0x1F) {
            return 0; // No joystick connected
        }
        return 0xFF;
    }

    ioWrite(port, val) {
        port &= 0xFFFF;
        // ULA port: any even port address
        if ((port & 0x01) === 0) {
            this.writeULA(val);
        }
    }

    readULA(port) {
        // High byte selects keyboard half-rows
        const highByte = (port >> 8) & 0xFF;
        let result = 0xFF;

        // AND together all selected rows
        for (let row = 0; row < 8; row++) {
            if ((highByte & (1 << row)) === 0) {
                result &= this.keyMatrix[row];
            }
        }

        // Only bits 0-4 are keyboard, force bits 5,7 high, bit 6 is EAR input
        result = (result & 0x1F) | 0xA0;

        // Bit 6: EAR input from tape
        if (this.earBit) {
            result |= 0x40;
        }

        return result;
    }

    writeULA(val) {
        // Bits 0-2: border color
        this.borderColor = val & 0x07;
        // Bit 3: MIC out, Bit 4: EAR/beeper out
        // Speaker is driven by EAR | MIC (both contribute to audible output)
        const newLevel = ((val >> 4) & 1) | ((val >> 3) & 1);
        if (newLevel !== this.beeperLevel) {
            this.beeperTransitions.push({ tstate: this.currentFrameTState, level: newLevel });
            this.beeperLevel = newLevel;
        }
    }

    initAudio() {
        // AudioContext is created lazily on the first user gesture to comply
        // with browser autoplay policy and avoid console warnings.
        this.audioCtx = null;
        this.gainNode = null;
        this.filterNode = null;
        this.audioSampleRate = 44100;
        this.samplesPerFrame = Math.round(44100 / 50);

        const unlock = () => {
            if (this.audioCtx) return; // already created
            try {
                this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();

                this.filterNode = this.audioCtx.createBiquadFilter();
                this.filterNode.type = 'lowpass';
                this.filterNode.frequency.value = 8000;
                this.filterNode.Q.value = 0.5;

                this.gainNode = this.audioCtx.createGain();
                this.gainNode.gain.value = 0.4;

                this.filterNode.connect(this.gainNode);
                this.gainNode.connect(this.audioCtx.destination);

                this.audioSampleRate = this.audioCtx.sampleRate;
                this.samplesPerFrame = Math.round(this.audioSampleRate / 50);
                this.audioScheduledUntil = 0;
            } catch (e) {
                console.log('Web Audio API not available:', e.message);
            }
        };

        document.addEventListener('keydown', unlock);
        document.addEventListener('click',   unlock);
        document.addEventListener('touchstart', unlock);
    }

    renderAudio() {
        if (!this.audioCtx || !this.filterNode) return;

        const now = this.audioCtx.currentTime;
        if (this.audioScheduledUntil < now) {
            this.audioScheduledUntil = now + 0.05;
        }
        if (this.audioScheduledUntil - now > 0.15) return;

        const sampleRate = this.audioSampleRate;
        const numSamples = this.samplesPerFrame;
        const frameBuffer = this.audioCtx.createBuffer(1, numSamples, sampleRate);
        const data = frameBuffer.getChannelData(0);

        // Convert T-state transitions to audio samples.
        // Both the software beeper (port 0xFE writes) and the tape EAR signal
        // (hardware-coupled to speaker in real ZX Spectrum) contribute.
        const tstatesPerSample = TSTATES_PER_FRAME / numSamples;
        const bTrans = this.beeperTransitions;
        const eTrans = this.earTransitions;
        let bLevel = this.frameStartLevel;
        let eLevel = this.frameStartEar;
        let bi = 0, ei = 0;

        for (let i = 0; i < numSamples; i++) {
            const tstate = i * tstatesPerSample;

            while (bi < bTrans.length && bTrans[bi].tstate <= tstate) {
                bLevel = bTrans[bi].level; bi++;
            }
            while (ei < eTrans.length && eTrans[ei].tstate <= tstate) {
                eLevel = eTrans[ei].level; ei++;
            }

            // Beeper at full amplitude; tape EAR mixed at slightly lower level
            const sample = (bLevel ? 0.5 : -0.5) + (eLevel ? 0.4 : -0.4);
            data[i] = sample;
        }

        const source = this.audioCtx.createBufferSource();
        source.buffer = frameBuffer;
        source.connect(this.filterNode);
        source.start(this.audioScheduledUntil);
        this.audioScheduledUntil += frameBuffer.duration;
    }

    reset() {
        this.cpu.reset();
        this.ram.fill(0);
        this.borderColor = 7;
        this.flashState = false;
        this.flashCounter = 0;
        this.keyMatrix.fill(0xFF);
        this.beeperLevel = 0;
        this.frameStartLevel = 0;
        this.beeperTransitions = [];
        this.currentFrameTState = 0;
        this.earBit = 0;
        this.earLevel = 0;
        this.earTransitions = [];
        this.frameStartEar = 0;
        this.audioScheduledUntil = 0;
    }

    // Run one frame (50Hz)
    runFrame() {
        // Prepare audio transition buffers for this frame
        this.frameStartLevel = this.beeperLevel;
        this.beeperTransitions = [];
        this.frameStartEar = this.earLevel;
        this.earTransitions = [];
        this.currentFrameTState = 0;

        let tStates = 0;
        const targetStates = TSTATES_PER_FRAME;
        let interruptFired = false;

        while (tStates < targetStates) {
            // Save trap: intercept SA-BYTES (0x04C2) → SAVE operation.
            // ROM calls 0x04C2 with CF=0 for header (XOR A before CALL) and
            // with CF=1 for data (via JP after previous SA-BYTES success).
            // We intercept regardless of CF to capture both blocks.
            if (this.saveTrapEnabled && this.cpu.PC === 0x04C2) {
                this._handleSaveTrap();
            }

            // Load trap: intercept LD-BYTES (0x0556) → fast load from TAP block.
            // ROM calls 0x0556 with CF=1 (SCF before CALL) for both header and data.
            // ROM convention: CF=1 = success, CF=0 = error/timeout.
            if (this.loadTrapEnabled && this.cpu.PC === 0x0556) {
                this._handleLoadTrap();
            }

            if (!interruptFired && tStates === 0) {
                this.cpu.interrupt();
                interruptFired = true;
            }

            const t = this.cpu.step();
            tStates += t;
            this.currentFrameTState = tStates;

            // Advance tape and update EAR bit; track transitions for audio
            if (this.tape && this.tape.playing) {
                const newEar = this.tape.advance(t);
                if (newEar !== this.earLevel) {
                    this.earTransitions.push({ tstate: this.currentFrameTState, level: newEar });
                    this.earLevel = newEar;
                }
                this.earBit = newEar;
            }
        }

        // Flash: toggle every 16 frames (gives ~3Hz flash rate)
        this.flashCounter++;
        if (this.flashCounter >= 16) {
            this.flashCounter = 0;
            this.flashState = !this.flashState;
        }

        this.renderAudio();
        this.renderScreen();
    }

    // Render the ZX Spectrum screen to canvas
    renderScreen() {
        const ctx = this.ctx;
        const canvasWidth = 320;
        const canvasHeight = 240;
        const borderX = 32;
        const borderY = 24;

        // Fill border
        const bc = COLORS_RGB[this.borderColor];
        ctx.fillStyle = `rgb(${bc[0]},${bc[1]},${bc[2]})`;
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);

        // Render 256x192 screen to pixel buffer
        const pixels = this.pixels32;
        const flash = this.flashState;
        const ram = this.ram;

        for (let y = 0; y < 192; y++) {
            // ZX Spectrum screen address layout:
            // bits: 15 14 | 13 12 | y7 y6 | y2 y1 y0 | y5 y4 y3 | x4 x3 x2 x1 x0
            // Address = 0x4000 + line offset
            const lineAddr = ((y & 0xC0) << 5) | ((y & 0x07) << 8) | ((y & 0x38) << 2);
            // Attribute row base
            const attrBase = 0x5800 - 0x4000 + (Math.floor(y / 8) * 32);
            const pixBase = y * 256;

            for (let xb = 0; xb < 32; xb++) {
                // Read pixel byte
                const pixelByte = ram[lineAddr + xb];
                // Read attribute byte
                const attr = ram[attrBase + xb];

                const ink = attr & 0x07;
                const paper = (attr >> 3) & 0x07;
                const bright = (attr >> 6) & 1;
                const doFlash = (attr >> 7) & 1;
                const brightOff = bright ? 8 : 0;

                let inkColor = COLORS32[ink + brightOff];
                let paperColor = COLORS32[paper + brightOff];

                // Swap ink/paper if flash is active
                if (doFlash && flash) {
                    const tmp = inkColor;
                    inkColor = paperColor;
                    paperColor = tmp;
                }

                // Unroll 8 pixels per byte
                const base = pixBase + xb * 8;
                pixels[base + 0] = (pixelByte & 0x80) ? inkColor : paperColor;
                pixels[base + 1] = (pixelByte & 0x40) ? inkColor : paperColor;
                pixels[base + 2] = (pixelByte & 0x20) ? inkColor : paperColor;
                pixels[base + 3] = (pixelByte & 0x10) ? inkColor : paperColor;
                pixels[base + 4] = (pixelByte & 0x08) ? inkColor : paperColor;
                pixels[base + 5] = (pixelByte & 0x04) ? inkColor : paperColor;
                pixels[base + 6] = (pixelByte & 0x02) ? inkColor : paperColor;
                pixels[base + 7] = (pixelByte & 0x01) ? inkColor : paperColor;
            }
        }

        // Put pixels on offscreen canvas, then draw to main canvas
        this.offscreenCtx.putImageData(this.imageData, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.offscreenCanvas, borderX, borderY);
    }

    // -------------------------------------------------------------------------
    // Save trap: called when PC==0x04C2 (SA-BYTES).
    // ROM calls with CF=0 for header block, CF=1 for data block (via JP).
    // Captures both blocks, builds TAP, fast-returns without running SA-BYTES.
    // -------------------------------------------------------------------------
    _handleSaveTrap() {
        const flag      = this.cpu.A & 0xFF;
        const startAddr = this.cpu.IX & 0xFFFF;
        const length    = ((this.cpu.D << 8) | this.cpu.E) & 0xFFFF;

        // Read <length> bytes from memory starting at IX
        const payload = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            payload[i] = this.read((startAddr + i) & 0xFFFF);
        }

        // Auto-patch: BASIC header saved without LINE x → set autostart to first program line.
        // Without this, LOAD "" loads the program into memory but doesn't execute it.
        if (flag === 0x00 && length === 17 && payload[0] === 0x00) {
            const param1 = payload[13] | (payload[14] << 8);
            if (param1 >= 0x8000) {
                // PROG system variable (0x5C53-0x5C54) points to start of BASIC program
                const progAddr = this.read(0x5C53) | (this.read(0x5C54) << 8);
                if (progAddr >= 0x4000) {
                    // First two bytes of BASIC program = first line number (big-endian)
                    const firstLine = (this.read(progAddr) << 8) | this.read(progAddr + 1);
                    if (firstLine > 0 && firstLine < 0x8000) {
                        payload[13] = firstLine & 0xFF;
                        payload[14] = (firstLine >> 8) & 0xFF;
                    }
                }
            }
        }

        // Compute checksum over (potentially patched) payload
        let checksum = flag;
        for (let i = 0; i < length; i++) checksum ^= payload[i];

        // Build TAP block: [blockLen_lo, blockLen_hi, flag, ...payload, checksum]
        const blockLen = 1 + length + 1;   // flag + data + checksum
        const tapBlock = new Uint8Array(2 + blockLen);
        tapBlock[0] = blockLen & 0xFF;
        tapBlock[1] = (blockLen >> 8) & 0xFF;
        tapBlock[2] = flag;
        tapBlock.set(payload, 3);
        tapBlock[tapBlock.length - 1] = checksum & 0xFF;
        this._tapBuffer.push(tapBlock);


        // Simulate RET: pop return address from stack and jump to it.
        // Reset border to paper color (mirroring what 0x053F cleanup does).
        const retLo = this.read(this.cpu.SP & 0xFFFF);
        const retHi = this.read((this.cpu.SP + 1) & 0xFFFF);
        this.cpu.SP  = (this.cpu.SP + 2) & 0xFFFF;
        this.cpu.PC  = retLo | (retHi << 8);
        this.cpu.F  |= 0x01;    // CF=1 = success (SA-BYTES convention)
        this.borderColor = (this.read(0x5C48) >> 3) & 0x07;  // reset border

        // Notify UI
        if (this.onSaveBlock) this.onSaveBlock(flag, length, this._tapBuffer.length);

        // Extract ZX filename from header block (bytes 2..11 of payload, type offset 1)
        let zxName = '';
        if (flag === 0x00 && payload.length >= 12) {
            for (let i = 1; i <= 10; i++) {
                zxName += String.fromCharCode(payload[i] >= 32 && payload[i] < 128 ? payload[i] : 32);
            }
            zxName = zxName.trim();
        }

        // After a DATA block (flag=0xFF) the save sequence is complete → notify UI
        clearTimeout(this._saveTapTimer);
        if (flag === 0xFF) {
            this._finalizeSave(zxName || this._pendingSaveName || '');
        } else {
            // Store the name from the header in case the next call is the data
            if (flag === 0x00) this._pendingSaveName = zxName;
            // Safety timeout: if no data block follows within 3 s, finalize anyway
            this._saveTapTimer = setTimeout(() => {
                if (this._tapBuffer.length > 0) this._finalizeSave(this._pendingSaveName || '');
            }, 3000);
        }
    }

    // Load trap: called when PC==0x0556 (LD-BYTES entry point).
    // ROM calls 0x0556 with CF=1 (SCF before CALL) for both header and data.
    // Entry registers:
    //   A  = expected flag byte (0x00=header, 0xFF=data)
    //   IX = destination address
    //   DE = byte count
    //   CF = 1 → load into memory; CF = 0 → verify only (don't write)
    // ROM exit convention: CF=1 = success (block found & loaded), CF=0 = error/timeout
    // -------------------------------------------------------------------------
    _handleLoadTrap() {
        // If no tape or exhausted: don't intercept, let real LD-BYTES timing handle it
        if (!this.tape || !this.tape.loaded || this.tape.currentBlock >= this.tape.blocks.length) {
            return;
        }

        const expectedFlag = this.cpu.A & 0xFF;
        const destAddr     = this.cpu.IX & 0xFFFF;
        const length       = ((this.cpu.D << 8) | this.cpu.E) & 0xFFFF;
        const doLoad       = (this.cpu.F & 0x01) !== 0;  // CF=1 = load mode, CF=0 = verify only

        // ROM convention: CF=1 = success (block loaded ok), CF=0 = error
        const simRet = (success) => {
            this.cpu.F = success ? (this.cpu.F | 0x01) : (this.cpu.F & ~0x01);
            // Reset border to paper color (mirrors 0x053F cleanup in ROM)
            this.borderColor = (this.read(0x5C48) >> 3) & 0x07;
            const lo = this.read(this.cpu.SP & 0xFFFF);
            const hi = this.read((this.cpu.SP + 1) & 0xFFFF);
            this.cpu.SP = (this.cpu.SP + 2) & 0xFFFF;
            this.cpu.PC = lo | (hi << 8);
        };

        // The state machine's currentBlock may lag behind (e.g. if the real LD-BYTES
        // loaded the header via tape timing while currentBlock was still 0, and the
        // 1-second inter-block pause hasn't elapsed yet).  Scan forward to find the
        // first tape block whose flag matches what the ROM expects.
        let blockIdx = this.tape.currentBlock;
        while (blockIdx < this.tape.blocks.length &&
               this.tape.blocks[blockIdx][0] !== expectedFlag) {
            blockIdx++;
        }
        if (blockIdx >= this.tape.blocks.length) {
            simRet(false);
            return;
        }
        this.tape.currentBlock = blockIdx;

        const block   = this.tape.blocks[this.tape.currentBlock];

        // block layout: [flag, data..., checksum]
        const dataLen = block.length - 2;   // bytes between flag and checksum

        // Verify checksum: XOR of flag + all data bytes must equal last byte
        let chk = block[0];
        for (let i = 1; i < block.length - 1; i++) chk ^= block[i];
        const checksumOk = (chk === block[block.length - 1]);

        // Copy data into destination memory (load mode only)
        if (doLoad) {
            const toCopy = Math.min(length, dataLen);
            for (let i = 0; i < toCopy; i++) {
                this.write((destAddr + i) & 0xFFFF, block[1 + i]);
            }
        }

        // Advance tape to next block
        this.tape.currentBlock++;
        if (this.tape.currentBlock < this.tape.blocks.length) {
            this.tape._initBlock();
        } else {
            this.tape._state = 6;  // ST_END
        }
        // Stop the state machine so it cannot advance currentBlock independently
        // (prevents double-advance if the real LD-BYTES was also running in parallel)
        this.tape.playing = false;

        simRet(checksumOk);
    }

    _finalizeSave(zxName) {
        if (this._tapBuffer.length === 0) return;
        // Concatenate all TAP blocks into one Uint8Array
        const totalLen = this._tapBuffer.reduce((s, b) => s + b.length, 0);
        const tap = new Uint8Array(totalLen);
        let off = 0;
        for (const block of this._tapBuffer) { tap.set(block, off); off += block.length; }
        this._tapBuffer = [];
        this._pendingSaveName = '';
        if (this.onSaveDone) this.onSaveDone(tap, zxName);
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.lastFrameTime = performance.now();
        this.frameCount = 0;
        this.scheduleFrame();
    }

    stop() {
        this.running = false;
        if (this.animFrameId) {
            cancelAnimationFrame(this.animFrameId);
            this.animFrameId = null;
        }
    }

    scheduleFrame() {
        if (!this.running) return;
        this.animFrameId = requestAnimationFrame((timestamp) => {
            if (!this.running) return;

            this.runFrame();
            this.frameCount++;

            if (timestamp - this.lastFrameTime >= 1000) {
                this.fps = this.frameCount;
                this.frameCount = 0;
                this.lastFrameTime = timestamp;
                if (this.onFPSUpdate) this.onFPSUpdate(this.fps);
            }

            this.scheduleFrame();
        });
    }

    // Keyboard mapping: browser key code -> ZX Spectrum key matrix position
    // ZX Spectrum key matrix:
    // Row 0 (A8=0): CAPS SHIFT, Z, X, C, V
    // Row 1 (A9=0): A, S, D, F, G
    // Row 2 (A10=0): Q, W, E, R, T
    // Row 3 (A11=0): 1, 2, 3, 4, 5
    // Row 4 (A12=0): 0, 9, 8, 7, 6
    // Row 5 (A13=0): P, O, I, U, Y
    // Row 6 (A14=0): ENTER, L, K, J, H
    // Row 7 (A15=0): SPACE, SYM SHIFT, M, N, B
    getKeyPosition(code) {
        const map = {
            'ShiftLeft':    {row: 0, col: 0},
            'ShiftRight':   {row: 0, col: 0},
            'KeyZ':         {row: 0, col: 1},
            'KeyX':         {row: 0, col: 2},
            'KeyC':         {row: 0, col: 3},
            'KeyV':         {row: 0, col: 4},
            'KeyA':         {row: 1, col: 0},
            'KeyS':         {row: 1, col: 1},
            'KeyD':         {row: 1, col: 2},
            'KeyF':         {row: 1, col: 3},
            'KeyG':         {row: 1, col: 4},
            'KeyQ':         {row: 2, col: 0},
            'KeyW':         {row: 2, col: 1},
            'KeyE':         {row: 2, col: 2},
            'KeyR':         {row: 2, col: 3},
            'KeyT':         {row: 2, col: 4},
            'Digit1':       {row: 3, col: 0},
            'Digit2':       {row: 3, col: 1},
            'Digit3':       {row: 3, col: 2},
            'Digit4':       {row: 3, col: 3},
            'Digit5':       {row: 3, col: 4},
            'Digit0':       {row: 4, col: 0},
            'Digit9':       {row: 4, col: 1},
            'Digit8':       {row: 4, col: 2},
            'Digit7':       {row: 4, col: 3},
            'Digit6':       {row: 4, col: 4},
            'KeyP':         {row: 5, col: 0},
            'KeyO':         {row: 5, col: 1},
            'KeyI':         {row: 5, col: 2},
            'KeyU':         {row: 5, col: 3},
            'KeyY':         {row: 5, col: 4},
            'Enter':        {row: 6, col: 0},
            'KeyL':         {row: 6, col: 1},
            'KeyK':         {row: 6, col: 2},
            'KeyJ':         {row: 6, col: 3},
            'KeyH':         {row: 6, col: 4},
            'Space':        {row: 7, col: 0},
            'ControlLeft':  {row: 7, col: 1},
            'ControlRight': {row: 7, col: 1},
            'KeyM':         {row: 7, col: 2},
            'KeyN':         {row: 7, col: 3},
            'KeyB':         {row: 7, col: 4},
        };
        return map[code] || null;
    }

    keyDown(code) {
        const pos = this.getKeyPosition(code);
        if (pos) this.keyMatrix[pos.row] &= ~(1 << pos.col);
    }

    keyUp(code) {
        const pos = this.getKeyPosition(code);
        if (pos) this.keyMatrix[pos.row] |= (1 << pos.col);
    }

    pressKey(row, col) {
        this.keyMatrix[row] &= ~(1 << col);
    }

    releaseKey(row, col) {
        this.keyMatrix[row] |= (1 << col);
    }

    releaseAllKeys() {
        this.keyMatrix.fill(0xFF);
    }
}
