'use strict';

// Z80 CPU Emulator - Complete implementation
// Supports all opcodes including CB, DD, ED, FD prefixes

class Z80 {
    constructor(memory) {
        this.mem = memory;

        // Main registers
        this.A = 0xFF; this.F = 0xFF;
        this.B = 0xFF; this.C = 0xFF;
        this.D = 0xFF; this.E = 0xFF;
        this.H = 0xFF; this.L = 0xFF;

        // Alternate registers
        this.A_ = 0xFF; this.F_ = 0xFF;
        this.B_ = 0xFF; this.C_ = 0xFF;
        this.D_ = 0xFF; this.E_ = 0xFF;
        this.H_ = 0xFF; this.L_ = 0xFF;

        // Index registers
        this.IX = 0xFFFF;
        this.IY = 0xFFFF;

        // Stack pointer and program counter
        this.SP = 0xFFFF;
        this.PC = 0x0000;

        // Special registers
        this.I = 0x3F;
        this.R = 0x00;

        // Interrupt state
        this.IFF1 = false;
        this.IFF2 = false;
        this.IM = 1;  // Interrupt mode
        this.halted = false;

        // EI delay flag
        this.eiDelay = false;

        // T-states counter for this step
        this.tStates = 0;

        // Flag bit masks
        this.FLAG_C  = 0x01; // Carry
        this.FLAG_N  = 0x02; // Add/Subtract
        this.FLAG_PV = 0x04; // Parity/Overflow
        this.FLAG_F3 = 0x08; // Undocumented
        this.FLAG_H  = 0x10; // Half Carry
        this.FLAG_F5 = 0x20; // Undocumented
        this.FLAG_Z  = 0x40; // Zero
        this.FLAG_S  = 0x80; // Sign

        // Parity lookup table
        this.parityTable = new Uint8Array(256);
        for (let i = 0; i < 256; i++) {
            let p = i;
            p ^= p >> 4;
            p ^= p >> 2;
            p ^= p >> 1;
            this.parityTable[i] = (~p) & 1;
        }
    }

    reset() {
        this.A = 0xFF; this.F = 0xFF;
        this.B = 0xFF; this.C = 0xFF;
        this.D = 0xFF; this.E = 0xFF;
        this.H = 0xFF; this.L = 0xFF;
        this.A_ = 0xFF; this.F_ = 0xFF;
        this.B_ = 0xFF; this.C_ = 0xFF;
        this.D_ = 0xFF; this.E_ = 0xFF;
        this.H_ = 0xFF; this.L_ = 0xFF;
        this.IX = 0xFFFF;
        this.IY = 0xFFFF;
        this.SP = 0xFFFF;
        this.PC = 0x0000;
        this.I = 0x3F;
        this.R = 0x00;
        this.IFF1 = false;
        this.IFF2 = false;
        this.IM = 1;
        this.halted = false;
        this.eiDelay = false;
        this.tStates = 0;
    }

    // Memory access
    rb(addr) { return this.mem.read(addr & 0xFFFF); }
    wb(addr, val) { this.mem.write(addr & 0xFFFF, val & 0xFF); }
    rw(addr) { return this.rb(addr) | (this.rb((addr + 1) & 0xFFFF) << 8); }
    ww(addr, val) { this.wb(addr, val & 0xFF); this.wb((addr + 1) & 0xFFFF, (val >> 8) & 0xFF); }

    // Port I/O
    inPort(port) { return this.mem.ioRead(port & 0xFFFF); }
    outPort(port, val) { this.mem.ioWrite(port & 0xFFFF, val & 0xFF); }

    // Fetch byte at PC and increment
    fetch() {
        const val = this.rb(this.PC);
        this.PC = (this.PC + 1) & 0xFFFF;
        this.R = ((this.R + 1) & 0x7F) | (this.R & 0x80);
        return val;
    }

    // Fetch word at PC
    fetchWord() {
        const lo = this.fetch();
        const hi = this.fetch();
        return lo | (hi << 8);
    }

    // Stack operations
    push(val) {
        this.SP = (this.SP - 1) & 0xFFFF;
        this.wb(this.SP, (val >> 8) & 0xFF);
        this.SP = (this.SP - 1) & 0xFFFF;
        this.wb(this.SP, val & 0xFF);
    }

    pop() {
        const lo = this.rb(this.SP);
        this.SP = (this.SP + 1) & 0xFFFF;
        const hi = this.rb(this.SP);
        this.SP = (this.SP + 1) & 0xFFFF;
        return lo | (hi << 8);
    }

    // 16-bit register pairs
    get BC() { return (this.B << 8) | this.C; }
    set BC(v) { this.B = (v >> 8) & 0xFF; this.C = v & 0xFF; }
    get DE() { return (this.D << 8) | this.E; }
    set DE(v) { this.D = (v >> 8) & 0xFF; this.E = v & 0xFF; }
    get HL() { return (this.H << 8) | this.L; }
    set HL(v) { this.H = (v >> 8) & 0xFF; this.L = v & 0xFF; }
    get AF() { return (this.A << 8) | this.F; }
    set AF(v) { this.A = (v >> 8) & 0xFF; this.F = v & 0xFF; }

    // Flag helpers
    getFlag(f) { return (this.F & f) !== 0; }
    setFlag(f, v) { if (v) this.F |= f; else this.F &= ~f; }

    flagS() { return (this.F & this.FLAG_S) !== 0; }
    flagZ() { return (this.F & this.FLAG_Z) !== 0; }
    flagH() { return (this.F & this.FLAG_H) !== 0; }
    flagPV() { return (this.F & this.FLAG_PV) !== 0; }
    flagN() { return (this.F & this.FLAG_N) !== 0; }
    flagC() { return (this.F & this.FLAG_C) !== 0; }

    // Condition check for conditional jumps/calls
    condition(cc) {
        switch (cc) {
            case 0: return !this.flagZ();  // NZ
            case 1: return this.flagZ();   // Z
            case 2: return !this.flagC();  // NC
            case 3: return this.flagC();   // C
            case 4: return !this.flagPV(); // PO
            case 5: return this.flagPV();  // PE
            case 6: return !this.flagS();  // P
            case 7: return this.flagS();   // M
        }
        return false;
    }

    // Arithmetic helpers
    add8(a, b, carry) {
        const c = carry ? 1 : 0;
        const result = a + b + c;
        const result8 = result & 0xFF;
        this.F = 0;
        if (result8 === 0) this.F |= this.FLAG_Z;
        if (result8 & 0x80) this.F |= this.FLAG_S;
        if (result > 0xFF) this.F |= this.FLAG_C;
        if (((a ^ b ^ result) & 0x10)) this.F |= this.FLAG_H;
        if ((~(a ^ b) & (a ^ result) & 0x80)) this.F |= this.FLAG_PV;
        this.F |= result8 & (this.FLAG_F3 | this.FLAG_F5);
        return result8;
    }

    sub8(a, b, carry) {
        const c = carry ? 1 : 0;
        const result = a - b - c;
        const result8 = result & 0xFF;
        this.F = this.FLAG_N;
        if (result8 === 0) this.F |= this.FLAG_Z;
        if (result8 & 0x80) this.F |= this.FLAG_S;
        if (result < 0) this.F |= this.FLAG_C;
        if (((a ^ b ^ result) & 0x10)) this.F |= this.FLAG_H;
        if (((a ^ b) & (a ^ result) & 0x80)) this.F |= this.FLAG_PV;
        this.F |= result8 & (this.FLAG_F3 | this.FLAG_F5);
        return result8;
    }

    and8(a, b) {
        const result = a & b;
        this.F = this.FLAG_H;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    or8(a, b) {
        const result = a | b;
        this.F = 0;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    xor8(a, b) {
        const result = a ^ b;
        this.F = 0;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    cp8(a, b) {
        const result = a - b;
        const result8 = result & 0xFF;
        this.F = this.FLAG_N;
        if (result8 === 0) this.F |= this.FLAG_Z;
        if (result8 & 0x80) this.F |= this.FLAG_S;
        if (result < 0) this.F |= this.FLAG_C;
        if (((a ^ b ^ result) & 0x10)) this.F |= this.FLAG_H;
        if (((a ^ b) & (a ^ result) & 0x80)) this.F |= this.FLAG_PV;
        // CP uses b's bits for F3/F5
        this.F |= b & (this.FLAG_F3 | this.FLAG_F5);
    }

    inc8(v) {
        const result = (v + 1) & 0xFF;
        this.F = (this.F & this.FLAG_C);
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if ((result & 0x0F) === 0) this.F |= this.FLAG_H;
        if (v === 0x7F) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    dec8(v) {
        const result = (v - 1) & 0xFF;
        this.F = (this.F & this.FLAG_C) | this.FLAG_N;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if ((v & 0x0F) === 0) this.F |= this.FLAG_H;
        if (v === 0x80) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    add16(hl, rr) {
        const result = hl + rr;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (result > 0xFFFF) this.F |= this.FLAG_C;
        if (((hl ^ rr ^ result) & 0x1000)) this.F |= this.FLAG_H;
        const r16 = result & 0xFFFF;
        this.F |= (r16 >> 8) & (this.FLAG_F3 | this.FLAG_F5);
        return r16;
    }

    // Rotate/Shift
    rlc(v) {
        const c = (v >> 7) & 1;
        const result = ((v << 1) | c) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    rrc(v) {
        const c = v & 1;
        const result = ((v >> 1) | (c << 7)) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    rl(v) {
        const oldC = this.flagC() ? 1 : 0;
        const newC = (v >> 7) & 1;
        const result = ((v << 1) | oldC) & 0xFF;
        this.F = 0;
        if (newC) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    rr(v) {
        const oldC = this.flagC() ? 1 : 0;
        const newC = v & 1;
        const result = ((v >> 1) | (oldC << 7)) & 0xFF;
        this.F = 0;
        if (newC) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    sla(v) {
        const c = (v >> 7) & 1;
        const result = (v << 1) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    sra(v) {
        const c = v & 1;
        const result = ((v >> 1) | (v & 0x80)) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    sll(v) { // Undocumented SLL (shift left logical)
        const c = (v >> 7) & 1;
        const result = ((v << 1) | 1) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    srl(v) {
        const c = v & 1;
        const result = (v >> 1) & 0xFF;
        this.F = 0;
        if (c) this.F |= this.FLAG_C;
        if (result === 0) this.F |= this.FLAG_Z;
        if (result & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[result]) this.F |= this.FLAG_PV;
        this.F |= result & (this.FLAG_F3 | this.FLAG_F5);
        return result;
    }

    // RLCA - accumulator rotation
    rlca() {
        const c = (this.A >> 7) & 1;
        this.A = ((this.A << 1) | c) & 0xFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (c) this.F |= this.FLAG_C;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    rrca() {
        const c = this.A & 1;
        this.A = ((this.A >> 1) | (c << 7)) & 0xFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (c) this.F |= this.FLAG_C;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    rla() {
        const oldC = this.flagC() ? 1 : 0;
        const newC = (this.A >> 7) & 1;
        this.A = ((this.A << 1) | oldC) & 0xFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (newC) this.F |= this.FLAG_C;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    rra() {
        const oldC = this.flagC() ? 1 : 0;
        const newC = this.A & 1;
        this.A = ((this.A >> 1) | (oldC << 7)) & 0xFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (newC) this.F |= this.FLAG_C;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    // DAA
    daa() {
        let a = this.A;
        let c = this.flagC();
        let h = this.flagH();
        let n = this.flagN();
        let correction = 0;

        if (!n) {
            if (h || (a & 0x0F) > 9) correction |= 0x06;
            if (c || a > 0x99) { correction |= 0x60; c = true; }
            a = (a + correction) & 0xFF;
        } else {
            if (h || (a & 0x0F) > 9) correction |= 0x06;
            if (c || a > 0x99) { correction |= 0x60; c = true; }
            a = (a - correction) & 0xFF;
        }

        this.F = (this.F & (this.FLAG_N));
        if (c) this.F |= this.FLAG_C;
        if (a === 0) this.F |= this.FLAG_Z;
        if (a & 0x80) this.F |= this.FLAG_S;
        if (this.parityTable[a]) this.F |= this.FLAG_PV;
        // H flag for DAA is complex - set based on correction
        if (!n) {
            if ((this.A & 0x0F) + (correction & 0x0F) > 0x0F) this.F |= this.FLAG_H;
        } else {
            if ((this.A & 0x0F) < (correction & 0x0F)) this.F |= this.FLAG_H;
        }
        this.F |= a & (this.FLAG_F3 | this.FLAG_F5);
        this.A = a;
    }

    // CPL
    cpl() {
        this.A = (~this.A) & 0xFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV | this.FLAG_C)) | this.FLAG_H | this.FLAG_N;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    // SCF
    scf() {
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV)) | this.FLAG_C;
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    // CCF
    ccf() {
        const oldC = this.flagC();
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_PV));
        if (oldC) { this.F |= this.FLAG_H; } else { this.F |= this.FLAG_C; }
        this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
    }

    // Register access by index (r[0..7] = B,C,D,E,H,L,(HL),A)
    getReg(r) {
        switch (r) {
            case 0: return this.B;
            case 1: return this.C;
            case 2: return this.D;
            case 3: return this.E;
            case 4: return this.H;
            case 5: return this.L;
            case 6: return this.rb(this.HL);
            case 7: return this.A;
        }
    }

    setReg(r, v) {
        switch (r) {
            case 0: this.B = v & 0xFF; break;
            case 1: this.C = v & 0xFF; break;
            case 2: this.D = v & 0xFF; break;
            case 3: this.E = v & 0xFF; break;
            case 4: this.H = v & 0xFF; break;
            case 5: this.L = v & 0xFF; break;
            case 6: this.wb(this.HL, v); break;
            case 7: this.A = v & 0xFF; break;
        }
    }

    // Get 16-bit register pair (rp: 0=BC, 1=DE, 2=HL, 3=SP)
    getRp(rp) {
        switch (rp) {
            case 0: return this.BC;
            case 1: return this.DE;
            case 2: return this.HL;
            case 3: return this.SP;
        }
    }

    setRp(rp, v) {
        v &= 0xFFFF;
        switch (rp) {
            case 0: this.BC = v; break;
            case 1: this.DE = v; break;
            case 2: this.HL = v; break;
            case 3: this.SP = v; break;
        }
    }

    // Get 16-bit register pair for PUSH/POP (3=AF instead of SP)
    getRp2(rp) {
        switch (rp) {
            case 0: return this.BC;
            case 1: return this.DE;
            case 2: return this.HL;
            case 3: return this.AF;
        }
    }

    setRp2(rp, v) {
        v &= 0xFFFF;
        switch (rp) {
            case 0: this.BC = v; break;
            case 1: this.DE = v; break;
            case 2: this.HL = v; break;
            case 3: this.AF = v; break;
        }
    }

    // Run CB prefix opcodes
    executeCB() {
        const op = this.fetch();
        const r = op & 0x07;
        const x = (op >> 6) & 0x03;
        const y = (op >> 3) & 0x07;
        let val, result;
        const isHL = (r === 6);

        if (isHL) {
            val = this.rb(this.HL);
            this.tStates += 15;
        } else {
            val = this.getReg(r);
            this.tStates += 8;
        }

        switch (x) {
            case 0: // Rotate/shift
                switch (y) {
                    case 0: result = this.rlc(val); break;
                    case 1: result = this.rrc(val); break;
                    case 2: result = this.rl(val); break;
                    case 3: result = this.rr(val); break;
                    case 4: result = this.sla(val); break;
                    case 5: result = this.sra(val); break;
                    case 6: result = this.sll(val); break;
                    case 7: result = this.srl(val); break;
                }
                if (isHL) this.wb(this.HL, result); else this.setReg(r, result);
                break;

            case 1: // BIT
                val = val & (1 << y);
                this.F = (this.F & this.FLAG_C) | this.FLAG_H;
                if (val === 0) this.F |= this.FLAG_Z | this.FLAG_PV;
                if (val & 0x80) this.F |= this.FLAG_S;
                if (!isHL) this.F |= (val) & (this.FLAG_F3 | this.FLAG_F5);
                break;

            case 2: // RES
                result = val & ~(1 << y);
                if (isHL) this.wb(this.HL, result); else this.setReg(r, result);
                break;

            case 3: // SET
                result = val | (1 << y);
                if (isHL) this.wb(this.HL, result); else this.setReg(r, result);
                break;
        }
    }

    // Execute DDCB or FDCB opcodes (IX/IY bit operations)
    executeXYCB(useIX) {
        const offset = this.rb(this.PC); this.PC = (this.PC + 1) & 0xFFFF;
        const op = this.rb(this.PC); this.PC = (this.PC + 1) & 0xFFFF;
        this.R = ((this.R + 1) & 0x7F) | (this.R & 0x80);

        const base = useIX ? this.IX : this.IY;
        const addr = (base + this.signed(offset)) & 0xFFFF;
        let val = this.rb(addr);
        const r = op & 0x07;
        const x = (op >> 6) & 0x03;
        const y = (op >> 3) & 0x07;
        let result;

        this.tStates += 23;

        switch (x) {
            case 0: // Rotate/shift
                switch (y) {
                    case 0: result = this.rlc(val); break;
                    case 1: result = this.rrc(val); break;
                    case 2: result = this.rl(val); break;
                    case 3: result = this.rr(val); break;
                    case 4: result = this.sla(val); break;
                    case 5: result = this.sra(val); break;
                    case 6: result = this.sll(val); break;
                    case 7: result = this.srl(val); break;
                }
                this.wb(addr, result);
                if (r !== 6) this.setReg(r, result);
                break;

            case 1: // BIT
                val = val & (1 << y);
                this.F = (this.F & this.FLAG_C) | this.FLAG_H;
                if (val === 0) this.F |= this.FLAG_Z | this.FLAG_PV;
                if (val & 0x80) this.F |= this.FLAG_S;
                this.F |= (addr >> 8) & (this.FLAG_F3 | this.FLAG_F5);
                break;

            case 2: // RES
                result = val & ~(1 << y);
                this.wb(addr, result);
                if (r !== 6) this.setReg(r, result);
                break;

            case 3: // SET
                result = val | (1 << y);
                this.wb(addr, result);
                if (r !== 6) this.setReg(r, result);
                break;
        }
    }

    signed(v) {
        return (v & 0x80) ? v - 256 : v;
    }

    // Execute ED prefix opcodes
    executeED() {
        const op = this.fetch(); // fetch() already increments R

        switch (op) {
            // IN r,(C)
            case 0x40: this.B = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.B) | this.FLAG_H; this.tStates += 12; break;
            case 0x48: this.C = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.C) | this.FLAG_H; this.tStates += 12; break;
            case 0x50: this.D = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.D) | this.FLAG_H; this.tStates += 12; break;
            case 0x58: this.E = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.E) | this.FLAG_H; this.tStates += 12; break;
            case 0x60: this.H = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.H) | this.FLAG_H; this.tStates += 12; break;
            case 0x68: this.L = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.L) | this.FLAG_H; this.tStates += 12; break;
            case 0x70: { const tmp = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(tmp) | this.FLAG_H; this.tStates += 12; break; }
            case 0x78: this.A = this.inPort(this.BC); this.F = (this.F & this.FLAG_C) | this.szpFlags(this.A) | this.FLAG_H; this.tStates += 12; break;

            // OUT (C),r
            case 0x41: this.outPort(this.BC, this.B); this.tStates += 12; break;
            case 0x49: this.outPort(this.BC, this.C); this.tStates += 12; break;
            case 0x51: this.outPort(this.BC, this.D); this.tStates += 12; break;
            case 0x59: this.outPort(this.BC, this.E); this.tStates += 12; break;
            case 0x61: this.outPort(this.BC, this.H); this.tStates += 12; break;
            case 0x69: this.outPort(this.BC, this.L); this.tStates += 12; break;
            case 0x71: this.outPort(this.BC, 0); this.tStates += 12; break;
            case 0x79: this.outPort(this.BC, this.A); this.tStates += 12; break;

            // SBC HL,rr
            case 0x42: this.HL = this.sbc16(this.HL, this.BC); this.tStates += 15; break;
            case 0x52: this.HL = this.sbc16(this.HL, this.DE); this.tStates += 15; break;
            case 0x62: this.HL = this.sbc16(this.HL, this.HL); this.tStates += 15; break;
            case 0x72: this.HL = this.sbc16(this.HL, this.SP); this.tStates += 15; break;

            // ADC HL,rr
            case 0x4A: this.HL = this.adc16(this.HL, this.BC); this.tStates += 15; break;
            case 0x5A: this.HL = this.adc16(this.HL, this.DE); this.tStates += 15; break;
            case 0x6A: this.HL = this.adc16(this.HL, this.HL); this.tStates += 15; break;
            case 0x7A: this.HL = this.adc16(this.HL, this.SP); this.tStates += 15; break;

            // LD (nn),rr
            case 0x43: { const a = this.fetchWord(); this.ww(a, this.BC); this.tStates += 20; break; }
            case 0x53: { const a = this.fetchWord(); this.ww(a, this.DE); this.tStates += 20; break; }
            case 0x63: { const a = this.fetchWord(); this.ww(a, this.HL); this.tStates += 20; break; }
            case 0x73: { const a = this.fetchWord(); this.ww(a, this.SP); this.tStates += 20; break; }

            // LD rr,(nn)
            case 0x4B: { const a = this.fetchWord(); this.BC = this.rw(a); this.tStates += 20; break; }
            case 0x5B: { const a = this.fetchWord(); this.DE = this.rw(a); this.tStates += 20; break; }
            case 0x6B: { const a = this.fetchWord(); this.HL = this.rw(a); this.tStates += 20; break; }
            case 0x7B: { const a = this.fetchWord(); this.SP = this.rw(a); this.tStates += 20; break; }

            // NEG
            case 0x44: case 0x4C: case 0x54: case 0x5C: case 0x64: case 0x6C: case 0x74: case 0x7C:
                { const tmp = this.A; this.A = 0; this.A = this.sub8(this.A, tmp, false); this.tStates += 8; break; }

            // RETN / RETI
            case 0x45: case 0x55: case 0x65: case 0x75: // RETN
                this.IFF1 = this.IFF2;
                this.PC = this.pop();
                this.tStates += 14;
                break;
            case 0x4D: // RETI
                this.IFF1 = this.IFF2;
                this.PC = this.pop();
                this.tStates += 14;
                break;
            case 0x5D: case 0x6D: case 0x7D:
                this.IFF1 = this.IFF2;
                this.PC = this.pop();
                this.tStates += 14;
                break;

            // IM 0/1/2
            case 0x46: case 0x4E: case 0x66: case 0x6E: this.IM = 0; this.tStates += 8; break;
            case 0x56: case 0x76: this.IM = 1; this.tStates += 8; break;
            case 0x5E: case 0x7E: this.IM = 2; this.tStates += 8; break;

            // LD I,A / LD R,A
            case 0x47: this.I = this.A; this.tStates += 9; break;
            case 0x4F: this.R = this.A; this.tStates += 9; break;

            // LD A,I / LD A,R
            case 0x57:
                this.A = this.I;
                this.F = (this.F & this.FLAG_C);
                if (this.A === 0) this.F |= this.FLAG_Z;
                if (this.A & 0x80) this.F |= this.FLAG_S;
                if (this.IFF2) this.F |= this.FLAG_PV;
                this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
                this.tStates += 9;
                break;
            case 0x5F:
                this.A = this.R;
                this.F = (this.F & this.FLAG_C);
                if (this.A === 0) this.F |= this.FLAG_Z;
                if (this.A & 0x80) this.F |= this.FLAG_S;
                if (this.IFF2) this.F |= this.FLAG_PV;
                this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
                this.tStates += 9;
                break;

            // RLD
            case 0x6F: {
                const m = this.rb(this.HL);
                this.wb(this.HL, ((m << 4) | (this.A & 0x0F)) & 0xFF);
                this.A = (this.A & 0xF0) | (m >> 4);
                this.F = (this.F & this.FLAG_C);
                if (this.A === 0) this.F |= this.FLAG_Z;
                if (this.A & 0x80) this.F |= this.FLAG_S;
                if (this.parityTable[this.A]) this.F |= this.FLAG_PV;
                this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
                this.tStates += 18;
                break;
            }
            // RRD
            case 0x67: {
                const m = this.rb(this.HL);
                this.wb(this.HL, ((this.A << 4) | (m >> 4)) & 0xFF);
                this.A = (this.A & 0xF0) | (m & 0x0F);
                this.F = (this.F & this.FLAG_C);
                if (this.A === 0) this.F |= this.FLAG_Z;
                if (this.A & 0x80) this.F |= this.FLAG_S;
                if (this.parityTable[this.A]) this.F |= this.FLAG_PV;
                this.F |= this.A & (this.FLAG_F3 | this.FLAG_F5);
                this.tStates += 18;
                break;
            }

            // Block instructions
            case 0xA0: this.ldi(); this.tStates += 16; break;
            case 0xA1: this.cpi(); this.tStates += 16; break;
            case 0xA2: this.ini(); this.tStates += 16; break;
            case 0xA3: this.outi(); this.tStates += 16; break;
            case 0xA8: this.ldd(); this.tStates += 16; break;
            case 0xA9: this.cpd(); this.tStates += 16; break;
            case 0xAA: this.ind(); this.tStates += 16; break;
            case 0xAB: this.outd(); this.tStates += 16; break;

            case 0xB0: this.ldi(); if ((this.F & this.FLAG_PV)) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xB1: this.cpi(); if ((this.F & this.FLAG_PV) && !(this.F & this.FLAG_Z)) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xB2: this.ini(); if (this.B !== 0) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xB3: this.outi(); if (this.B !== 0) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xB8: this.ldd(); if ((this.F & this.FLAG_PV)) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xB9: this.cpd(); if ((this.F & this.FLAG_PV) && !(this.F & this.FLAG_Z)) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xBA: this.ind(); if (this.B !== 0) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;
            case 0xBB: this.outd(); if (this.B !== 0) { this.PC = (this.PC - 2) & 0xFFFF; this.tStates += 21; } else this.tStates += 16; break;

            default: this.tStates += 8; break; // NOPs for unknown ED opcodes
        }
    }

    szpFlags(v) {
        let f = 0;
        if (v === 0) f |= this.FLAG_Z;
        if (v & 0x80) f |= this.FLAG_S;
        if (this.parityTable[v]) f |= this.FLAG_PV;
        f |= v & (this.FLAG_F3 | this.FLAG_F5);
        return f;
    }

    sbc16(hl, rr) {
        const c = this.flagC() ? 1 : 0;
        const result = hl - rr - c;
        const r16 = result & 0xFFFF;
        this.F = this.FLAG_N;
        if (r16 === 0) this.F |= this.FLAG_Z;
        if (r16 & 0x8000) this.F |= this.FLAG_S;
        if (result < 0) this.F |= this.FLAG_C;
        if (((hl ^ rr ^ result) & 0x1000)) this.F |= this.FLAG_H;
        if (((hl ^ rr) & (hl ^ result) & 0x8000)) this.F |= this.FLAG_PV;
        this.F |= (r16 >> 8) & (this.FLAG_F3 | this.FLAG_F5);
        return r16;
    }

    adc16(hl, rr) {
        const c = this.flagC() ? 1 : 0;
        const result = hl + rr + c;
        const r16 = result & 0xFFFF;
        this.F = 0;
        if (r16 === 0) this.F |= this.FLAG_Z;
        if (r16 & 0x8000) this.F |= this.FLAG_S;
        if (result > 0xFFFF) this.F |= this.FLAG_C;
        if (((hl ^ rr ^ result) & 0x1000)) this.F |= this.FLAG_H;
        if ((~(hl ^ rr) & (hl ^ result) & 0x8000)) this.F |= this.FLAG_PV;
        this.F |= (r16 >> 8) & (this.FLAG_F3 | this.FLAG_F5);
        return r16;
    }

    // Block transfer / compare / IO
    ldi() {
        const val = this.rb(this.HL);
        this.wb(this.DE, val);
        this.HL = (this.HL + 1) & 0xFFFF;
        this.DE = (this.DE + 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_C));
        if (this.BC !== 0) this.F |= this.FLAG_PV;
        const n = (val + this.A) & 0xFF;
        if (n & 0x02) this.F |= this.FLAG_F5;
        if (n & 0x08) this.F |= this.FLAG_F3;
    }

    ldd() {
        const val = this.rb(this.HL);
        this.wb(this.DE, val);
        this.HL = (this.HL - 1) & 0xFFFF;
        this.DE = (this.DE - 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F = (this.F & (this.FLAG_S | this.FLAG_Z | this.FLAG_C));
        if (this.BC !== 0) this.F |= this.FLAG_PV;
        const n = (val + this.A) & 0xFF;
        if (n & 0x02) this.F |= this.FLAG_F5;
        if (n & 0x08) this.F |= this.FLAG_F3;
    }

    cpi() {
        const val = this.rb(this.HL);
        const result = this.A - val;
        const result8 = result & 0xFF;
        this.HL = (this.HL + 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F = (this.F & this.FLAG_C) | this.FLAG_N;
        if (result8 === 0) this.F |= this.FLAG_Z;
        if (result8 & 0x80) this.F |= this.FLAG_S;
        if (((this.A ^ val ^ result) & 0x10)) this.F |= this.FLAG_H;
        if (this.BC !== 0) this.F |= this.FLAG_PV;
        let n = result8;
        if (this.F & this.FLAG_H) n = (result8 - 1) & 0xFF;
        if (n & 0x02) this.F |= this.FLAG_F5;
        if (n & 0x08) this.F |= this.FLAG_F3;
    }

    cpd() {
        const val = this.rb(this.HL);
        const result = this.A - val;
        const result8 = result & 0xFF;
        this.HL = (this.HL - 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F = (this.F & this.FLAG_C) | this.FLAG_N;
        if (result8 === 0) this.F |= this.FLAG_Z;
        if (result8 & 0x80) this.F |= this.FLAG_S;
        if (((this.A ^ val ^ result) & 0x10)) this.F |= this.FLAG_H;
        if (this.BC !== 0) this.F |= this.FLAG_PV;
        let n = result8;
        if (this.F & this.FLAG_H) n = (result8 - 1) & 0xFF;
        if (n & 0x02) this.F |= this.FLAG_F5;
        if (n & 0x08) this.F |= this.FLAG_F3;
    }

    ini() {
        const val = this.inPort(this.BC);
        this.wb(this.HL, val);
        this.HL = (this.HL + 1) & 0xFFFF;
        this.B = (this.B - 1) & 0xFF;
        this.F = (this.B === 0) ? this.FLAG_Z | this.FLAG_N : this.FLAG_N;
        this.F |= this.B & (this.FLAG_F3 | this.FLAG_F5);
    }

    ind() {
        const val = this.inPort(this.BC);
        this.wb(this.HL, val);
        this.HL = (this.HL - 1) & 0xFFFF;
        this.B = (this.B - 1) & 0xFF;
        this.F = (this.B === 0) ? this.FLAG_Z | this.FLAG_N : this.FLAG_N;
        this.F |= this.B & (this.FLAG_F3 | this.FLAG_F5);
    }

    outi() {
        const val = this.rb(this.HL);
        this.HL = (this.HL + 1) & 0xFFFF;
        this.B = (this.B - 1) & 0xFF;
        this.outPort(this.BC, val);
        this.F = (this.B === 0) ? this.FLAG_Z | this.FLAG_N : this.FLAG_N;
        this.F |= this.B & (this.FLAG_F3 | this.FLAG_F5);
    }

    outd() {
        const val = this.rb(this.HL);
        this.HL = (this.HL - 1) & 0xFFFF;
        this.B = (this.B - 1) & 0xFF;
        this.outPort(this.BC, val);
        this.F = (this.B === 0) ? this.FLAG_Z | this.FLAG_N : this.FLAG_N;
        this.F |= this.B & (this.FLAG_F3 | this.FLAG_F5);
    }

    // Execute DD or FD prefix (IX/IY instructions)
    executeXY(useIX) {
        const op = this.fetch(); // fetch() already increments R
        const getXY = () => useIX ? this.IX : this.IY;
        const setXY = (v) => { if (useIX) this.IX = v & 0xFFFF; else this.IY = v & 0xFFFF; };
        const xyH = () => (getXY() >> 8) & 0xFF;
        const xyL = () => getXY() & 0xFF;
        const setXYH = (v) => setXY((getXY() & 0x00FF) | ((v & 0xFF) << 8));
        const setXYL = (v) => setXY((getXY() & 0xFF00) | (v & 0xFF));
        const getDisp = () => { const d = this.rb(this.PC); this.PC = (this.PC + 1) & 0xFFFF; return d; };
        const getAddr = (d) => (getXY() + this.signed(d)) & 0xFFFF;

        switch (op) {
            case 0x09: setXY(this.add16(getXY(), this.BC)); this.tStates += 15; break;
            case 0x19: setXY(this.add16(getXY(), this.DE)); this.tStates += 15; break;
            case 0x29: setXY(this.add16(getXY(), getXY())); this.tStates += 15; break;
            case 0x39: setXY(this.add16(getXY(), this.SP)); this.tStates += 15; break;

            case 0x21: setXY(this.fetchWord()); this.tStates += 14; break;
            case 0x22: { const a = this.fetchWord(); this.ww(a, getXY()); this.tStates += 20; break; }
            case 0x2A: { const a = this.fetchWord(); setXY(this.rw(a)); this.tStates += 20; break; }
            case 0x23: setXY((getXY() + 1) & 0xFFFF); this.tStates += 10; break;
            case 0x2B: setXY((getXY() - 1) & 0xFFFF); this.tStates += 10; break;
            case 0xF9: this.SP = getXY(); this.tStates += 10; break;

            case 0x24: setXYH(this.inc8(xyH())); this.tStates += 8; break;
            case 0x2C: setXYL(this.inc8(xyL())); this.tStates += 8; break;
            case 0x25: setXYH(this.dec8(xyH())); this.tStates += 8; break;
            case 0x2D: setXYL(this.dec8(xyL())); this.tStates += 8; break;

            case 0x26: setXYH(this.fetch()); this.tStates += 11; break;
            case 0x2E: setXYL(this.fetch()); this.tStates += 11; break;

            case 0x34: { const d = getDisp(); const a = getAddr(d); this.wb(a, this.inc8(this.rb(a))); this.tStates += 23; break; }
            case 0x35: { const d = getDisp(); const a = getAddr(d); this.wb(a, this.dec8(this.rb(a))); this.tStates += 23; break; }
            case 0x36: { const d = getDisp(); const a = getAddr(d); this.wb(a, this.fetch()); this.tStates += 19; break; }

            // LD r,(XY+d)
            case 0x46: { const a = getAddr(getDisp()); this.B = this.rb(a); this.tStates += 19; break; }
            case 0x4E: { const a = getAddr(getDisp()); this.C = this.rb(a); this.tStates += 19; break; }
            case 0x56: { const a = getAddr(getDisp()); this.D = this.rb(a); this.tStates += 19; break; }
            case 0x5E: { const a = getAddr(getDisp()); this.E = this.rb(a); this.tStates += 19; break; }
            case 0x66: { const a = getAddr(getDisp()); this.H = this.rb(a); this.tStates += 19; break; }
            case 0x6E: { const a = getAddr(getDisp()); this.L = this.rb(a); this.tStates += 19; break; }
            case 0x7E: { const a = getAddr(getDisp()); this.A = this.rb(a); this.tStates += 19; break; }

            // LD XYH/XYL, r
            case 0x44: this.B = xyH(); this.tStates += 8; break;
            case 0x4C: this.C = xyH(); this.tStates += 8; break;
            case 0x54: this.D = xyH(); this.tStates += 8; break;
            case 0x5C: this.E = xyH(); this.tStates += 8; break;
            case 0x7C: this.A = xyH(); this.tStates += 8; break;
            case 0x45: this.B = xyL(); this.tStates += 8; break;
            case 0x4D: this.C = xyL(); this.tStates += 8; break;
            case 0x55: this.D = xyL(); this.tStates += 8; break;
            case 0x5D: this.E = xyL(); this.tStates += 8; break;
            case 0x7D: this.A = xyL(); this.tStates += 8; break;

            // LD XYH/XYL, r (from registers)
            case 0x60: setXYH(this.B); this.tStates += 8; break;
            case 0x61: setXYH(this.C); this.tStates += 8; break;
            case 0x62: setXYH(this.D); this.tStates += 8; break;
            case 0x63: setXYH(this.E); this.tStates += 8; break;
            case 0x64: setXYH(xyH()); this.tStates += 8; break;
            case 0x65: setXYH(xyL()); this.tStates += 8; break;
            case 0x67: setXYH(this.A); this.tStates += 8; break;
            case 0x68: setXYL(this.B); this.tStates += 8; break;
            case 0x69: setXYL(this.C); this.tStates += 8; break;
            case 0x6A: setXYL(this.D); this.tStates += 8; break;
            case 0x6B: setXYL(this.E); this.tStates += 8; break;
            case 0x6C: setXYL(xyH()); this.tStates += 8; break;
            case 0x6D: setXYL(xyL()); this.tStates += 8; break;
            case 0x6F: setXYL(this.A); this.tStates += 8; break;

            // LD (XY+d), r
            case 0x70: { const a = getAddr(getDisp()); this.wb(a, this.B); this.tStates += 19; break; }
            case 0x71: { const a = getAddr(getDisp()); this.wb(a, this.C); this.tStates += 19; break; }
            case 0x72: { const a = getAddr(getDisp()); this.wb(a, this.D); this.tStates += 19; break; }
            case 0x73: { const a = getAddr(getDisp()); this.wb(a, this.E); this.tStates += 19; break; }
            case 0x74: { const a = getAddr(getDisp()); this.wb(a, this.H); this.tStates += 19; break; }
            case 0x75: { const a = getAddr(getDisp()); this.wb(a, this.L); this.tStates += 19; break; }
            case 0x77: { const a = getAddr(getDisp()); this.wb(a, this.A); this.tStates += 19; break; }

            // ALU with (XY+d)
            case 0x86: { const a = getAddr(getDisp()); this.A = this.add8(this.A, this.rb(a), false); this.tStates += 19; break; }
            case 0x8E: { const a = getAddr(getDisp()); this.A = this.add8(this.A, this.rb(a), true); this.tStates += 19; break; }
            case 0x96: { const a = getAddr(getDisp()); this.A = this.sub8(this.A, this.rb(a), false); this.tStates += 19; break; }
            case 0x9E: { const a = getAddr(getDisp()); this.A = this.sub8(this.A, this.rb(a), true); this.tStates += 19; break; }
            case 0xA6: { const a = getAddr(getDisp()); this.A = this.and8(this.A, this.rb(a)); this.tStates += 19; break; }
            case 0xAE: { const a = getAddr(getDisp()); this.A = this.xor8(this.A, this.rb(a)); this.tStates += 19; break; }
            case 0xB6: { const a = getAddr(getDisp()); this.A = this.or8(this.A, this.rb(a)); this.tStates += 19; break; }
            case 0xBE: { const a = getAddr(getDisp()); this.cp8(this.A, this.rb(a)); this.tStates += 19; break; }

            // ALU with XYH/XYL
            case 0x84: this.A = this.add8(this.A, xyH(), false); this.tStates += 8; break;
            case 0x85: this.A = this.add8(this.A, xyL(), false); this.tStates += 8; break;
            case 0x8C: this.A = this.add8(this.A, xyH(), true); this.tStates += 8; break;
            case 0x8D: this.A = this.add8(this.A, xyL(), true); this.tStates += 8; break;
            case 0x94: this.A = this.sub8(this.A, xyH(), false); this.tStates += 8; break;
            case 0x95: this.A = this.sub8(this.A, xyL(), false); this.tStates += 8; break;
            case 0x9C: this.A = this.sub8(this.A, xyH(), true); this.tStates += 8; break;
            case 0x9D: this.A = this.sub8(this.A, xyL(), true); this.tStates += 8; break;
            case 0xA4: this.A = this.and8(this.A, xyH()); this.tStates += 8; break;
            case 0xA5: this.A = this.and8(this.A, xyL()); this.tStates += 8; break;
            case 0xAC: this.A = this.xor8(this.A, xyH()); this.tStates += 8; break;
            case 0xAD: this.A = this.xor8(this.A, xyL()); this.tStates += 8; break;
            case 0xB4: this.A = this.or8(this.A, xyH()); this.tStates += 8; break;
            case 0xB5: this.A = this.or8(this.A, xyL()); this.tStates += 8; break;
            case 0xBC: this.cp8(this.A, xyH()); this.tStates += 8; break;
            case 0xBD: this.cp8(this.A, xyL()); this.tStates += 8; break;

            // PUSH/POP XY
            case 0xE1: setXY(this.pop()); this.tStates += 14; break;
            case 0xE5: this.push(getXY()); this.tStates += 15; break;

            // EX (SP),XY
            case 0xE3: {
                const tmp = this.rw(this.SP);
                this.ww(this.SP, getXY());
                setXY(tmp);
                this.tStates += 23;
                break;
            }

            // JP (XY)
            case 0xE9: this.PC = getXY(); this.tStates += 8; break;

            case 0xCB: this.executeXYCB(useIX); break;

            default:
                // For unhandled DD/FD opcodes, treat as unprefixed
                this.PC = (this.PC - 1) & 0xFFFF;
                this.R = ((this.R - 1) & 0x7F) | (this.R & 0x80);
                this.executeMain(op);
                break;
        }
    }

    // Interrupt
    interrupt() {
        if (!this.IFF1) return false;
        if (this.eiDelay) return false; // EI was just executed, delay one instruction

        this.halted = false;
        this.IFF1 = false;
        this.IFF2 = false;
        this.R = ((this.R + 1) & 0x7F) | (this.R & 0x80);

        switch (this.IM) {
            case 0:
            case 1:
                this.push(this.PC);
                this.PC = 0x0038;
                this.tStates += 13;
                break;
            case 2:
                this.push(this.PC);
                const vector = (this.I << 8) | 0xFF;
                this.PC = this.rw(vector);
                this.tStates += 19;
                break;
        }
        return true;
    }

    // NMI
    nmi() {
        this.halted = false;
        this.IFF2 = this.IFF1;
        this.IFF1 = false;
        this.R = ((this.R + 1) & 0x7F) | (this.R & 0x80);
        this.push(this.PC);
        this.PC = 0x0066;
        this.tStates += 11;
    }

    // Execute one instruction, return T-states used
    step() {
        this.tStates = 0;

        if (this.halted) {
            this.tStates = 4;
            return 4;
        }

        // EI delay: clear AFTER executing the instruction following EI
        // (eiDelay was set by EI; on the next step we clear it but already blocked interrupt)
        const hadEiDelay = this.eiDelay;
        if (hadEiDelay) {
            this.eiDelay = false;
        }

        const op = this.fetch();
        this.executeMain(op);
        return this.tStates;
    }

    executeMain(op) {
        // Note: R is already incremented by fetch() in step() for the M1 cycle
        const x = (op >> 6) & 0x03;
        const y = (op >> 3) & 0x07;
        const z = op & 0x07;
        const p = (y >> 1) & 0x03;
        const q = y & 0x01;

        switch (op) {
            // NOP
            case 0x00: this.tStates += 4; break;

            // LD BC/DE/HL/SP, nn
            case 0x01: this.BC = this.fetchWord(); this.tStates += 10; break;
            case 0x11: this.DE = this.fetchWord(); this.tStates += 10; break;
            case 0x21: this.HL = this.fetchWord(); this.tStates += 10; break;
            case 0x31: this.SP = this.fetchWord(); this.tStates += 10; break;

            // LD (BC/DE),A / LD A,(BC/DE)
            case 0x02: this.wb(this.BC, this.A); this.tStates += 7; break;
            case 0x12: this.wb(this.DE, this.A); this.tStates += 7; break;
            case 0x0A: this.A = this.rb(this.BC); this.tStates += 7; break;
            case 0x1A: this.A = this.rb(this.DE); this.tStates += 7; break;

            // LD (nn),HL / LD HL,(nn)
            case 0x22: { const a = this.fetchWord(); this.ww(a, this.HL); this.tStates += 16; break; }
            case 0x2A: { const a = this.fetchWord(); this.HL = this.rw(a); this.tStates += 16; break; }

            // LD (nn),A / LD A,(nn)
            case 0x32: { const a = this.fetchWord(); this.wb(a, this.A); this.tStates += 13; break; }
            case 0x3A: { const a = this.fetchWord(); this.A = this.rb(a); this.tStates += 13; break; }

            // INC rr
            case 0x03: this.BC = (this.BC + 1) & 0xFFFF; this.tStates += 6; break;
            case 0x13: this.DE = (this.DE + 1) & 0xFFFF; this.tStates += 6; break;
            case 0x23: this.HL = (this.HL + 1) & 0xFFFF; this.tStates += 6; break;
            case 0x33: this.SP = (this.SP + 1) & 0xFFFF; this.tStates += 6; break;

            // DEC rr
            case 0x0B: this.BC = (this.BC - 1) & 0xFFFF; this.tStates += 6; break;
            case 0x1B: this.DE = (this.DE - 1) & 0xFFFF; this.tStates += 6; break;
            case 0x2B: this.HL = (this.HL - 1) & 0xFFFF; this.tStates += 6; break;
            case 0x3B: this.SP = (this.SP - 1) & 0xFFFF; this.tStates += 6; break;

            // INC r
            case 0x04: this.B = this.inc8(this.B); this.tStates += 4; break;
            case 0x0C: this.C = this.inc8(this.C); this.tStates += 4; break;
            case 0x14: this.D = this.inc8(this.D); this.tStates += 4; break;
            case 0x1C: this.E = this.inc8(this.E); this.tStates += 4; break;
            case 0x24: this.H = this.inc8(this.H); this.tStates += 4; break;
            case 0x2C: this.L = this.inc8(this.L); this.tStates += 4; break;
            case 0x34: { const hl = this.HL; this.wb(hl, this.inc8(this.rb(hl))); this.tStates += 11; break; }
            case 0x3C: this.A = this.inc8(this.A); this.tStates += 4; break;

            // DEC r
            case 0x05: this.B = this.dec8(this.B); this.tStates += 4; break;
            case 0x0D: this.C = this.dec8(this.C); this.tStates += 4; break;
            case 0x15: this.D = this.dec8(this.D); this.tStates += 4; break;
            case 0x1D: this.E = this.dec8(this.E); this.tStates += 4; break;
            case 0x25: this.H = this.dec8(this.H); this.tStates += 4; break;
            case 0x2D: this.L = this.dec8(this.L); this.tStates += 4; break;
            case 0x35: { const hl = this.HL; this.wb(hl, this.dec8(this.rb(hl))); this.tStates += 11; break; }
            case 0x3D: this.A = this.dec8(this.A); this.tStates += 4; break;

            // LD r, n
            case 0x06: this.B = this.fetch(); this.tStates += 7; break;
            case 0x0E: this.C = this.fetch(); this.tStates += 7; break;
            case 0x16: this.D = this.fetch(); this.tStates += 7; break;
            case 0x1E: this.E = this.fetch(); this.tStates += 7; break;
            case 0x26: this.H = this.fetch(); this.tStates += 7; break;
            case 0x2E: this.L = this.fetch(); this.tStates += 7; break;
            case 0x36: { const hl = this.HL; this.wb(hl, this.fetch()); this.tStates += 10; break; }
            case 0x3E: this.A = this.fetch(); this.tStates += 7; break;

            // Accumulator ops
            case 0x07: this.rlca(); this.tStates += 4; break;
            case 0x0F: this.rrca(); this.tStates += 4; break;
            case 0x17: this.rla(); this.tStates += 4; break;
            case 0x1F: this.rra(); this.tStates += 4; break;
            case 0x27: this.daa(); this.tStates += 4; break;
            case 0x2F: this.cpl(); this.tStates += 4; break;
            case 0x37: this.scf(); this.tStates += 4; break;
            case 0x3F: this.ccf(); this.tStates += 4; break;

            // ADD HL, rr
            case 0x09: this.HL = this.add16(this.HL, this.BC); this.tStates += 11; break;
            case 0x19: this.HL = this.add16(this.HL, this.DE); this.tStates += 11; break;
            case 0x29: this.HL = this.add16(this.HL, this.HL); this.tStates += 11; break;
            case 0x39: this.HL = this.add16(this.HL, this.SP); this.tStates += 11; break;

            // DJNZ
            case 0x10: {
                const e = this.fetch();
                this.B = (this.B - 1) & 0xFF;
                if (this.B !== 0) {
                    this.PC = (this.PC + this.signed(e)) & 0xFFFF;
                    this.tStates += 13;
                } else {
                    this.tStates += 8;
                }
                break;
            }

            // JR
            case 0x18: { const e = this.fetch(); this.PC = (this.PC + this.signed(e)) & 0xFFFF; this.tStates += 12; break; }

            // JR cc
            case 0x20: { const e = this.fetch(); if (!this.flagZ()) { this.PC = (this.PC + this.signed(e)) & 0xFFFF; this.tStates += 12; } else this.tStates += 7; break; }
            case 0x28: { const e = this.fetch(); if (this.flagZ()) { this.PC = (this.PC + this.signed(e)) & 0xFFFF; this.tStates += 12; } else this.tStates += 7; break; }
            case 0x30: { const e = this.fetch(); if (!this.flagC()) { this.PC = (this.PC + this.signed(e)) & 0xFFFF; this.tStates += 12; } else this.tStates += 7; break; }
            case 0x38: { const e = this.fetch(); if (this.flagC()) { this.PC = (this.PC + this.signed(e)) & 0xFFFF; this.tStates += 12; } else this.tStates += 7; break; }

            // EX AF,AF'
            case 0x08: {
                const tmpA = this.A; const tmpF = this.F;
                this.A = this.A_; this.F = this.F_;
                this.A_ = tmpA; this.F_ = tmpF;
                this.tStates += 4;
                break;
            }

            // HALT
            case 0x76: this.halted = true; this.tStates += 4; break;

            // LD r,r (0x40-0x7F except 0x76)
            case 0x40: this.B = this.B; this.tStates += 4; break;
            case 0x41: this.B = this.C; this.tStates += 4; break;
            case 0x42: this.B = this.D; this.tStates += 4; break;
            case 0x43: this.B = this.E; this.tStates += 4; break;
            case 0x44: this.B = this.H; this.tStates += 4; break;
            case 0x45: this.B = this.L; this.tStates += 4; break;
            case 0x46: this.B = this.rb(this.HL); this.tStates += 7; break;
            case 0x47: this.B = this.A; this.tStates += 4; break;
            case 0x48: this.C = this.B; this.tStates += 4; break;
            case 0x49: this.C = this.C; this.tStates += 4; break;
            case 0x4A: this.C = this.D; this.tStates += 4; break;
            case 0x4B: this.C = this.E; this.tStates += 4; break;
            case 0x4C: this.C = this.H; this.tStates += 4; break;
            case 0x4D: this.C = this.L; this.tStates += 4; break;
            case 0x4E: this.C = this.rb(this.HL); this.tStates += 7; break;
            case 0x4F: this.C = this.A; this.tStates += 4; break;
            case 0x50: this.D = this.B; this.tStates += 4; break;
            case 0x51: this.D = this.C; this.tStates += 4; break;
            case 0x52: this.D = this.D; this.tStates += 4; break;
            case 0x53: this.D = this.E; this.tStates += 4; break;
            case 0x54: this.D = this.H; this.tStates += 4; break;
            case 0x55: this.D = this.L; this.tStates += 4; break;
            case 0x56: this.D = this.rb(this.HL); this.tStates += 7; break;
            case 0x57: this.D = this.A; this.tStates += 4; break;
            case 0x58: this.E = this.B; this.tStates += 4; break;
            case 0x59: this.E = this.C; this.tStates += 4; break;
            case 0x5A: this.E = this.D; this.tStates += 4; break;
            case 0x5B: this.E = this.E; this.tStates += 4; break;
            case 0x5C: this.E = this.H; this.tStates += 4; break;
            case 0x5D: this.E = this.L; this.tStates += 4; break;
            case 0x5E: this.E = this.rb(this.HL); this.tStates += 7; break;
            case 0x5F: this.E = this.A; this.tStates += 4; break;
            case 0x60: this.H = this.B; this.tStates += 4; break;
            case 0x61: this.H = this.C; this.tStates += 4; break;
            case 0x62: this.H = this.D; this.tStates += 4; break;
            case 0x63: this.H = this.E; this.tStates += 4; break;
            case 0x64: this.H = this.H; this.tStates += 4; break;
            case 0x65: this.H = this.L; this.tStates += 4; break;
            case 0x66: this.H = this.rb(this.HL); this.tStates += 7; break;
            case 0x67: this.H = this.A; this.tStates += 4; break;
            case 0x68: this.L = this.B; this.tStates += 4; break;
            case 0x69: this.L = this.C; this.tStates += 4; break;
            case 0x6A: this.L = this.D; this.tStates += 4; break;
            case 0x6B: this.L = this.E; this.tStates += 4; break;
            case 0x6C: this.L = this.H; this.tStates += 4; break;
            case 0x6D: this.L = this.L; this.tStates += 4; break;
            case 0x6E: this.L = this.rb(this.HL); this.tStates += 7; break;
            case 0x6F: this.L = this.A; this.tStates += 4; break;
            case 0x70: this.wb(this.HL, this.B); this.tStates += 7; break;
            case 0x71: this.wb(this.HL, this.C); this.tStates += 7; break;
            case 0x72: this.wb(this.HL, this.D); this.tStates += 7; break;
            case 0x73: this.wb(this.HL, this.E); this.tStates += 7; break;
            case 0x74: this.wb(this.HL, this.H); this.tStates += 7; break;
            case 0x75: this.wb(this.HL, this.L); this.tStates += 7; break;
            case 0x77: this.wb(this.HL, this.A); this.tStates += 7; break;
            case 0x78: this.A = this.B; this.tStates += 4; break;
            case 0x79: this.A = this.C; this.tStates += 4; break;
            case 0x7A: this.A = this.D; this.tStates += 4; break;
            case 0x7B: this.A = this.E; this.tStates += 4; break;
            case 0x7C: this.A = this.H; this.tStates += 4; break;
            case 0x7D: this.A = this.L; this.tStates += 4; break;
            case 0x7E: this.A = this.rb(this.HL); this.tStates += 7; break;
            case 0x7F: this.A = this.A; this.tStates += 4; break;

            // ADD A,r
            case 0x80: this.A = this.add8(this.A, this.B, false); this.tStates += 4; break;
            case 0x81: this.A = this.add8(this.A, this.C, false); this.tStates += 4; break;
            case 0x82: this.A = this.add8(this.A, this.D, false); this.tStates += 4; break;
            case 0x83: this.A = this.add8(this.A, this.E, false); this.tStates += 4; break;
            case 0x84: this.A = this.add8(this.A, this.H, false); this.tStates += 4; break;
            case 0x85: this.A = this.add8(this.A, this.L, false); this.tStates += 4; break;
            case 0x86: this.A = this.add8(this.A, this.rb(this.HL), false); this.tStates += 7; break;
            case 0x87: this.A = this.add8(this.A, this.A, false); this.tStates += 4; break;

            // ADC A,r
            case 0x88: this.A = this.add8(this.A, this.B, this.flagC()); this.tStates += 4; break;
            case 0x89: this.A = this.add8(this.A, this.C, this.flagC()); this.tStates += 4; break;
            case 0x8A: this.A = this.add8(this.A, this.D, this.flagC()); this.tStates += 4; break;
            case 0x8B: this.A = this.add8(this.A, this.E, this.flagC()); this.tStates += 4; break;
            case 0x8C: this.A = this.add8(this.A, this.H, this.flagC()); this.tStates += 4; break;
            case 0x8D: this.A = this.add8(this.A, this.L, this.flagC()); this.tStates += 4; break;
            case 0x8E: this.A = this.add8(this.A, this.rb(this.HL), this.flagC()); this.tStates += 7; break;
            case 0x8F: this.A = this.add8(this.A, this.A, this.flagC()); this.tStates += 4; break;

            // SUB r
            case 0x90: this.A = this.sub8(this.A, this.B, false); this.tStates += 4; break;
            case 0x91: this.A = this.sub8(this.A, this.C, false); this.tStates += 4; break;
            case 0x92: this.A = this.sub8(this.A, this.D, false); this.tStates += 4; break;
            case 0x93: this.A = this.sub8(this.A, this.E, false); this.tStates += 4; break;
            case 0x94: this.A = this.sub8(this.A, this.H, false); this.tStates += 4; break;
            case 0x95: this.A = this.sub8(this.A, this.L, false); this.tStates += 4; break;
            case 0x96: this.A = this.sub8(this.A, this.rb(this.HL), false); this.tStates += 7; break;
            case 0x97: this.A = this.sub8(this.A, this.A, false); this.tStates += 4; break;

            // SBC A,r
            case 0x98: this.A = this.sub8(this.A, this.B, this.flagC()); this.tStates += 4; break;
            case 0x99: this.A = this.sub8(this.A, this.C, this.flagC()); this.tStates += 4; break;
            case 0x9A: this.A = this.sub8(this.A, this.D, this.flagC()); this.tStates += 4; break;
            case 0x9B: this.A = this.sub8(this.A, this.E, this.flagC()); this.tStates += 4; break;
            case 0x9C: this.A = this.sub8(this.A, this.H, this.flagC()); this.tStates += 4; break;
            case 0x9D: this.A = this.sub8(this.A, this.L, this.flagC()); this.tStates += 4; break;
            case 0x9E: this.A = this.sub8(this.A, this.rb(this.HL), this.flagC()); this.tStates += 7; break;
            case 0x9F: this.A = this.sub8(this.A, this.A, this.flagC()); this.tStates += 4; break;

            // AND r
            case 0xA0: this.A = this.and8(this.A, this.B); this.tStates += 4; break;
            case 0xA1: this.A = this.and8(this.A, this.C); this.tStates += 4; break;
            case 0xA2: this.A = this.and8(this.A, this.D); this.tStates += 4; break;
            case 0xA3: this.A = this.and8(this.A, this.E); this.tStates += 4; break;
            case 0xA4: this.A = this.and8(this.A, this.H); this.tStates += 4; break;
            case 0xA5: this.A = this.and8(this.A, this.L); this.tStates += 4; break;
            case 0xA6: this.A = this.and8(this.A, this.rb(this.HL)); this.tStates += 7; break;
            case 0xA7: this.A = this.and8(this.A, this.A); this.tStates += 4; break;

            // XOR r
            case 0xA8: this.A = this.xor8(this.A, this.B); this.tStates += 4; break;
            case 0xA9: this.A = this.xor8(this.A, this.C); this.tStates += 4; break;
            case 0xAA: this.A = this.xor8(this.A, this.D); this.tStates += 4; break;
            case 0xAB: this.A = this.xor8(this.A, this.E); this.tStates += 4; break;
            case 0xAC: this.A = this.xor8(this.A, this.H); this.tStates += 4; break;
            case 0xAD: this.A = this.xor8(this.A, this.L); this.tStates += 4; break;
            case 0xAE: this.A = this.xor8(this.A, this.rb(this.HL)); this.tStates += 7; break;
            case 0xAF: this.A = this.xor8(this.A, this.A); this.tStates += 4; break;

            // OR r
            case 0xB0: this.A = this.or8(this.A, this.B); this.tStates += 4; break;
            case 0xB1: this.A = this.or8(this.A, this.C); this.tStates += 4; break;
            case 0xB2: this.A = this.or8(this.A, this.D); this.tStates += 4; break;
            case 0xB3: this.A = this.or8(this.A, this.E); this.tStates += 4; break;
            case 0xB4: this.A = this.or8(this.A, this.H); this.tStates += 4; break;
            case 0xB5: this.A = this.or8(this.A, this.L); this.tStates += 4; break;
            case 0xB6: this.A = this.or8(this.A, this.rb(this.HL)); this.tStates += 7; break;
            case 0xB7: this.A = this.or8(this.A, this.A); this.tStates += 4; break;

            // CP r
            case 0xB8: this.cp8(this.A, this.B); this.tStates += 4; break;
            case 0xB9: this.cp8(this.A, this.C); this.tStates += 4; break;
            case 0xBA: this.cp8(this.A, this.D); this.tStates += 4; break;
            case 0xBB: this.cp8(this.A, this.E); this.tStates += 4; break;
            case 0xBC: this.cp8(this.A, this.H); this.tStates += 4; break;
            case 0xBD: this.cp8(this.A, this.L); this.tStates += 4; break;
            case 0xBE: this.cp8(this.A, this.rb(this.HL)); this.tStates += 7; break;
            case 0xBF: this.cp8(this.A, this.A); this.tStates += 4; break;

            // Immediate ALU
            case 0xC6: this.A = this.add8(this.A, this.fetch(), false); this.tStates += 7; break;
            case 0xCE: this.A = this.add8(this.A, this.fetch(), this.flagC()); this.tStates += 7; break;
            case 0xD6: this.A = this.sub8(this.A, this.fetch(), false); this.tStates += 7; break;
            case 0xDE: this.A = this.sub8(this.A, this.fetch(), this.flagC()); this.tStates += 7; break;
            case 0xE6: this.A = this.and8(this.A, this.fetch()); this.tStates += 7; break;
            case 0xEE: this.A = this.xor8(this.A, this.fetch()); this.tStates += 7; break;
            case 0xF6: this.A = this.or8(this.A, this.fetch()); this.tStates += 7; break;
            case 0xFE: this.cp8(this.A, this.fetch()); this.tStates += 7; break;

            // RET cc
            case 0xC0: if (!this.flagZ()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xC8: if (this.flagZ()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xD0: if (!this.flagC()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xD8: if (this.flagC()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xE0: if (!this.flagPV()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xE8: if (this.flagPV()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xF0: if (!this.flagS()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;
            case 0xF8: if (this.flagS()) { this.PC = this.pop(); this.tStates += 11; } else this.tStates += 5; break;

            // RET
            case 0xC9: this.PC = this.pop(); this.tStates += 10; break;

            // CALL cc, nn
            case 0xC4: { const a = this.fetchWord(); if (!this.flagZ()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xCC: { const a = this.fetchWord(); if (this.flagZ()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xD4: { const a = this.fetchWord(); if (!this.flagC()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xDC: { const a = this.fetchWord(); if (this.flagC()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xE4: { const a = this.fetchWord(); if (!this.flagPV()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xEC: { const a = this.fetchWord(); if (this.flagPV()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xF4: { const a = this.fetchWord(); if (!this.flagS()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }
            case 0xFC: { const a = this.fetchWord(); if (this.flagS()) { this.push(this.PC); this.PC = a; this.tStates += 17; } else this.tStates += 10; break; }

            // CALL nn
            case 0xCD: { const a = this.fetchWord(); this.push(this.PC); this.PC = a; this.tStates += 17; break; }

            // JP cc, nn
            case 0xC2: { const a = this.fetchWord(); if (!this.flagZ()) this.PC = a; this.tStates += 10; break; }
            case 0xCA: { const a = this.fetchWord(); if (this.flagZ()) this.PC = a; this.tStates += 10; break; }
            case 0xD2: { const a = this.fetchWord(); if (!this.flagC()) this.PC = a; this.tStates += 10; break; }
            case 0xDA: { const a = this.fetchWord(); if (this.flagC()) this.PC = a; this.tStates += 10; break; }
            case 0xE2: { const a = this.fetchWord(); if (!this.flagPV()) this.PC = a; this.tStates += 10; break; }
            case 0xEA: { const a = this.fetchWord(); if (this.flagPV()) this.PC = a; this.tStates += 10; break; }
            case 0xF2: { const a = this.fetchWord(); if (!this.flagS()) this.PC = a; this.tStates += 10; break; }
            case 0xFA: { const a = this.fetchWord(); if (this.flagS()) this.PC = a; this.tStates += 10; break; }

            // JP nn
            case 0xC3: this.PC = this.fetchWord(); this.tStates += 10; break;

            // JP (HL)
            case 0xE9: this.PC = this.HL; this.tStates += 4; break;

            // PUSH/POP
            case 0xC1: this.BC = this.pop(); this.tStates += 10; break;
            case 0xD1: this.DE = this.pop(); this.tStates += 10; break;
            case 0xE1: this.HL = this.pop(); this.tStates += 10; break;
            case 0xF1: this.AF = this.pop(); this.tStates += 10; break;
            case 0xC5: this.push(this.BC); this.tStates += 11; break;
            case 0xD5: this.push(this.DE); this.tStates += 11; break;
            case 0xE5: this.push(this.HL); this.tStates += 11; break;
            case 0xF5: this.push(this.AF); this.tStates += 11; break;

            // RST
            case 0xC7: this.push(this.PC); this.PC = 0x00; this.tStates += 11; break;
            case 0xCF: this.push(this.PC); this.PC = 0x08; this.tStates += 11; break;
            case 0xD7: this.push(this.PC); this.PC = 0x10; this.tStates += 11; break;
            case 0xDF: this.push(this.PC); this.PC = 0x18; this.tStates += 11; break;
            case 0xE7: this.push(this.PC); this.PC = 0x20; this.tStates += 11; break;
            case 0xEF: this.push(this.PC); this.PC = 0x28; this.tStates += 11; break;
            case 0xF7: this.push(this.PC); this.PC = 0x30; this.tStates += 11; break;
            case 0xFF: this.push(this.PC); this.PC = 0x38; this.tStates += 11; break;

            // IN A,(n)
            case 0xDB: { const n = this.fetch(); this.A = this.inPort((this.A << 8) | n); this.tStates += 11; break; }

            // OUT (n),A
            case 0xD3: { const n = this.fetch(); this.outPort((this.A << 8) | n, this.A); this.tStates += 11; break; }

            // EX DE,HL
            case 0xEB: {
                const tmpD = this.D; const tmpE = this.E;
                this.D = this.H; this.E = this.L;
                this.H = tmpD; this.L = tmpE;
                this.tStates += 4;
                break;
            }

            // EX (SP),HL
            case 0xE3: {
                const lo = this.rb(this.SP);
                const hi = this.rb((this.SP + 1) & 0xFFFF);
                this.wb(this.SP, this.L);
                this.wb((this.SP + 1) & 0xFFFF, this.H);
                this.L = lo; this.H = hi;
                this.tStates += 19;
                break;
            }

            // EXX
            case 0xD9: {
                let tmp;
                tmp = this.B; this.B = this.B_; this.B_ = tmp;
                tmp = this.C; this.C = this.C_; this.C_ = tmp;
                tmp = this.D; this.D = this.D_; this.D_ = tmp;
                tmp = this.E; this.E = this.E_; this.E_ = tmp;
                tmp = this.H; this.H = this.H_; this.H_ = tmp;
                tmp = this.L; this.L = this.L_; this.L_ = tmp;
                this.tStates += 4;
                break;
            }

            // DI / EI
            case 0xF3: this.IFF1 = false; this.IFF2 = false; this.tStates += 4; break;
            case 0xFB: this.IFF1 = true; this.IFF2 = true; this.eiDelay = true; this.tStates += 4; break;

            // LD SP,HL
            case 0xF9: this.SP = this.HL; this.tStates += 6; break;

            // Prefixes
            case 0xCB: this.executeCB(); break;
            case 0xDD: this.executeXY(true); break;
            case 0xED: this.executeED(); break;
            case 0xFD: this.executeXY(false); break;

            default:
                this.tStates += 4;
                break;
        }
    }
}
