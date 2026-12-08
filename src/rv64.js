/*
 * Minimal RV64I interpreter core, Rhino-compatible ES5.
 *
 * Registers, PC, and physical addresses use RV64Word {hi, lo} pairs. Physical RAM is sparse,
 * byte-addressed and little-endian; configured RAM may reside above the 4-GiB boundary.
 * Load after rv64-word.js. Privileged execution and MMU are separate stages.
 */
(function (root) {
    "use strict";

    var W;
    function sign(value, bits) {
        var shift = 32 - bits;
        return (value << shift) >> shift;
    }
    function immI(ins) { return W.fromSigned32(sign(ins >>> 20, 12)); }
    function immS(ins) {
        return W.fromSigned32(sign(((ins >>> 25) << 5) | ((ins >>> 7) & 31), 12));
    }
    function immB(ins) {
        return W.fromSigned32(sign(((ins >>> 31) << 12) |
            (((ins >>> 7) & 1) << 11) | (((ins >>> 25) & 63) << 5) |
            (((ins >>> 8) & 15) << 1), 13));
    }
    function immU(ins) { return W.fromSigned32(ins & 0xfffff000); }
    function immJ(ins) {
        return W.fromSigned32(sign(((ins >>> 31) << 20) |
            (((ins >>> 12) & 255) << 12) | (((ins >>> 20) & 1) << 11) |
            (((ins >>> 21) & 1023) << 1), 21));
    }
    function sext32(value) { return W.fromSigned32(value | 0); }

    function bits(value, low, width) {
        return (value >>> low) & ((1 << width) - 1);
    }
    function sx(value, width) {
        var shift = 32 - width;
        return (value << shift) >> shift;
    }
    function encI(op, rd, f3, rs1, imm) {
        return (((imm & 4095) << 20) | (rs1 << 15) | (f3 << 12) |
            (rd << 7) | op) | 0;
    }
    function encR(op, rd, f3, rs1, rs2, f7) {
        return ((f7 << 25) | (rs2 << 20) | (rs1 << 15) |
            (f3 << 12) | (rd << 7) | op) | 0;
    }
    function encS(op, f3, rs1, rs2, imm) {
        return (((imm >>> 5) << 25) | (rs2 << 20) | (rs1 << 15) |
            (f3 << 12) | ((imm & 31) << 7) | op) | 0;
    }
    function encB(op, f3, rs1, rs2, imm) {
        return (((imm >>> 12 & 1) << 31) | ((imm >>> 5 & 63) << 25) |
            (rs2 << 20) | (rs1 << 15) | (f3 << 12) |
            ((imm >>> 1 & 15) << 8) | ((imm >>> 11 & 1) << 7) | op) | 0;
    }
    function encU(op, rd, imm) {
        return (imm & 0xfffff000) | (rd << 7) | op;
    }
    function encJ(op, rd, imm) {
        return (((imm >>> 20 & 1) << 31) | ((imm >>> 1 & 1023) << 21) |
            ((imm >>> 11 & 1) << 20) | ((imm >>> 12 & 255) << 12) |
            (rd << 7) | op) | 0;
    }
    function decompressC(c) {
        var q = c & 3, f3 = c >>> 13, rd = bits(c, 7, 5);
        var rs2 = bits(c, 2, 5), rp1 = 8 + bits(c, 7, 3);
        var rp2 = 8 + bits(c, 2, 3), imm, f2, shamt;
        if (q === 0) {
            if (f3 === 0) {
                imm = (bits(c, 11, 2) << 4) | (bits(c, 7, 4) << 6) |
                    (bits(c, 6, 1) << 2) | (bits(c, 5, 1) << 3);
                return imm ? encI(0x13, 8 + bits(c, 2, 3), 0, 2, imm) : null;
            }
            if (f3 === 2 || f3 === 3) {
                imm = (bits(c, 10, 3) << 3) |
                    (f3 === 2 ?
                        ((bits(c, 6, 1) << 2) | (bits(c, 5, 1) << 6)) :
                        ((bits(c, 6, 1) << 7) | (bits(c, 5, 1) << 6)));
                return encI(0x03, rp2, f3, rp1, imm);
            }
            if (f3 === 6 || f3 === 7) {
                imm = (bits(c, 10, 3) << 3) |
                    (f3 === 6 ?
                        ((bits(c, 6, 1) << 2) | (bits(c, 5, 1) << 6)) :
                        ((bits(c, 6, 1) << 7) | (bits(c, 5, 1) << 6)));
                return encS(0x23, f3 === 6 ? 2 : 3, rp1, rp2, imm);
            }
            return null;
        }
        if (q === 1) {
            imm = sx((bits(c, 12, 1) << 5) | bits(c, 2, 5), 6);
            if (f3 === 0) return encI(0x13, rd, 0, rd, imm);
            if (f3 === 1) return rd ? encI(0x1b, rd, 0, rd, imm) : null;
            if (f3 === 2) return rd ? encI(0x13, rd, 0, 0, imm) : encI(0x13, 0, 0, 0, 0);
            if (f3 === 3) {
                if (rd === 2) {
                    imm = sx((bits(c, 12, 1) << 9) | (bits(c, 3, 2) << 7) |
                        (bits(c, 5, 1) << 6) | (bits(c, 2, 1) << 5) |
                        (bits(c, 6, 1) << 4), 10);
                    return imm ? encI(0x13, 2, 0, 2, imm) : null;
                }
                if (imm === 0) return null;
                if (rd === 0) return encI(0x13, 0, 0, 0, 0);
                if (rd === 2) return null;
                return encU(0x37, rd, imm << 12);
            }
            if (f3 === 4) {
                f2 = bits(c, 10, 2);
                if (f2 === 0 || f2 === 1) {
                    shamt = (bits(c, 12, 1) << 5) | bits(c, 2, 5);
                    return encI(0x13, rp1, 5, rp1, shamt | (f2 === 1 ? 0x400 : 0));
                }
                if (f2 === 2) return encI(0x13, rp1, 7, rp1, imm);
                f2 = bits(c, 5, 2);
                if (bits(c, 12, 1) === 0) {
                    if (f2 === 0) return encR(0x33, rp1, 0, rp1, rp2, 0x20);
                    if (f2 === 1) return encR(0x33, rp1, 4, rp1, rp2, 0);
                    if (f2 === 2) return encR(0x33, rp1, 6, rp1, rp2, 0);
                    return encR(0x33, rp1, 7, rp1, rp2, 0);
                }
                if (f2 === 0) return encR(0x3b, rp1, 0, rp1, rp2, 0x20);
                if (f2 === 1) return encR(0x3b, rp1, 0, rp1, rp2, 0);
                return null;
            }
            if (f3 === 5) {
                imm = sx((bits(c, 12, 1) << 11) | (bits(c, 11, 1) << 4) |
                    (bits(c, 9, 2) << 8) | (bits(c, 8, 1) << 10) |
                    (bits(c, 7, 1) << 6) | (bits(c, 6, 1) << 7) |
                    (bits(c, 3, 3) << 1) | (bits(c, 2, 1) << 5), 12);
                return encJ(0x6f, 0, imm);
            }
            if (f3 === 6 || f3 === 7) {
                imm = sx((bits(c, 12, 1) << 8) | (bits(c, 10, 2) << 3) |
                    (bits(c, 5, 2) << 6) | (bits(c, 3, 2) << 1) |
                    (bits(c, 2, 1) << 5), 9);
                return encB(0x63, f3 === 6 ? 0 : 1, rp1, 0, imm);
            }
            return null;
        }
        if (q === 2) {
            if (f3 === 0) {
                shamt = (bits(c, 12, 1) << 5) | bits(c, 2, 5);
                return rd ? encI(0x13, rd, 1, rd, shamt) : encI(0x13, 0, 0, 0, 0);
            }
            if (f3 === 2 || f3 === 3) {
                if (!rd) return null;
                imm = f3 === 2 ?
                    ((bits(c, 12, 1) << 5) | (bits(c, 4, 3) << 2) | (bits(c, 2, 2) << 6)) :
                    ((bits(c, 12, 1) << 5) | (bits(c, 5, 2) << 3) | (bits(c, 2, 3) << 6));
                return encI(0x03, rd, f3, 2, imm);
            }
            if (f3 === 4) {
                if (!bits(c, 12, 1)) {
                    if (!rs2) return rd ? encI(0x67, 0, 0, rd, 0) : null;
                    return encR(0x33, rd, 0, 0, rs2, 0);
                }
                if (!rs2) {
                    if (!rd) return 0x00100073;
                    return encI(0x67, 1, 0, rd, 0);
                }
                return encR(0x33, rd, 0, rd, rs2, 0);
            }
            if (f3 === 6 || f3 === 7) {
                imm = f3 === 6 ?
                    ((bits(c, 9, 4) << 2) | (bits(c, 7, 2) << 6)) :
                    ((bits(c, 10, 3) << 3) | (bits(c, 7, 3) << 6));
                return encS(0x23, f3 === 6 ? 2 : 3, 2, rs2, imm);
            }
        }
        return null;
    }

    function unsignedMultiply(a, b) {
        var aa = [a.lo & 65535, a.lo >>> 16, a.hi & 65535, a.hi >>> 16];
        var bb = [b.lo & 65535, b.lo >>> 16, b.hi & 65535, b.hi >>> 16];
        var out = [0, 0, 0, 0, 0, 0, 0, 0];
        var i, j, k, carry, value;
        for (i = 0; i < 4; i++) {
            carry = 0;
            for (j = 0; j < 4; j++) {
                k = i + j;
                value = out[k] + aa[i] * bb[j] + carry;
                out[k] = value % 65536;
                carry = Math.floor(value / 65536);
            }
            k = i + 4;
            while (carry && k < 8) {
                value = out[k] + carry;
                out[k] = value % 65536;
                carry = Math.floor(value / 65536);
                k++;
            }
        }
        return {
            low: W.create((out[3] << 16) | out[2], (out[1] << 16) | out[0]),
            high: W.create((out[7] << 16) | out[6], (out[5] << 16) | out[4])
        };
    }
    function unsignedDivide(dividend, divisor) {
        var quotient = W.create(0, 0), remainder = W.create(0, 0);
        var i, carry, bit, shifted;
        if (W.isZero(divisor)) return { quotient: W.create(-1, -1), remainder: dividend };
        for (i = 63; i >= 0; i--) {
            carry = (remainder.hi >>> 31) & 1;
            shifted = W.shiftLeft(remainder, 1);
            bit = i >= 32 ? ((dividend.hi >>> (i - 32)) & 1) :
                ((dividend.lo >>> i) & 1);
            remainder = W.create(shifted.hi, shifted.lo | bit);
            if (carry || W.compareUnsigned(remainder, divisor) >= 0) {
                remainder = W.subtract(remainder, divisor);
                if (i >= 32) quotient.hi = (quotient.hi | (1 << (i - 32))) | 0;
                else quotient.lo = (quotient.lo | (1 << i)) | 0;
            }
        }
        return { quotient: quotient, remainder: remainder };
    }
    function signedDivide(dividend, divisor) {
        var negativeDividend = dividend.hi < 0;
        var negativeDivisor = divisor.hi < 0;
        var a = negativeDividend ? W.negate(dividend) : dividend;
        var b = negativeDivisor ? W.negate(divisor) : divisor;
        var result = unsignedDivide(a, b);
        if (negativeDividend !== negativeDivisor) result.quotient = W.negate(result.quotient);
        if (negativeDividend) result.remainder = W.negate(result.remainder);
        return result;
    }
    function multiplyLow32(a, b) {
        var al = a.lo & 65535, ah = a.lo >>> 16;
        var bl = b.lo & 65535, bh = b.lo >>> 16;
        return (al * bl + (((al * bh + ah * bl) & 65535) << 16)) | 0;
    }

    function RV64VM(options) {
        options = options || {};
        W = root.RV64Word;
        if (!W) throw new Error("Load src/rv64-word.js before src/rv64.js");
        this.ramBase = options.ramBase === undefined ? 0x80000000 : options.ramBase;
        this.ramBaseWord = typeof this.ramBase === "number" ?
            W.fromUnsigned32(this.ramBase) : W.create(this.ramBase.hi, this.ramBase.lo);
        this.ramSize = options.ramSize === undefined ? (128 * 1024 * 1024) : options.ramSize;
        if (typeof this.ramSize !== "number" || this.ramSize < 1 ||
            this.ramSize > 9007199254740991 || Math.floor(this.ramSize) !== this.ramSize) {
            throw new Error("ramSize must be a positive safe integer");
        }
        this.ramPageSize = 4096;
        this.ramPages = {};
        this.mmioDevices = [];
        this.regs = new Array(32);
        this.pc = W.create(this.ramBaseWord.hi, this.ramBaseWord.lo);
        this.halted = false;
        this.steps = 0;
        /* Bounded instruction-bit decode cache. Cached records contain only immutable decode data. */
        this._decodeCacheEnabled = options.decodeCache !== false;
        /* Fixed-size direct-mapped cache: numeric instruction signatures, no string keys. */
        this._decodeCache = new Array(4096);
        this._decodeCacheSize = 0;
        this._decodeCacheHits = 0;
        this._decodeCacheMisses = 0;
        this.output = "";
        this.onOutput = options.onOutput || null;
        this.uartBase = options.uartBase === undefined ? 0x10000000 : options.uartBase;
        this._memory = options.memory || null;
        this.privilege = options.privilege === undefined ? 3 : options.privilege;
        this.csrs = {};
        this.trapCount = 0;
        this.lastTrap = null;
        this.tlbGeneration = 0;
        this.reservation = null;
        this._setCSR(0x300, W.create(0x0000000a, 0)); // RV64 SXL=2, UXL=2
        this._setCSR(0x305, W.create(0, 0));
        this._setCSR(0x341, W.create(0, 0));
        this._setCSR(0x342, W.create(0, 0));
        this._setCSR(0x343, W.create(0, 0));
        this._setCSR(0x302, W.create(0, 0));
        this._setCSR(0x303, W.create(0, 0));
        this._setCSR(0x304, W.create(0, 0));
        this._setCSR(0x306, W.create(0, 0)); // mcounteren; counters are disabled below M-mode by default.
        this._setCSR(0x30a, W.create(0, 0)); // menvcfg; no optional environment features are enabled.
        this._setCSR(0x320, W.create(0, 0)); // mcountinhibit is unimplemented and therefore reads as zero.
        this._setCSR(0xb00, W.create(0, 0)); // mcycle
        this._setCSR(0xb02, W.create(0, 0)); // minstret
        this._minstretWrittenThisStep = false;
        this.softwareMip = W.create(0, 0);
        this.hardwareMip = W.create(0, 0);
        this._setCSR(0x344, W.create(0, 0));
        this._setCSR(0x340, W.create(0, 0)); // mscratch
        this._setCSR(0x105, W.create(0, 0));
        this._setCSR(0x141, W.create(0, 0));
        this._setCSR(0x142, W.create(0, 0));
        this._setCSR(0x143, W.create(0, 0));
        this._setCSR(0x104, W.create(0, 0));
        this._setCSR(0x144, W.create(0, 0));
        this._setCSR(0x301, W.create(0x80000000,
            (1 << 20) | (1 << 18) | (1 << 12) | (1 << 8) | (1 << 2) | 1));
        this._setCSR(0xf11, W.create(0, 0)); // mvendorid
        this._setCSR(0xf12, W.create(0, 0)); // marchid
        this._setCSR(0xf13, W.create(0, 0)); // mimpid
        this._setCSR(0xf14, W.fromUnsigned32(options.hartId || 0)); // mhartid
        var i;
        for (i = 0; i < 32; i++) this.regs[i] = W.create(0, 0);
    }

    RV64VM.prototype._setCSR = function (number, value) {
        this.csrs[number] = W.create(value.hi, value.lo);
    };
    RV64VM.prototype._hasCSR = function (number) {
        return number === 0x100 || number === 0x104 || number === 0x105 || number === 0x106 ||
            number === 0x140 || number === 0x141 || number === 0x142 || number === 0x143 || number === 0x144 || number === 0x180 ||
            number === 0x300 || number === 0x301 || number === 0x302 || number === 0x303 || number === 0x304 ||
            number === 0x305 || number === 0x306 || number === 0x30a || number === 0x320 || number === 0x340 || number === 0x341 || number === 0x342 || number === 0x343 ||
            number === 0x344 || number === 0xb00 || number === 0xb02 ||
            number === 0xc00 || number === 0xc01 || number === 0xc02 ||
            (number >= 0x3a0 && number <= 0x3ae && (number & 1) === 0) ||
            (number >= 0x3b0 && number <= 0x3ef) ||
            (number >= 0x323 && number <= 0x33f) ||
            (number >= 0xb03 && number <= 0xb1f) ||
            (number >= 0x7a0 && number <= 0x7a4) ||
            number === 0xf11 || number === 0xf12 || number === 0xf13 || number === 0xf14;
    };
    RV64VM.prototype.readCSR = function (number) {
        if (!this._hasCSR(number)) throw new Error("Unsupported CSR 0x" + number.toString(16));
        if (number === 0x180) return this.csrs[0x180] || W.create(0, 0);
        if (number === 0xc00) return this.csrs[0xb00] || W.create(0, 0);
        if (number === 0xc01) return this.timeSource ? this.timeSource() : W.create(0, 0);
        if (number === 0xc02) return this.csrs[0xb02] || W.create(0, 0);
        if (number === 0x106 || number === 0x30a || number === 0x320 ||
            (number >= 0x3a0 && number <= 0x3ae && (number & 1) === 0) ||
            (number >= 0x3b0 && number <= 0x3ef) ||
            (number >= 0x323 && number <= 0x33f) ||
            (number >= 0xb03 && number <= 0xb1f) ||
            (number >= 0x7a0 && number <= 0x7a3)) return W.create(0, 0);
        if (number === 0x7a4) return W.fromUnsigned32(1); // No trigger exists at tselect=0.
        if (number === 0x100) {
            var machineStatus = this.csrs[0x300] || W.create(0x0000000a, 0);
            return W.create(machineStatus.hi & 0x00000003,
                machineStatus.lo & 0x000c0122);
        }
        if (number === 0x104) return W.and(this.csrs[0x304] || W.create(0, 0), this.csrs[0x303] || W.create(0, 0));
        if (number === 0x144) return W.and(this.csrs[0x344] || W.create(0, 0), this.csrs[0x303] || W.create(0, 0));
        return this.csrs[number] || W.create(0, 0);
    };
    RV64VM.prototype.writeCSR = function (number, value) {
        if (!this._hasCSR(number)) throw new Error("Unsupported CSR 0x" + number.toString(16));
        if (number === 0x106) return; // scounteren is WARL read-only zero; U-mode counter access stays disabled.
        if (number === 0x306) {
            /* Only the implemented cycle and instret counters can be exposed below M-mode. */
            this._setCSR(0x306, W.and(value, W.fromUnsigned32((1 << 0) | (1 << 1) | (1 << 2))));
            return;
        }
        if (number === 0xb00) {
            this._setCSR(0xb00, value);
            return;
        }
        if (number === 0xb02) {
            this._setCSR(0xb02, value);
            this._minstretWrittenThisStep = true;
            return;
        }
        if (number === 0x30a) return; // Optional menvcfg features are not implemented; WARL value stays zero.
        if (number === 0x320) return; // mcountinhibit is unimplemented; the counters run as if it were zero.
        if ((number >= 0x3a0 && number <= 0x3ae && (number & 1) === 0) ||
            (number >= 0x3b0 && number <= 0x3ef)) return; // No PMP entries implemented.
        if ((number >= 0x323 && number <= 0x33f) ||
            (number >= 0xb03 && number <= 0xb1f)) return; // HPM counters/events are hardwired read-only zero.
        if (number >= 0x7a0 && number <= 0x7a4) return; // No trigger module is implemented.
        if (number === 0x305 || number === 0x105) {
            /* mtvec/stvec implement Direct (0) and Vectored (1); 2 and 3 are reserved. */
            if ((value.lo & 3) > 1) value = W.create(value.hi, value.lo & ~3);
            this._setCSR(number, value);
            return;
        }
        if (number === 0x341 || number === 0x141) {
            /* IALIGN=16 with the C extension: EPC bit 0 is architecturally zero. */
            this._setCSR(number, W.create(value.hi, value.lo & ~1));
            return;
        }
        if (number === 0x180) {
            var mode = (value.hi >>> 28) & 15;
            // Unsupported SATP.MODE values are WARL: writes have no effect.
            // Linux probes Sv57/Sv48 before falling back to the implemented Sv39.
            if (mode !== 0 && mode !== 8) return;
            this._setCSR(0x180, value);
            if (this.flushTLB) this.flushTLB();
            return;
        }
        if (number === 0x344) {
            /* M-mode software may set SSIP, STIP and SEIP; hardware sources remain asserted. */
            var writableMip = W.fromUnsigned32((1 << 1) | (1 << 5) | (1 << 9));
            this.softwareMip = W.or(
                W.and(this.softwareMip, W.not(writableMip)),
                W.and(value, writableMip));
            this._refreshMIP();
            return;
        }
        if (number === 0x303) {
            /* This profile implements only delegatable supervisor interrupts: SSIP, STIP, SEIP. */
            this._setCSR(0x303, W.and(value, W.fromUnsigned32((1 << 1) | (1 << 5) | (1 << 9))));
            return;
        }
        if (number === 0x302) {
            /*
             * This profile supports synchronous exception causes 0-9, 12, 13 and 15.
             * Reserved causes, M-mode ECALL, and causes belonging to unimplemented
             * extensions/platform exceptions are read-only zero in medeleg.
             */
            this._setCSR(0x302, W.and(value, W.fromUnsigned32(0x0000b3ff)));
            return;
        }
        if (number === 0x304) {
            /* Only the six standard M/S software, timer and external interrupts exist here. */
            this._setCSR(0x304, W.and(value,
                W.fromUnsigned32((1 << 1) | (1 << 3) | (1 << 5) |
                    (1 << 7) | (1 << 9) | (1 << 11))));
            return;
        }
        if (number === 0x100) {
            var status = this.csrs[0x300] || W.create(0x0000000a, 0);
            this._setCSR(0x300, W.create(status.hi,
                (status.lo & ~0x000c0122) | (value.lo & 0x000c0122)));
            return;
        }
        if (number === 0x104) {
            var mask = this.csrs[0x303] || W.create(0, 0);
            var current = this.csrs[0x304] || W.create(0, 0);
            this._setCSR(0x304, W.or(
                W.and(current, W.fromUnsigned32(~mask.lo)),
                W.and(value, mask)));
            return;
        }
        if (number === 0x144) {
            var delegatedWritableMip = W.and(
                this.csrs[0x303] || W.create(0, 0),
                W.fromUnsigned32((1 << 1) | (1 << 9)));
            this.softwareMip = W.or(
                W.and(this.softwareMip, W.not(delegatedWritableMip)),
                W.and(value, delegatedWritableMip));
            this._refreshMIP();
            return;
        }
        if (number === 0x301 || (number >>> 10) === 3) {
            throw new Error("Write to read-only CSR 0x" + number.toString(16));
        }
        if (number === 0x300) {
            var mppField = (value.lo >>> 11) & 3;
            /* This profile supports U, S and M; reserved MPP=2 is coerced to U. */
            if (mppField === 2) value = W.create(value.hi, value.lo & ~(3 << 11));
            value = W.create(0x0000000a, value.lo & 0x007e19aa);
        }
        if (number === 0x306) value = W.create(0, 0); // No cycle/time/instret/HPM counters are implemented.
        this._setCSR(number, value);
    };
    RV64VM.prototype._refreshMIP = function () {
        this._setCSR(0x344, W.or(this.softwareMip, this.hardwareMip));
    };
    RV64VM.prototype.setInterrupt = function (cause, pending) {
        if (cause !== 1 && cause !== 3 && cause !== 5 && cause !== 7 &&
            cause !== 9 && cause !== 11) {
            throw new Error("Unsupported interrupt cause " + cause);
        }
        var mask = W.fromUnsigned32(1 << cause);
        this.hardwareMip = pending ?
            W.or(this.hardwareMip, mask) : W.and(this.hardwareMip, W.not(mask));
        this._refreshMIP();
    };
    RV64VM.prototype._pendingInterrupt = function () {
        var status = this.csrs[0x300] || W.create(0, 0);
        var enabled = this.csrs[0x304] || W.create(0, 0);
        var pending = this.csrs[0x344] || W.create(0, 0);
        var delegated = this.csrs[0x303] || W.create(0, 0);
        var active = W.and(enabled, pending);
        var priority = [11, 3, 7, 9, 1, 5];
        var i, cause, bit, delegatedToSupervisor, globalEnabled;
        for (i = 0; i < priority.length; i++) {
            cause = priority[i];
            bit = (active.lo >>> cause) & 1;
            if (!bit) continue;
            delegatedToSupervisor = ((delegated.lo >>> cause) & 1) !== 0;
            /*
             * Per the privileged architecture, an interrupt delegated to S-mode
             * is masked while the hart is executing in M-mode. It must not be
             * reclassified as an M-mode interrupt merely because M-mode is active.
             */
            if (this.privilege === 3 && delegatedToSupervisor) continue;
            if (delegatedToSupervisor) {
                globalEnabled = this.privilege < 1 || (this.privilege === 1 && (status.lo & 2) !== 0);
            } else {
                globalEnabled = this.privilege < 3 || (this.privilege === 3 && (status.lo & 8) !== 0);
            }
            if (globalEnabled) return cause;
        }
        return -1;
    };
    RV64VM.prototype._enterTrap = function (cause, value, faultPC, isInterrupt) {
        var delegated = false, delegation, status, target, previous = this.privilege;
        var causeValue = W.create(isInterrupt ? 0x80000000 : 0, cause);
        if (previous !== 3 && cause < 32) {
            delegation = this.csrs[isInterrupt ? 0x303 : 0x302] || W.create(0, 0);
            delegated = ((delegation.lo >>> cause) & 1) !== 0;
        }
        if (delegated) {
            this._setCSR(0x141, faultPC);
            this._setCSR(0x142, causeValue);
            this._setCSR(0x143, value || W.create(0, 0));
            status = this.csrs[0x300] || W.create(0, 0);
            status = W.create(status.hi, (status.lo & ~0x122) |
                ((status.lo & 2) ? 0x20 : 0) | (previous === 1 ? 0x100 : 0));
            this._setCSR(0x300, status);
            target = this.csrs[0x105] || W.create(0, 0);
            this.privilege = 1;
        } else {
            this._setCSR(0x341, faultPC);
            this._setCSR(0x342, causeValue);
            this._setCSR(0x343, value || W.create(0, 0));
            status = this.csrs[0x300] || W.create(0, 0);
            status = W.create(status.hi, (status.lo & ~0x1888) |
                ((status.lo & 8) ? 0x80 : 0) | (previous << 11));
            this._setCSR(0x300, status);
            target = this.csrs[0x305] || W.create(0, 0);
            this.privilege = 3;
        }
        this.pc = W.and(target, W.create(-1, -4));
        if (isInterrupt && (target.lo & 3) === 1) {
            this.pc = W.add(this.pc, W.fromUnsigned32(cause * 4));
        }
        this.lastTrap = { cause: cause, interrupt: !!isInterrupt, value: value || W.create(0, 0), delegated: delegated, from: previous, to: this.privilege };
        this.trapCount++;
    };
    RV64VM.prototype.flushTLB = function () {
        this.tlbGeneration++;
    };
    RV64VM.prototype._translateAddress = function (address, access) {
        if (typeof this.translateSv39 !== "function") return address;
        return this.translateSv39(address, access);
    };
    RV64VM.prototype._loadVirtual8 = function (address) {
        return this.load8(this._translateAddress(address, "load"));
    };
    RV64VM.prototype._loadVirtual16 = function (address, access) {
        return this.load16(this._translateAddress(address, access || "load"));
    };
    RV64VM.prototype._loadVirtual32 = function (address, access) {
        return this.load32(this._translateAddress(address, access || "load"));
    };
    RV64VM.prototype._loadVirtual64 = function (address) {
        return this.load64(this._translateAddress(address, "load"));
    };
    RV64VM.prototype._storeVirtual8 = function (address, value) {
        this.store8(this._translateAddress(address, "store"), value);
    };
    RV64VM.prototype._storeVirtual16 = function (address, value) {
        this.store16(this._translateAddress(address, "store"), value);
    };
    RV64VM.prototype._storeVirtual32 = function (address, value) {
        this.store32(this._translateAddress(address, "store"), value);
    };
    RV64VM.prototype._storeVirtual64 = function (address, value) {
        this.store64(this._translateAddress(address, "store"), value);
    };
    RV64VM.prototype.mapMMIO = function (base, size, device) {
        if (typeof base === "number" &&
            (base < 0 || base > 4294967295 || Math.floor(base) !== base)) {
            throw new Error("MMIO base must be a 32-bit address or 64-bit word pair");
        }
        if (typeof base !== "number" &&
            (!base || typeof base.hi !== "number" || typeof base.lo !== "number")) {
            throw new Error("Invalid MMIO base address");
        }
        var start = typeof base === "number" ? W.fromUnsigned32(base) : W.create(base.hi, base.lo);
        if (typeof size !== "number" || size < 1 || size > 4294967295 ||
            Math.floor(size) !== size ||
            !device || typeof device.read !== "function" || typeof device.write !== "function") {
            throw new Error("Invalid MMIO mapping");
        }
        var end = W.add(start, W.fromUnsigned32(size));
        if (W.compareUnsigned(end, start) <= 0) throw new Error("MMIO mapping wraps physical address space");
        var i, item;
        for (i = 0; i < this.mmioDevices.length; i++) {
            item = this.mmioDevices[i];
            if (W.compareUnsigned(start, item.end) < 0 &&
                W.compareUnsigned(item.base, end) < 0) throw new Error("Overlapping MMIO mapping");
        }
        this.mmioDevices.push({ base: start, end: end, size: size, device: device });
        return device;
    };
    RV64VM.prototype._findMMIO = function (address, width) {
        var i, item, end = W.add(address, W.fromUnsigned32(width));
        for (i = 0; i < this.mmioDevices.length; i++) {
            item = this.mmioDevices[i];
            if (W.compareUnsigned(address, item.base) >= 0 &&
                W.compareUnsigned(end, item.end) <= 0) {
                var delta = W.subtract(address, item.base);
                if (delta.hi !== 0) throw new Error("MMIO offset exceeds 32-bit device window");
                return { device: item.device, offset: delta.lo >>> 0 };
            }
        }
        return null;
    };
    RV64VM.prototype._tickDevices = function () {
        var i, device;
        for (i = 0; i < this.mmioDevices.length; i++) {
            device = this.mmioDevices[i].device;
            if (typeof device.tick === "function") device.tick(1);
        }
    };
    RV64VM.prototype._address = function (address, width) {
        var delta = W.subtract(address, this.ramBaseWord);
        var high = delta.hi >>> 0;
        var low = delta.lo >>> 0;
        var offset;
        if (delta.hi < 0) throw new Error("RAM access below base: " + W.toHex(address));
        if (high > 0x1fffff) throw new Error("RAM offset exceeds JavaScript safe integer range: " + W.toHex(address));
        offset = high * 4294967296 + low;
        if (offset > this.ramSize - width) throw new Error("RAM access out of range: " + W.toHex(address));
        return offset;
    };

    RV64VM.prototype._readByte = function (offset) {
        var page = this.ramPages[Math.floor(offset / this.ramPageSize)];
        return page ? page[offset & 4095] : 0;
    };
    RV64VM.prototype._writeByte = function (offset, value) {
        var index = Math.floor(offset / this.ramPageSize);
        var page = this.ramPages[index];
        var i;
        if (!page) {
            page = new Array(this.ramPageSize);
            for (i = 0; i < this.ramPageSize; i++) page[i] = 0;
            this.ramPages[index] = page;
        }
        page[offset & 4095] = value & 255;
    };
    RV64VM.prototype._clearReservationForStore = function (address, width) {
        var reservation = this.reservation;
        var start, end, reservedStart, reservedEnd;
        if (!reservation || address.hi !== reservation.address.hi) return;
        start = address.lo >>> 0;
        end = start + width;
        reservedStart = reservation.address.lo >>> 0;
        reservedEnd = reservedStart + reservation.width;
        if (start < reservedEnd && reservedStart < end) this.reservation = null;
    };
    RV64VM.prototype.load8 = function (a) {
        var mmio = this._findMMIO(a, 1);
        if (mmio) return mmio.device.read(mmio.offset, 1) & 255;
        if (a.hi === 0 && (a.lo >>> 0) >= this.uartBase && (a.lo >>> 0) < this.uartBase + 8) return 0;
        return this._readByte(this._address(a, 1));
    };
    RV64VM.prototype.load16 = function (a) {
        var mmio = this._findMMIO(a, 2);
        if (mmio) return mmio.device.read(mmio.offset, 2) & 65535;
        var o = this._address(a, 2);
        return this._readByte(o) | (this._readByte(o + 1) << 8);
    };
    RV64VM.prototype.load32 = function (a) {
        var mmio = this._findMMIO(a, 4);
        if (mmio) return mmio.device.read(mmio.offset, 4) | 0;
        var o = this._address(a, 4);
        return (this._readByte(o) | (this._readByte(o + 1) << 8) |
            (this._readByte(o + 2) << 16) | (this._readByte(o + 3) << 24)) | 0;
    };
    RV64VM.prototype.load64 = function (a) {
        var mmio = this._findMMIO(a, 8);
        if (mmio) return mmio.device.read(mmio.offset, 8);
        return W.create(this.load32(W.add(a, W.create(0, 4))), this.load32(a));
    };
    RV64VM.prototype.store8 = function (a, value) {
        var mmio = this._findMMIO(a, 1);
        if (mmio) { mmio.device.write(mmio.offset, 1, value & 255); return; }
        if (a.hi === 0 && (a.lo >>> 0) === this.uartBase) {
            var ch = String.fromCharCode(value & 255);
            this.output += ch;
            if (this.onOutput) this.onOutput(ch);
            return;
        }
        var offset = this._address(a, 1);
        this._clearReservationForStore(a, 1);
        this._writeByte(offset, value);
    };
    RV64VM.prototype.store16 = function (a, value) {
        var mmio = this._findMMIO(a, 2);
        if (mmio) { mmio.device.write(mmio.offset, 2, value & 65535); return; }
        var o = this._address(a, 2);
        this._clearReservationForStore(a, 2);
        this._writeByte(o, value);
        this._writeByte(o + 1, value >>> 8);
    };
    RV64VM.prototype.store32 = function (a, value) {
        var mmio = this._findMMIO(a, 4);
        if (mmio) { mmio.device.write(mmio.offset, 4, value | 0); return; }
        var o = this._address(a, 4);
        this._clearReservationForStore(a, 4);
        this._writeByte(o, value);
        this._writeByte(o + 1, value >>> 8);
        this._writeByte(o + 2, value >>> 16);
        this._writeByte(o + 3, value >>> 24);
    };
    RV64VM.prototype.store64 = function (a, value) {
        var mmio = this._findMMIO(a, 8);
        if (mmio) { mmio.device.write(mmio.offset, 8, value); return; }
        this.store32(a, value.lo);
        this.store32(W.add(a, W.create(0, 4)), value.hi);
    };
    RV64VM.prototype._write = function (rd, value) {
        if (rd !== 0) this.regs[rd] = W.create(value.hi, value.lo);
        this.regs[0] = W.create(0, 0);
    };
    RV64VM.prototype.loadProgram = function (words, address) {
        var base = address === undefined ? this.pc : address;
        var i;
        for (i = 0; i < words.length; i++) {
            this.store32(W.add(base, W.create(0, i * 4)), words[i] | 0);
        }
        this.pc = W.create(base.hi, base.lo);
    };

    RV64VM.prototype.step = function () {
        if (this.halted) return false;
        /* One interpreter step represents one virtual core cycle. */
        this._setCSR(0xb00, W.add(this.csrs[0xb00] || W.create(0, 0), W.fromUnsigned32(1)));
        this._minstretWrittenThisStep = false;
        var trapCountAtStart = this.trapCount;
        this._tickDevices();
        var pendingInterrupt = this._pendingInterrupt();
        if (pendingInterrupt >= 0) {
            this._enterTrap(pendingInterrupt, W.create(0, 0), this.pc, true);
            this.steps++;
            return true;
        }
        var pc = this.pc;
        var ins, rawInstruction, instructionLength = 4, firstHalf, decoded;
        var fetchAddress = pc;
        try {
            if ((pc.lo & 1) !== 0) {
                this._enterTrap(0, pc, pc);
                this.steps++;
                return true;
            }
            fetchAddress = pc;
            firstHalf = this._loadVirtual16(fetchAddress, "fetch");
            if ((firstHalf & 3) !== 3) {
                instructionLength = 2;
                rawInstruction = firstHalf;
            } else {
                fetchAddress = W.add(pc, W.fromUnsigned32(2));
                rawInstruction = firstHalf | (this._loadVirtual16(fetchAddress, "fetch") << 16);
            }
            var decodeSlot, decodeEntry;
            if (this._decodeCacheEnabled) {
                /* Mix the instruction bits and length into a 4096-slot direct-mapped index. */
                /* Fold all 32 instruction bits into the 12-bit slot index. */
                decodeSlot = ((rawInstruction >>> 0) ^
                    (rawInstruction >>> 12) ^
                    (rawInstruction >>> 24) ^ instructionLength) & 4095;
                decodeEntry = this._decodeCache[decodeSlot];
                decoded = decodeEntry &&
                    decodeEntry.rawInstruction === rawInstruction &&
                    decodeEntry.instructionLength === instructionLength ?
                    decodeEntry : null;
            } else {
                decoded = null;
            }
            if (decoded) {
                this._decodeCacheHits++;
            } else {
                this._decodeCacheMisses++;
                ins = instructionLength === 2 ? decompressC(firstHalf) : (rawInstruction >>> 0);
                if (ins === null) {
                    decoded = { illegal: true };
                } else {
                    decoded = {
                        ins: ins,
                        opcode: ins & 127,
                        rd: (ins >>> 7) & 31,
                        f3: (ins >>> 12) & 7,
                        rs1: (ins >>> 15) & 31,
                        rs2: (ins >>> 20) & 31,
                        f7: ins >>> 25
                    };
                    /* Materialize only the immediate format used by this opcode. */
                    if (decoded.opcode === 0x67 || decoded.opcode === 0x03 ||
                        decoded.opcode === 0x13) decoded.immI = immI(ins);
                    else if (decoded.opcode === 0x23) decoded.immS = immS(ins);
                    else if (decoded.opcode === 0x63) decoded.immB = immB(ins);
                    else if (decoded.opcode === 0x37 || decoded.opcode === 0x17) {
                        decoded.immU = immU(ins);
                    } else if (decoded.opcode === 0x6f) decoded.immJ = immJ(ins);
                }
                if (this._decodeCacheEnabled) {
                    if (!decodeEntry) this._decodeCacheSize++;
                    /* Keep the signature on the decoded record itself: one object per entry. */
                    decoded.rawInstruction = rawInstruction;
                    decoded.instructionLength = instructionLength;
                    this._decodeCache[decodeSlot] = decoded;
                }
            }
            if (decoded.illegal) {
                this._enterTrap(2, W.fromUnsigned32(rawInstruction), pc);
                this.steps++;
                return true;
            }
            ins = decoded.ins;
        } catch (fetchError) {
            var fetchText = String(fetchError && fetchError.message || fetchError);
            if (fetchError && typeof fetchError.rv64TrapCause === "number") {
                this._enterTrap(fetchError.rv64TrapCause,
                    fetchError.rv64FaultAddress || pc, pc);
            } else {
                if (fetchText.indexOf("RAM access") < 0 && fetchText.indexOf("physical address") < 0) throw fetchError;
                this._enterTrap(1, fetchAddress, pc);
            }
            this.steps++;
            return true;
        }
        var opcode = decoded.opcode, rd = decoded.rd;
        var f3 = decoded.f3, rs1 = decoded.rs1;
        var rs2 = decoded.rs2, f7 = decoded.f7;
        var a = this.regs[rs1], b = this.regs[rs2];
        var next = W.add(pc, W.fromUnsigned32(instructionLength));
        var value, address, take, shamt, status;
        try {
        switch (opcode) {
        case 0x37: value = decoded.immU; break; // LUI
        case 0x17: value = W.add(pc, decoded.immU); break; // AUIPC
        case 0x6f: // JAL
            this._write(rd, next);
            next = W.add(pc, decoded.immJ);
            value = null;
            break;
        case 0x67: // JALR
            if (f3 !== 0) throw new Error("Illegal JALR");
            this._write(rd, next);
            next = W.and(W.add(a, decoded.immI), W.create(-1, -2));
            value = null;
            break;
        case 0x63: // Conditional branches
            if (f3 === 0) take = W.equal(a, b);
            else if (f3 === 1) take = !W.equal(a, b);
            else if (f3 === 4) take = W.compareSigned(a, b) < 0;
            else if (f3 === 5) take = W.compareSigned(a, b) >= 0;
            else if (f3 === 6) take = W.compareUnsigned(a, b) < 0;
            else if (f3 === 7) take = W.compareUnsigned(a, b) >= 0;
            else throw new Error("Illegal branch funct3");
            if (take) next = W.add(pc, decoded.immB);
            value = null;
            break;
        case 0x03: // Loads
            address = W.add(a, decoded.immI);
            if ((f3 === 1 && (address.lo & 1) !== 0) ||
                (f3 === 2 && (address.lo & 3) !== 0) ||
                (f3 === 3 && (address.lo & 7) !== 0) ||
                (f3 === 5 && (address.lo & 1) !== 0) ||
                (f3 === 6 && (address.lo & 3) !== 0)) {
                this._enterTrap(4, address, pc);
                next = this.pc;
                value = null;
                break;
            }
            if (f3 === 0) value = W.fromSigned32(sign(this._loadVirtual8(address), 8));
            else if (f3 === 1) value = W.fromSigned32(sign(this._loadVirtual16(address), 16));
            else if (f3 === 2) value = sext32(this._loadVirtual32(address));
            else if (f3 === 3) value = this._loadVirtual64(address);
            else if (f3 === 4) value = W.fromUnsigned32(this._loadVirtual8(address));
            else if (f3 === 5) value = W.fromUnsigned32(this._loadVirtual16(address));
            else if (f3 === 6) value = W.fromUnsigned32(this._loadVirtual32(address));
            else throw new Error("Illegal load funct3");
            break;
        case 0x23: // Stores
            address = W.add(a, decoded.immS);
            if ((f3 === 1 && (address.lo & 1) !== 0) ||
                (f3 === 2 && (address.lo & 3) !== 0) ||
                (f3 === 3 && (address.lo & 7) !== 0)) {
                this._enterTrap(6, address, pc);
                next = this.pc;
                value = null;
                break;
            }
            if (f3 === 0) this._storeVirtual8(address, b.lo);
            else if (f3 === 1) this._storeVirtual16(address, b.lo);
            else if (f3 === 2) this._storeVirtual32(address, b.lo);
            else if (f3 === 3) this._storeVirtual64(address, b);
            else throw new Error("Illegal store funct3");
            value = null;
            break;
        case 0x13: // OP-IMM
            shamt = (ins >>> 20) & 63;
            if (f3 === 0) value = W.add(a, decoded.immI);
            else if (f3 === 2) value = W.fromUnsigned32(W.compareSigned(a, decoded.immI) < 0 ? 1 : 0);
            else if (f3 === 3) value = W.fromUnsigned32(W.compareUnsigned(a, decoded.immI) < 0 ? 1 : 0);
            else if (f3 === 4) value = W.xor(a, decoded.immI);
            else if (f3 === 6) value = W.or(a, decoded.immI);
            else if (f3 === 7) value = W.and(a, decoded.immI);
            else if (f3 === 1 && (ins >>> 26) === 0) value = W.shiftLeft(a, shamt);
            else if (f3 === 5 && (ins >>> 26) === 0) value = W.shiftRightUnsigned(a, shamt);
            else if (f3 === 5 && (ins >>> 26) === 16) value = W.shiftRightSigned(a, shamt);
            else throw new Error("Illegal OP-IMM");
            break;
        case 0x1b: // OP-IMM-32
            shamt = rs2 & 31;
            if (f3 === 0) value = sext32((a.lo + sign(ins >>> 20, 12)) | 0);
            else if (f3 === 1 && f7 === 0) value = sext32(a.lo << shamt);
            else if (f3 === 5 && f7 === 0) value = sext32(a.lo >>> shamt);
            else if (f3 === 5 && f7 === 32) value = sext32(a.lo >> shamt);
            else throw new Error("Illegal OP-IMM-32");
            break;
        case 0x33: // OP
            if (f7 === 1) {
                var product, division;
                if (f3 === 0) value = unsignedMultiply(a, b).low; // MUL
                else if (f3 === 1) { // MULH
                    product = unsignedMultiply(a, b);
                    if (a.hi < 0) product.high = W.subtract(product.high, b);
                    if (b.hi < 0) product.high = W.subtract(product.high, a);
                    value = product.high;
                } else if (f3 === 2) { // MULHSU
                    product = unsignedMultiply(a, b);
                    if (a.hi < 0) product.high = W.subtract(product.high, b);
                    value = product.high;
                } else if (f3 === 3) value = unsignedMultiply(a, b).high; // MULHU
                else if (f3 === 4) { // DIV
                    if (W.isZero(b)) value = W.create(-1, -1);
                    else value = signedDivide(a, b).quotient;
                } else if (f3 === 5) value = unsignedDivide(a, b).quotient; // DIVU
                else if (f3 === 6) { // REM
                    if (W.isZero(b)) value = a;
                    else value = signedDivide(a, b).remainder;
                } else if (f3 === 7) value = unsignedDivide(a, b).remainder; // REMU
                else throw new Error("Illegal M-extension funct3");
            } else if (f7 === 0 && f3 === 0) value = W.add(a, b);
            else if (f7 === 32 && f3 === 0) value = W.subtract(a, b);
            else if (f7 === 0 && f3 === 1) value = W.shiftLeft(a, b.lo & 63);
            else if (f7 === 0 && f3 === 2) value = W.fromUnsigned32(W.compareSigned(a, b) < 0 ? 1 : 0);
            else if (f7 === 0 && f3 === 3) value = W.fromUnsigned32(W.compareUnsigned(a, b) < 0 ? 1 : 0);
            else if (f7 === 0 && f3 === 4) value = W.xor(a, b);
            else if (f7 === 0 && f3 === 5) value = W.shiftRightUnsigned(a, b.lo & 63);
            else if (f7 === 32 && f3 === 5) value = W.shiftRightSigned(a, b.lo & 63);
            else if (f7 === 0 && f3 === 6) value = W.or(a, b);
            else if (f7 === 0 && f3 === 7) value = W.and(a, b);
            else throw new Error("Illegal OP");
            break;
        case 0x2f: // A extension: LR/SC and AMOs
            var atomicFunct5 = (ins >>> 27) & 31;
            var atomicWidth = f3 === 2 ? 4 : (f3 === 3 ? 8 : 0);
            var physicalAtomicAddress, atomicOld, atomicNew, atomicSuccess;
            if (atomicWidth === 0) throw new Error("Illegal atomic width");
            if (atomicFunct5 === 2 && rs2 !== 0) {
                throw new Error("Illegal LR encoding: rs2 must be zero");
            }
            if (atomicFunct5 !== 2 && atomicFunct5 !== 3 &&
                atomicFunct5 !== 0 && atomicFunct5 !== 1 && atomicFunct5 !== 4 &&
                atomicFunct5 !== 8 && atomicFunct5 !== 12 && atomicFunct5 !== 16 &&
                atomicFunct5 !== 20 && atomicFunct5 !== 24 && atomicFunct5 !== 28) {
                throw new Error("Illegal AMO funct5");
            }
            address = a;
            if ((address.lo & (atomicWidth - 1)) !== 0) {
                this._enterTrap(atomicFunct5 === 2 ? 4 : 6, address, pc);
                next = this.pc;
                value = null;
                break;
            }
            if (atomicFunct5 === 2) { // LR.W / LR.D
                physicalAtomicAddress = this._translateAddress(address, "load");
                atomicOld = atomicWidth === 4 ?
                    W.fromSigned32(this.load32(physicalAtomicAddress)) :
                    this.load64(physicalAtomicAddress);
                this.reservation = {
                    address: W.create(physicalAtomicAddress.hi, physicalAtomicAddress.lo),
                    width: atomicWidth
                };
                value = atomicOld;
            } else if (atomicFunct5 === 3) { // SC.W / SC.D
                physicalAtomicAddress = this._translateAddress(address, "store");
                atomicSuccess = !!this.reservation &&
                    this.reservation.width === atomicWidth &&
                    W.equal(this.reservation.address, physicalAtomicAddress);
                this.reservation = null;
                if (atomicSuccess) {
                    if (atomicWidth === 4) this.store32(physicalAtomicAddress, b.lo);
                    else this.store64(physicalAtomicAddress, b);
                    value = W.create(0, 0);
                } else value = W.create(0, 1);
            } else {
                physicalAtomicAddress = this._translateAddress(address, "amo");
                atomicOld = atomicWidth === 4 ?
                    W.fromSigned32(this.load32(physicalAtomicAddress)) :
                    this.load64(physicalAtomicAddress);
                if (atomicFunct5 === 0) atomicNew = atomicWidth === 4 ?
                    W.fromSigned32((atomicOld.lo + b.lo) | 0) : W.add(atomicOld, b); // AMOADD
                else if (atomicFunct5 === 1) atomicNew = atomicWidth === 4 ? W.fromSigned32(b.lo) : b; // AMOSWAP
                else if (atomicFunct5 === 4) atomicNew = W.xor(atomicOld, b); // AMOXOR
                else if (atomicFunct5 === 8) atomicNew = W.or(atomicOld, b); // AMOOR
                else if (atomicFunct5 === 12) atomicNew = W.and(atomicOld, b); // AMOAND
                else if (atomicFunct5 === 16) {
                    atomicNew = atomicWidth === 4 ?
                        W.fromSigned32(atomicOld.lo < b.lo ? atomicOld.lo : b.lo) :
                        (W.compareSigned(atomicOld, b) < 0 ? atomicOld : b); // AMOMIN
                } else if (atomicFunct5 === 20) {
                    atomicNew = atomicWidth === 4 ?
                        W.fromSigned32(atomicOld.lo > b.lo ? atomicOld.lo : b.lo) :
                        (W.compareSigned(atomicOld, b) > 0 ? atomicOld : b); // AMOMAX
                } else if (atomicFunct5 === 24) {
                    atomicNew = atomicWidth === 4 ?
                        W.fromUnsigned32((atomicOld.lo >>> 0) < (b.lo >>> 0) ? atomicOld.lo : b.lo) :
                        (W.compareUnsigned(atomicOld, b) < 0 ? atomicOld : b); // AMOMINU
                } else if (atomicFunct5 === 28) {
                    atomicNew = atomicWidth === 4 ?
                        W.fromUnsigned32((atomicOld.lo >>> 0) > (b.lo >>> 0) ? atomicOld.lo : b.lo) :
                        (W.compareUnsigned(atomicOld, b) > 0 ? atomicOld : b); // AMOMAXU
                } else throw new Error("Illegal AMO funct5");
                if (atomicWidth === 4) this.store32(physicalAtomicAddress, atomicNew.lo);
                else this.store64(physicalAtomicAddress, atomicNew);
                value = atomicOld;
            }
            /* aq/rl bits are stronger than needed in this deterministic single-hart interpreter. */
            break;
        case 0x3b: // OP-32
            if (f7 === 1) {
                var wordA = a.lo | 0, wordB = b.lo | 0, wordResult;
                if (f3 === 0) value = sext32(multiplyLow32(a, b)); // MULW
                else if (f3 === 4) { // DIVW
                    if (wordB === 0) wordResult = -1;
                    else if (wordA === -2147483648 && wordB === -1) wordResult = -2147483648;
                    else wordResult = (wordA / wordB) | 0;
                    value = sext32(wordResult);
                } else if (f3 === 5) { // DIVUW
                    wordResult = wordB === 0 ? 0xffffffff :
                        Math.floor((wordA >>> 0) / (wordB >>> 0));
                    value = sext32(wordResult);
                } else if (f3 === 6) { // REMW
                    if (wordB === 0) wordResult = wordA;
                    else if (wordA === -2147483648 && wordB === -1) wordResult = 0;
                    else wordResult = wordA % wordB;
                    value = sext32(wordResult);
                } else if (f3 === 7) { // REMUW
                    wordResult = wordB === 0 ? (wordA >>> 0) :
                        ((wordA >>> 0) % (wordB >>> 0));
                    value = sext32(wordResult);
                } else throw new Error("Illegal M-extension OP-32 funct3");
            } else if (f7 === 0 && f3 === 0) value = sext32((a.lo + b.lo) | 0);
            else if (f7 === 32 && f3 === 0) value = sext32((a.lo - b.lo) | 0);
            else if (f7 === 0 && f3 === 1) value = sext32(a.lo << (b.lo & 31));
            else if (f7 === 0 && f3 === 5) value = sext32(a.lo >>> (b.lo & 31));
            else if (f7 === 32 && f3 === 5) value = sext32(a.lo >> (b.lo & 31));
            else throw new Error("Illegal OP-32");
            break;
        case 0x0f: // FENCE / FENCE.I are ordering no-ops in this single-hart interpreter
            if (f3 !== 0 && f3 !== 1) throw new Error("Illegal FENCE");
            value = null;
            break;
        case 0x73:
            if (f3 === 0) {
                if ((ins & 0xfe007fff) === 0x12000073) {
                    if (this.privilege === 0) throw new Error("Illegal SFENCE.VMA: requires S-mode or M-mode");
                    if (this.privilege === 1 && ((this.csrs[0x300].lo >>> 20) & 1)) {
                        throw new Error("Illegal SFENCE.VMA: blocked by mstatus.TVM");
                    }
                    if (typeof this.sfenceVMA === "function") {
                        this.sfenceVMA(
                            rs1 === 0 ? null : this.regs[rs1],
                            rs2 === 0 ? null : (this.regs[rs2].lo & 0xffff));
                    } else {
                        this.flushTLB();
                    }
                    value = null;
                } else if (ins === 0x00000073) {
                    this._enterTrap(this.privilege === 3 ? 11 : (this.privilege === 1 ? 9 : 8), W.create(0, 0), pc);
                    next = this.pc;
                    value = null;
                } else if (ins === 0x30200073) {
                    if (this.privilege !== 3) throw new Error("MRET requires M-mode");
                    status = this.csrs[0x300] || W.create(0, 0);
                    var mpp = (status.lo >>> 11) & 3;
                    if (mpp !== 0 && mpp !== 1 && mpp !== 3) mpp = 0;
                    status = W.create(status.hi, ((status.lo & ~0x1888) |
                        ((status.lo & 0x80) ? 8 : 0) | 0x80) & ~(3 << 11));
                    /* MPRV applies only to explicit M-mode data accesses. xRET clears it
                     * whenever the return privilege is below M-mode. */
                    if (mpp !== 3) status = W.create(status.hi, status.lo & ~(1 << 17));
                    this._setCSR(0x300, status);
                    this.privilege = mpp;
                    next = this.csrs[0x341] || W.create(0, 0);
                    value = null;
                } else if (ins === 0x10200073) {
                    if (this.privilege < 1) throw new Error("SRET requires S-mode or M-mode");
                    status = this.csrs[0x300] || W.create(0, 0);
                    if (this.privilege === 1 && ((status.lo >>> 22) & 1)) {
                        throw new Error("Illegal SRET: blocked by mstatus.TSR");
                    }
                    var spp = (status.lo >>> 8) & 1;
                    var sretPrivilege = spp ? 1 : 0;
                    status = W.create(status.hi, ((status.lo & ~0x122) |
                        ((status.lo & 0x20) ? 2 : 0) | 0x20) & ~(1 << 8));
                    if (sretPrivilege !== 3) status = W.create(status.hi, status.lo & ~(1 << 17));
                    this._setCSR(0x300, status);
                    this.privilege = sretPrivilege;
                    next = this.csrs[0x141] || W.create(0, 0);
                    value = null;
                } else if (ins === 0x00100073) {
                    this._enterTrap(3, W.create(0, 0), pc);
                    next = this.pc;
                    value = null;
                } else if (ins === 0x10500073) {
                    if (this.privilege < 3 &&
                        (((this.csrs[0x300] || W.create(0, 0)).lo >>> 21) & 1)) {
                        this._enterTrap(2, W.create(0x00105000, 0x00000073), pc);
                        next = this.pc;
                        value = null;
                    } else {
                        // WFI is permitted to behave as a NOP; the host scheduler
                    // advances virtual devices and checks interrupts per step.
                        value = null;
                    }
                }
                else throw new Error("Unsupported privileged instruction 0x" + ins.toString(16));
            } else {
                var csrNumber = ins >>> 20;
                var csrPrivilege = (csrNumber >>> 8) & 3;
                var csrOld, csrSource, csrWrite = false;
                if (!this._hasCSR(csrNumber)) throw new Error("Unsupported CSR 0x" + csrNumber.toString(16));
                if (this.privilege < csrPrivilege) throw new Error("CSR privilege violation 0x" + csrNumber.toString(16));
                if (this.privilege === 1 && csrNumber === 0x180 &&
                    (((this.csrs[0x300] || W.create(0, 0)).lo >>> 20) & 1)) {
                    throw new Error("Illegal CSR access blocked by mstatus.TVM");
                }
                if (csrNumber === 0xc00 || csrNumber === 0xc01 || csrNumber === 0xc02) {
                    var counterEnableBit = csrNumber === 0xc00 ? 0 : (csrNumber === 0xc01 ? 1 : 2);
                    if (this.privilege < 3 &&
                        !((this.csrs[0x306] || W.create(0, 0)).lo & (1 << counterEnableBit))) {
                        throw new Error("Illegal counter CSR access: mcounteren");
                    }
                    if (this.privilege === 0 &&
                        !((this.csrs[0x106] || W.create(0, 0)).lo & (1 << counterEnableBit))) {
                        throw new Error("Illegal counter CSR access: scounteren");
                    }
                }
                csrOld = this.readCSR(csrNumber);
                if (f3 === 1 || f3 === 5) {
                    csrSource = f3 === 5 ? W.fromUnsigned32(rs1) : a;
                    csrWrite = true;
                } else if (f3 === 2 || f3 === 6) {
                    csrSource = f3 === 6 ? W.fromUnsigned32(rs1) : a;
                    csrWrite = !W.isZero(csrSource);
                } else if (f3 === 3 || f3 === 7) {
                    csrSource = f3 === 7 ? W.fromUnsigned32(rs1) : a;
                    csrWrite = !W.isZero(csrSource);
                } else throw new Error("Illegal CSR funct3");
                if (csrWrite && (csrNumber === 0x301 || (csrNumber >>> 10) === 3)) {
                    throw new Error("Write to read-only CSR 0x" + csrNumber.toString(16));
                }
                if (csrWrite) {
                    if (f3 === 1 || f3 === 5) this.writeCSR(csrNumber, csrSource);
                    else if (f3 === 2 || f3 === 6) this.writeCSR(csrNumber, W.or(csrOld, csrSource));
                    else this.writeCSR(csrNumber, W.and(csrOld, W.not(csrSource)));
                }
                value = csrOld;
            }
            break;
        default:
            this._enterTrap(2, W.fromUnsigned32(rawInstruction), pc);
            next = this.pc;
            value = null;
            break;
        }
        } catch (instructionError) {
            var errorText = String(instructionError && instructionError.message || instructionError);
            var trapCause = 2;
            var trapValue = W.fromUnsigned32(rawInstruction);
            if (instructionError && typeof instructionError.rv64TrapCause === "number") {
                trapCause = instructionError.rv64TrapCause;
                trapValue = instructionError.rv64FaultAddress || address || W.create(0, 0);
            } else if (errorText.indexOf("RAM access") >= 0 || errorText.indexOf("physical address") >= 0) {
                if (opcode === 0x2f) {
                    /* LR faults are load access faults; SC and AMO faults are store/AMO faults. */
                    trapCause = atomicFunct5 === 2 ? 5 : 7;
                } else {
                    trapCause = opcode === 0x23 ? 7 : (opcode === 0x03 ? 5 : 1);
                }
                trapValue = address || W.create(0, 0);
            } else if (errorText.indexOf("instruction address misaligned") >= 0) {
                trapCause = 0;
                trapValue = next;
            } else if (errorText.indexOf("Illegal") < 0 &&
                errorText.indexOf("Unsupported") < 0 &&
                errorText.indexOf("privilege violation") < 0 &&
                errorText.indexOf("read-only CSR") < 0 &&
                errorText.indexOf("requires") < 0) {
                throw instructionError;
            }
            this._enterTrap(trapCause, trapValue, pc);
            next = this.pc;
            value = null;
        }
        if (value !== null && value !== undefined) this._write(rd, value);
        if ((next.lo & 1) !== 0) {
            this._enterTrap(0, next, pc);
            next = this.pc;
        }
        this.pc = next;
        if (this.trapCount === trapCountAtStart && !this._minstretWrittenThisStep) {
            this._setCSR(0xb02, W.add(this.csrs[0xb02] || W.create(0, 0), W.fromUnsigned32(1)));
        }
        this.steps++;
        return !this.halted;
    };
    RV64VM.prototype.run = function (maxSteps) {
        var limit = maxSteps || 100000, count = 0;
        while (!this.halted && count < limit) { this.step(); count++; }
        return { halted: this.halted, steps: count, pc: W.toHex(this.pc), output: this.output };
    };

    root.RV64VM = RV64VM;
}(this));
