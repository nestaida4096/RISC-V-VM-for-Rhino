/*
 * RISC-V RV32I interpreter for Rhino-compatible JavaScript (ES5).
 *
 * No Java interop, modules, Node.js APIs, or external dependencies.
 * Memory is a byte-addressed little-endian RAM region.
 * UART TX is a minimal memory-mapped output device.
 */
(function (root) {
    "use strict";

    function RV32VM(options) {
        options = options || {};
        this.ramBase = (options.ramBase === undefined ? 0x80000000 : options.ramBase) >>> 0;
        this.ramSize = options.ramSize || (128 * 1024 * 1024);
        this.ramPageSize = 4096;
        this.ramPages = {};
        this.regs = new Array(32);
        this.pc = this.ramBase;
        this.halted = false;
        this.exitCode = 0;
        this.steps = 0;
        this.output = "";
        this.uartBase = (options.uartBase === undefined ? 0x10000000 : options.uartBase) >>> 0;
        this.onOutput = options.onOutput || null;
        var i;
        for (i = 0; i < 32; i++) this.regs[i] = 0;
    }

    RV32VM.prototype._ramIndex = function (address, width) {
        var a = address >>> 0;
        var offset;
        if (a < this.ramBase) throw new Error("RAM access below base: 0x" + a.toString(16));
        offset = a - this.ramBase;
        if (offset < 0 || offset + width > this.ramSize) {
            throw new Error("RAM access out of range: 0x" + a.toString(16));
        }
        return offset;
    };

    RV32VM.prototype._readRamByte = function (offset) {
        var pageNumber = Math.floor(offset / this.ramPageSize);
        var page = this.ramPages[pageNumber];
        return page ? page[offset & (this.ramPageSize - 1)] : 0;
    };

    RV32VM.prototype._writeRamByte = function (offset, value) {
        var pageNumber = Math.floor(offset / this.ramPageSize);
        var page = this.ramPages[pageNumber];
        var i;
        if (!page) {
            page = new Array(this.ramPageSize);
            for (i = 0; i < this.ramPageSize; i++) page[i] = 0;
            this.ramPages[pageNumber] = page;
        }
        page[offset & (this.ramPageSize - 1)] = value & 255;
    };

    RV32VM.prototype.load8 = function (address) {
        var a = address >>> 0;
        if (a >= this.uartBase && a < this.uartBase + 8) return 0;
        return this._readRamByte(this._ramIndex(a, 1));
    };

    RV32VM.prototype.load16 = function (address) {
        var i = this._ramIndex(address, 2);
        return (this._readRamByte(i) | (this._readRamByte(i + 1) << 8)) & 65535;
    };

    RV32VM.prototype.load32 = function (address) {
        var i = this._ramIndex(address, 4);
        return (this._readRamByte(i) | (this._readRamByte(i + 1) << 8) |
            (this._readRamByte(i + 2) << 16) | (this._readRamByte(i + 3) << 24)) | 0;
    };

    RV32VM.prototype.store8 = function (address, value) {
        var a = address >>> 0;
        if (a >= this.uartBase && a < this.uartBase + 8) {
            if (a === this.uartBase) {
                var ch = String.fromCharCode(value & 255);
                this.output += ch;
                if (this.onOutput) this.onOutput(ch);
            }
            return;
        }
        this._writeRamByte(this._ramIndex(a, 1), value);
    };

    RV32VM.prototype.store16 = function (address, value) {
        var i = this._ramIndex(address, 2);
        this._writeRamByte(i, value);
        this._writeRamByte(i + 1, value >>> 8);
    };

    RV32VM.prototype.store32 = function (address, value) {
        var i = this._ramIndex(address, 4);
        this._writeRamByte(i, value);
        this._writeRamByte(i + 1, value >>> 8);
        this._writeRamByte(i + 2, value >>> 16);
        this._writeRamByte(i + 3, value >>> 24);
    };

    RV32VM.prototype.loadProgram = function (words, address) {
        var base = (address === undefined ? this.ramBase : address) >>> 0;
        var i;
        for (i = 0; i < words.length; i++) this.store32((base + i * 4) >>> 0, words[i] >>> 0);
        this.pc = base;
    };

    RV32VM.prototype._sign = function (value, bits) {
        var shift = 32 - bits;
        return (value << shift) >> shift;
    };

    RV32VM.prototype._write = function (rd, value) {
        if (rd !== 0) this.regs[rd] = value | 0;
        this.regs[0] = 0;
    };

    RV32VM.prototype.step = function () {
        if (this.halted) return false;

        var pc = this.pc >>> 0;
        var ins;
        if (this._prefetchedInstruction !== undefined) {
            ins = this._prefetchedInstruction >>> 0;
            this._prefetchedInstruction = undefined;
        } else {
            ins = (this.fetch32 ? this.fetch32(pc) : this.load32(pc)) >>> 0;
        }
        var opcode = ins & 127;
        var rd = (ins >>> 7) & 31;
        var funct3 = (ins >>> 12) & 7;
        var rs1 = (ins >>> 15) & 31;
        var rs2 = (ins >>> 20) & 31;
        var funct7 = (ins >>> 25) & 127;
        var a = this.regs[rs1] | 0;
        var b = this.regs[rs2] | 0;
        var oldRdValue = this.regs[rd] | 0;
        var immI = this._sign(ins >>> 20, 12);
        var immS = this._sign(((ins >>> 25) << 5) | ((ins >>> 7) & 31), 12);
        var immB = this._sign(((ins >>> 31) << 12) |
            (((ins >>> 7) & 1) << 11) |
            (((ins >>> 25) & 63) << 5) |
            (((ins >>> 8) & 15) << 1), 13);
        var immU = ins & 0xfffff000;
        var immJ = this._sign(((ins >>> 31) << 20) |
            (((ins >>> 12) & 255) << 12) |
            (((ins >>> 20) & 1) << 11) |
            (((ins >>> 21) & 1023) << 1), 21);
        var next = (pc + 4) >>> 0;
        var address;
        var value;
        var take;

        switch (opcode) {
        case 0x37: // LUI
            this._write(rd, immU);
            break;
        case 0x17: // AUIPC
            this._write(rd, (pc + immU) | 0);
            break;
        case 0x6f: // JAL
            this._write(rd, next | 0);
            next = (pc + immJ) >>> 0;
            break;
        case 0x67: // JALR
            if (funct3 !== 0) throw new Error("Illegal JALR funct3 at 0x" + pc.toString(16));
            this._write(rd, next | 0);
            next = ((a + immI) & 0xfffffffe) >>> 0;
            break;
        case 0x63: // Branches
            take = false;
            if (funct3 === 0) take = a === b;                         // BEQ
            else if (funct3 === 1) take = a !== b;                    // BNE
            else if (funct3 === 4) take = a < b;                      // BLT
            else if (funct3 === 5) take = a >= b;                     // BGE
            else if (funct3 === 6) take = (a >>> 0) < (b >>> 0);      // BLTU
            else if (funct3 === 7) take = (a >>> 0) >= (b >>> 0);     // BGEU
            else throw new Error("Illegal branch funct3 at 0x" + pc.toString(16));
            if (take) next = (pc + immB) >>> 0;
            break;
        case 0x03: // Loads
            address = (a + immI) >>> 0;
            if (funct3 === 0) value = this._sign(this.load8(address), 8);       // LB
            else if (funct3 === 1) value = this._sign(this.load16(address), 16);// LH
            else if (funct3 === 2) value = this.load32(address);                // LW
            else if (funct3 === 4) value = this.load8(address);                 // LBU
            else if (funct3 === 5) value = this.load16(address);                // LHU
            else throw new Error("Illegal load funct3 at 0x" + pc.toString(16));
            this._write(rd, value);
            break;
        case 0x23: // Stores
            address = (a + immS) >>> 0;
            if (funct3 === 0) this.store8(address, b);       // SB
            else if (funct3 === 1) this.store16(address, b);// SH
            else if (funct3 === 2) this.store32(address, b);// SW
            else throw new Error("Illegal store funct3 at 0x" + pc.toString(16));
            break;
        case 0x13: // Immediate ALU
            if (funct3 === 0) value = a + immI;                         // ADDI
            else if (funct3 === 2) value = a < immI ? 1 : 0;             // SLTI
            else if (funct3 === 3) value = (a >>> 0) < (immI >>> 0) ? 1 : 0; // SLTIU
            else if (funct3 === 4) value = a ^ immI;                     // XORI
            else if (funct3 === 6) value = a | immI;                     // ORI
            else if (funct3 === 7) value = a & immI;                     // ANDI
            else if (funct3 === 1 && funct7 === 0) value = a << (rs2 & 31); // SLLI
            else if (funct3 === 5 && funct7 === 0) value = a >>> (rs2 & 31);// SRLI
            else if (funct3 === 5 && funct7 === 32) value = a >> (rs2 & 31);// SRAI
            else throw new Error("Illegal immediate ALU instruction at 0x" + pc.toString(16));
            this._write(rd, value);
            break;
        case 0x33: // Register ALU
            if (funct3 === 0 && funct7 === 0) value = a + b;             // ADD
            else if (funct3 === 0 && funct7 === 32) value = a - b;       // SUB
            else if (funct3 === 1 && funct7 === 0) value = a << (b & 31);// SLL
            else if (funct3 === 2 && funct7 === 0) value = a < b ? 1 : 0;// SLT
            else if (funct3 === 3 && funct7 === 0) value = (a >>> 0) < (b >>> 0) ? 1 : 0;// SLTU
            else if (funct3 === 4 && funct7 === 0) value = a ^ b;        // XOR
            else if (funct3 === 5 && funct7 === 0) value = a >>> (b & 31);// SRL
            else if (funct3 === 5 && funct7 === 32) value = a >> (b & 31);// SRA
            else if (funct3 === 6 && funct7 === 0) value = a | b;        // OR
            else if (funct3 === 7 && funct7 === 0) value = a & b;        // AND
            else throw new Error("Illegal register ALU instruction at 0x" + pc.toString(16));
            this._write(rd, value);
            break;
        case 0x0f: // FENCE / FENCE.I
            if (funct3 === 0) {
                if (rd !== 0 || rs1 !== 0) throw new Error("Illegal FENCE encoding at 0x" + pc.toString(16));
            } else if (funct3 === 1) {
                if (rd !== 0 || rs1 !== 0 || (ins >>> 20) !== 0) {
                    throw new Error("Illegal FENCE.I encoding at 0x" + pc.toString(16));
                }
            } else throw new Error("Illegal FENCE funct3 at 0x" + pc.toString(16));
            break;
        case 0x73: // SYSTEM
            if (ins === 0x00100073) { // EBREAK: stop the current test program.
                this.halted = true;
            } else {
                throw new Error("SYSTEM/CSR instruction not implemented at 0x" + pc.toString(16));
            }
            break;
        default:
            throw new Error("Unsupported opcode 0x" + opcode.toString(16) + " at 0x" + pc.toString(16));
        }

        if (next & 3) {
            if (opcode === 0x6f || opcode === 0x67) this.regs[rd] = oldRdValue;
            this.regs[0] = 0;
            var misalignedTarget = new Error("Instruction address misaligned at 0x" + next.toString(16));
            misalignedTarget.rv32MisalignedFault = 0;
            misalignedTarget.rv32FaultAddress = next >>> 0;
            throw misalignedTarget;
        }
        this.pc = next;
        this.steps++;
        return !this.halted;
    };

    RV32VM.prototype.run = function (maxSteps) {
        var limit = maxSteps || 100000;
        var count = 0;
        while (!this.halted && count < limit) {
            this.step();
            count++;
        }
        return {
            halted: this.halted,
            steps: count,
            pc: this.pc >>> 0,
            output: this.output
        };
    };

    root.RV32VM = RV32VM;
}(this));
