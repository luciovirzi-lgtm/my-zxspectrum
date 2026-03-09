'use strict';

// TAP file loader and tape emulation for ZX Spectrum
// Uses a lazy state-machine approach: pulses are generated on-demand,
// never building huge arrays (avoids freezing on large blocks like 48K screens).

const PILOT_PULSE   = 2168;  // T-states per pilot half-period
const SYNC1_PULSE   = 667;   // sync pulse 1
const SYNC2_PULSE   = 735;   // sync pulse 2
const ZERO_PULSE    = 855;   // '0' bit half-period
const ONE_PULSE     = 1710;  // '1' bit half-period
const PILOT_HEADER  = 8063;  // pilot pulses for header block
const PILOT_DATA    = 3223;  // pilot pulses for data block
const PAUSE_TSTATES = 3500000; // 1 second pause between blocks

// State machine states
const ST_IDLE   = 0;
const ST_PILOT  = 1;
const ST_SYNC1  = 2;
const ST_SYNC2  = 3;
const ST_DATA   = 4;
const ST_PAUSE  = 5;
const ST_END    = 6;

class TapePlayer {
    constructor() {
        this.blocks = [];
        this.currentBlock = 0;
        this.playing = false;
        this.loaded = false;
        this.filename = '';
        this.earBit = 0;

        // State machine
        this._state = ST_IDLE;
        this._remaining = 0;   // pulses/T-states remaining in current state
        this._tCounter  = 0;   // T-state accumulator (time until next edge)
        this._byteIdx   = 0;   // current byte index within block
        this._bitIdx    = 0;   // current bit index within byte (7..0)
        this._pilotCount = 0;  // total pilot pulses for current block
    }

    // -------------------------------------------------------------------------
    // Load a .TAP file buffer
    // -------------------------------------------------------------------------
    loadTAP(buffer) {
        this.blocks = [];
        const data = new Uint8Array(buffer);
        let pos = 0;

        while (pos + 2 <= data.length) {
            const length = data[pos] | (data[pos + 1] << 8);
            pos += 2;
            if (length === 0 || pos + length > data.length) break;
            this.blocks.push(data.slice(pos, pos + length));
            pos += length;
        }

        this.currentBlock = 0;
        this.loaded = this.blocks.length > 0;
        this.playing = false;
        this._initBlock();
        return this.blocks.length;
    }

    // -------------------------------------------------------------------------
    // Start a new block's state machine
    // -------------------------------------------------------------------------
    _initBlock() {
        if (!this.loaded || this.currentBlock >= this.blocks.length) {
            this._state = ST_END;
            return;
        }
        const block = this.blocks[this.currentBlock];
        const isHeader = block[0] === 0x00;
        this._pilotCount = isHeader ? PILOT_HEADER : PILOT_DATA;

        this._state     = ST_PILOT;
        this._remaining = this._pilotCount;
        this._tCounter  = PILOT_PULSE;
        this._byteIdx   = 0;
        this._bitIdx    = 7;
        this.earBit     = 1;  // pilot tone starts high
    }

    // -------------------------------------------------------------------------
    // Advance the tape by `tStates` T-states.
    // Returns the current EAR bit value.
    // -------------------------------------------------------------------------
    advance(tStates) {
        if (!this.playing || this._state === ST_IDLE || this._state === ST_END) {
            return this.earBit;
        }

        let remaining = tStates;

        while (remaining > 0) {
            if (this._tCounter > remaining) {
                // Current edge hasn't fired yet
                this._tCounter -= remaining;
                break;
            }

            // Edge fires: consume T-states up to the edge and toggle EAR
            remaining -= this._tCounter;
            this.earBit ^= 1;

            // Advance state machine
            this._nextEdge();

            if (this._state === ST_END) {
                this.earBit = 0;
                break;
            }
        }

        return this.earBit;
    }

    // -------------------------------------------------------------------------
    // Move to the next edge in the state machine
    // -------------------------------------------------------------------------
    _nextEdge() {
        switch (this._state) {

            case ST_PILOT:
                this._remaining--;
                if (this._remaining > 0) {
                    this._tCounter = PILOT_PULSE;
                } else {
                    // Pilot done → sync1
                    this._state = ST_SYNC1;
                    this._tCounter = SYNC1_PULSE;
                }
                break;

            case ST_SYNC1:
                this._state = ST_SYNC2;
                this._tCounter = SYNC2_PULSE;
                break;

            case ST_SYNC2:
                // Start first data bit
                this._state = ST_DATA;
                this._remaining = 2; // each bit = 2 half-pulses
                this._tCounter = this._currentBitPulse();
                break;

            case ST_DATA:
                this._remaining--;
                if (this._remaining > 0) {
                    // Second half of the same bit
                    this._tCounter = this._currentBitPulse();
                } else {
                    // Advance to next bit
                    if (!this._advanceBit()) {
                        // All bits done → pause
                        this._state = ST_PAUSE;
                        this._tCounter = PAUSE_TSTATES;
                    } else {
                        this._remaining = 2;
                        this._tCounter = this._currentBitPulse();
                    }
                }
                break;

            case ST_PAUSE:
                // Pause done → next block
                this.currentBlock++;
                if (this.currentBlock >= this.blocks.length) {
                    this._state = ST_END;
                    this.playing = false;
                } else {
                    this._initBlock();
                }
                break;
        }
    }

    // Returns the half-period in T-states for the current bit
    _currentBitPulse() {
        const block = this.blocks[this.currentBlock];
        const byte  = block[this._byteIdx];
        return (byte >> this._bitIdx) & 1 ? ONE_PULSE : ZERO_PULSE;
    }

    // Advance bit pointer. Returns false when all bits are done.
    _advanceBit() {
        this._bitIdx--;
        if (this._bitIdx < 0) {
            this._bitIdx = 7;
            this._byteIdx++;
            if (this._byteIdx >= this.blocks[this.currentBlock].length) {
                return false; // block finished
            }
        }
        return true;
    }

    // -------------------------------------------------------------------------
    // Controls
    // -------------------------------------------------------------------------
    play() {
        if (!this.loaded) return;
        if (this._state === ST_END || this._state === ST_IDLE) {
            this._initBlock();
        }
        this.playing = true;
    }

    stop() {
        this.playing = false;
    }

    rewind() {
        this.currentBlock = 0;
        this.playing = false;
        this._initBlock();
    }

    // -------------------------------------------------------------------------
    // UI helpers
    // -------------------------------------------------------------------------
    getProgress() {
        if (!this.loaded || this.blocks.length === 0) return 0;
        return (this.currentBlock / this.blocks.length) * 100;
    }

    getCurrentBlockInfo() {
        if (!this.loaded || this.currentBlock >= this.blocks.length) return null;
        const block = this.blocks[this.currentBlock];
        const isHeader = block.length > 0 && block[0] === 0x00;
        let name = '';
        if (isHeader && block.length >= 11) {
            for (let i = 2; i < 12; i++) {
                name += String.fromCharCode(block[i] >= 32 && block[i] < 128 ? block[i] : 0x20);
            }
        }
        return {
            index: this.currentBlock,
            total: this.blocks.length,
            isHeader,
            name: name.trim(),
            length: block.length,
            state: ['IDLE','PILOT','SYNC1','SYNC2','DATA','PAUSE','END'][this._state] || '?'
        };
    }
}
