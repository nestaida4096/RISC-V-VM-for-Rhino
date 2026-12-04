/*
 * RV32 privileged and M-extension instruction layer.
 *
 * Load after rv32.js and before platform.js / sbi.js.
 * Implements M-extension arithmetic, machine/supervisor CSR state, ECALL,
 * MRET/SRET, WFI and SFENCE.VMA. This layer is deliberately ES5-only.
 */
(function (root) {
    "use strict";

    function mulHighUnsigned(a, b) {
        var a0 = a & 65535, a1 = a >>> 16;
        var b0 = b & 65535, b1 = b >>> 16;
        var p0 = a0 * b0;
        var p1 = a0 * b1;
        var p2 = a1 * b0;
        var p3 = a1 * b1;
        var carry = Math.floor(p0 / 65536) + (p1 & 65535) + (p2 & 65535);
        return (p3 + Math.floor(p1 / 65536) + Math.floor(p2 / 65536) +
            Math.floor(carry / 65536)) >>> 0;
    }
    function mulHighSigned(a, b, unsignedA, unsignedB) {
        var ua = a >>> 0, ub = b >>> 0;
        var hi = mulHighUnsigned(ua, ub);
        if (!unsignedA && a < 0) hi = (hi - ub) >>> 0;
        if (!unsignedB && b < 0) hi = (hi - ua) >>> 0;
        return hi | 0;
    }
    function sdiv(a, b) {
        if (b === 0) return -1;
        if (a === -2147483648 && b === -1) return -2147483648;
        return (a / b) | 0;
    }
    function udiv(a, b) {
        if ((b >>> 0) === 0) return -1;
        return Math.floor((a >>> 0) / (b >>> 0)) | 0;
    }
    function srem(a, b) {
        if (b === 0) return a | 0;
        if (a === -2147483648 && b === -1) return 0;
        return (a % b) | 0;
    }
    function urem(a, b) {
        if ((b >>> 0) === 0) return a | 0;
        return ((a >>> 0) % (b >>> 0)) | 0;
    }

    function install(vm) {
        if (vm._privilegedLayerInstalled) return vm;
        vm._privilegedLayerInstalled = true;
        vm.privilege = 3; // M-mode
        vm.csrs = {};
        vm.csrs.mstatus = 0;
        vm.csrs.misa = 0x40001105; // RV32, IMA + C
        vm.csrs.medeleg = 0x0000b1ff;
        vm.csrs.mideleg = (1 << 1) | (1 << 5) | (1 << 9);
        vm.csrs.mie = 0;
        vm.csrs.mip = 0;
        vm.csrs.mtvec = 0;
        vm.csrs.stvec = 0;
        vm.csrs.mscratch = 0;
        vm.csrs.sscratch = 0;
        vm.csrs.mepc = 0;
        vm.csrs.sepc = 0;
        vm.csrs.mcause = 0;
        vm.csrs.scause = 0;
        vm.csrs.mtval = 0;
        vm.csrs.stval = 0;
        vm.csrs.satp = 0;
        vm.csrs.mcounteren = 0;
        vm.csrs.scounteren = 0;
        vm.csrs.mcountinhibit = 0;
        vm.csrs.mvendorid = 0;
        vm.csrs.marchid = 0;
        vm.csrs.mimpid = 0;
        vm.csrs.mhartid = 0;
        vm.csrs.mconfigptr = 0;
        vm.csrs.menvcfg = 0;
        vm.csrs.senvcfg = 0;
        vm.csrs.cycle = 0;
        vm.csrs.time = 0;
        vm.csrs.instret = 0;
        vm.reservation = -1;

        var oldStep = vm.step;
        var oldRun = vm.run;

        vm._isCSRImplemented = function (csr) {
            return csr === 0x100 || csr === 0x104 || csr === 0x105 ||
                csr === 0x106 || csr === 0x10a ||
                csr === 0x140 || csr === 0x141 || csr === 0x142 ||
                csr === 0x143 || csr === 0x144 || csr === 0x180 ||
                csr === 0x300 || csr === 0x301 || csr === 0x302 ||
                csr === 0x303 || csr === 0x304 || csr === 0x305 ||
                csr === 0x306 || csr === 0x30a || csr === 0x320 ||
                csr === 0x340 || csr === 0x341 || csr === 0x342 ||
                csr === 0x343 || csr === 0x344 ||
                csr === 0xb00 || csr === 0xb02 ||
                csr === 0xb80 || csr === 0xb82 ||
                (csr >= 0xc00 && csr <= 0xc02) ||
                (csr >= 0xc80 && csr <= 0xc82) ||
                (csr >= 0xf11 && csr <= 0xf15);
        };
        var csrPropertyNames = {};
        csrPropertyNames[0x300] = "mstatus";
        csrPropertyNames[0x301] = "misa";
        csrPropertyNames[0x302] = "medeleg";
        csrPropertyNames[0x303] = "mideleg";
        csrPropertyNames[0x105] = "stvec";
        csrPropertyNames[0x106] = "scounteren";
        csrPropertyNames[0x10a] = "senvcfg";
        csrPropertyNames[0x140] = "sscratch";
        csrPropertyNames[0x141] = "sepc";
        csrPropertyNames[0x142] = "scause";
        csrPropertyNames[0x143] = "stval";
        csrPropertyNames[0x304] = "mie";
        csrPropertyNames[0x305] = "mtvec";
        csrPropertyNames[0x306] = "mcounteren";
        csrPropertyNames[0x30a] = "menvcfg";
        csrPropertyNames[0x320] = "mcountinhibit";
        csrPropertyNames[0x340] = "mscratch";
        csrPropertyNames[0x341] = "mepc";
        csrPropertyNames[0x342] = "mcause";
        csrPropertyNames[0x343] = "mtval";
        csrPropertyNames[0xf11] = "mvendorid";
        csrPropertyNames[0xf12] = "marchid";
        csrPropertyNames[0xf13] = "mimpid";
        csrPropertyNames[0xf14] = "mhartid";
        csrPropertyNames[0xf15] = "mconfigptr";

        vm._readCSR = function (csr) {
            var s = this.csrs;
            var property = csrPropertyNames[csr];
            if (property && s[property] !== undefined) return s[property] | 0;
            if (csr === 0x100) return s.mstatus & 0x000c0122; // sstatus view
            if (csr === 0x104) return s.mie & s.mideleg;
            if (csr === 0x144) return (s.mip | (this.pendingInterrupts || 0)) & s.mideleg;
            if (csr === 0x344) return s.mip | (this.pendingInterrupts || 0);
            if (csr === 0x180) return s.satp;
            if (csr === 0xc00 || csr === 0xb00) return s.cycle | 0;
            if (csr === 0xc01) return (this.platform ? this.platform.mtime : s.time) | 0;
            if (csr === 0xc02 || csr === 0xb02) return s.instret | 0;
            if (csr === 0xc80 || csr === 0xb80) return Math.floor(s.cycle / 4294967296) | 0;
            if (csr === 0xc81) return Math.floor((this.platform ? this.platform.mtime : s.time) / 4294967296) | 0;
            if (csr === 0xc82 || csr === 0xb82) return Math.floor(s.instret / 4294967296) | 0;
            if (s[csr] !== undefined) return s[csr] | 0;
            return 0;
        };
        vm._writeCSR = function (csr, value) {
            var s = this.csrs;
            value |= 0;
            if (csr === 0x100) {
                s.mstatus = (s.mstatus & ~0x000c0122) | (value & 0x000c0122);
                return;
            }
            if (csr === 0x104) { s.mie = (s.mie & ~s.mideleg) | (value & s.mideleg); return; }
            if (csr === 0x144) { s.mip = (s.mip & ~(1 << 1)) | (value & (1 << 1)); return; }
            if (csr === 0x180) {
                s.satp = (value >>> 31) ? value : 0;
                this.tlb = {};
                return;
            }
            if (csr === 0x300) {
                s.mstatus = value & 0x007e19aa;
                if (((s.mstatus >>> 11) & 3) === 2) s.mstatus &= ~(3 << 11);
                return;
            }
            if (csr === 0x301) return; // misa is read-only
            if (csr === 0x302) { s.medeleg = value & 0x0000b1ff; return; }
            if (csr === 0x303) { s.mideleg = value & ((1 << 1) | (1 << 5) | (1 << 9)); return; }
            if (csr === 0x305) {
                s.mtvec = (value & ~3) | ((value & 3) === 1 ? 1 : 0);
                return;
            }
            if (csr === 0x105) {
                s.stvec = (value & ~3) | ((value & 3) === 1 ? 1 : 0);
                return;
            }
            if (csr === 0x341) { s.mepc = value & ~1; return; }
            if (csr === 0x141) { s.sepc = value & ~1; return; }
            if (csr === 0x344) {
                s.mip = (s.mip & ~(1 << 1)) | (value & (1 << 1));
                return;
            }
            if (csr === 0xb00 || csr === 0xb02 || csr === 0xb80 || csr === 0xb82 ||
                csr === 0xc00 || csr === 0xc01 || csr === 0xc02 ||
                csr === 0xc80 || csr === 0xc81 || csr === 0xc82) return;
            var property = csrPropertyNames[csr];
            if (property) {
                s[property] = value;
                return;
            }
            s[csr] = value;
        };
        vm._takeTrap = function (cause, value, interrupt) {
            var s = this.csrs;
            var delegated = this.privilege <= 1 &&
                (interrupt ? ((s.mideleg >>> cause) & 1) : ((s.medeleg >>> cause) & 1));
            var status = s.mstatus;
            if (delegated) {
                s.sepc = this.pc & 0xfffffffe;
                s.scause = ((interrupt ? 0x80000000 : 0) | cause) | 0;
                s.stval = value | 0;
                s.mstatus = (status & ~(1 << 8)) | ((this.privilege & 1) << 8);
                s.mstatus = (s.mstatus & ~(1 << 5)) | (((status >>> 1) & 1) << 5);
                s.mstatus &= ~(1 << 1);
                this.privilege = 1;
                this.pc = ((s.stvec & ~3) + (interrupt && (s.stvec & 3) === 1 ? cause * 4 : 0)) >>> 0;
            } else {
                s.mepc = this.pc & 0xfffffffe;
                s.mcause = ((interrupt ? 0x80000000 : 0) | cause) | 0;
                s.mtval = value | 0;
                s.mstatus = (status & ~(3 << 11)) | ((this.privilege & 3) << 11);
                s.mstatus = (s.mstatus & ~(1 << 7)) | (((status >>> 3) & 1) << 7);
                s.mstatus &= ~(1 << 3);
                this.privilege = 3;
                this.pc = ((s.mtvec & ~3) + (interrupt && (s.mtvec & 3) === 1 ? cause * 4 : 0)) >>> 0;
            }
        };

        var interruptCandidates = [11, 3, 7, 9, 1, 5];
        vm._checkInterrupt = function () {
            var pending = ((this.pendingInterrupts || 0) | this.csrs.mip) & 0x00000aaa;
            var enabled = pending & this.csrs.mie;
            var candidates = interruptCandidates;
            var i, cause, delegated, globalEnabled;
            for (i = 0; i < candidates.length; i++) {
                cause = candidates[i];
                if (!(enabled & (1 << cause))) continue;
                delegated = (this.csrs.mideleg & (1 << cause)) !== 0 && this.privilege !== 3;
                globalEnabled = delegated ?
                    (this.privilege < 1 || (this.privilege === 1 && (this.csrs.mstatus & (1 << 1)))) :
                    (this.privilege < 3 || (this.privilege === 3 && (this.csrs.mstatus & (1 << 3))));
                if (globalEnabled) {
                    if (cause === 7 && this.privilege < 3 &&
                        this.sbi && this.platform &&
                        this.platform.handleMachineTimerInterrupt) {
                        this.platform.handleMachineTimerInterrupt();
                        return true;
                    }
                    this._takeTrap(cause, 0, true);
                    return true;
                }
            }
            return false;
        };

        vm.step = function () {
            if (this.halted) return false;
            if (this._checkInterrupt()) {
                this.steps++;
                this.csrs.cycle++;
                this.csrs.time++;
                if (this.platform) this.platform.tick(1);
                return true;
            }
            var pc = this.pc >>> 0;
            var ins;
            try {
                ins = this._fetchInstruction();
            } catch (fetchError) {
                if (fetchError && fetchError.rv32PageFault) {
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                if (fetchError && fetchError.rv32MisalignedFault !== undefined) {
                    this._takeTrap(fetchError.rv32MisalignedFault, fetchError.rv32FaultAddress, false);
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                if (fetchError && fetchError.rv32AccessFault) {
                    this._takeTrap(fetchError.rv32AccessFault, fetchError.rv32FaultAddress, false);
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                throw fetchError;
            }
            var opcode = ins & 127;
            var rd = (ins >>> 7) & 31;
            var f3 = (ins >>> 12) & 7;
            var rs1 = (ins >>> 15) & 31;
            var rs2 = (ins >>> 20) & 31;
            var f7 = ins >>> 25;
            var a = this.regs[rs1] | 0;
            var b = this.regs[rs2] | 0;
            var instructionLength = this._currentInstructionLength || 4;
            var next = (pc + instructionLength) >>> 0;
            var value, csr, old, source, operation;

            if (opcode === 0x2f) { // A extension, single-hart atomic word operations
                var amoFunct5 = (ins >>> 27) & 31;
                var atomicAddress = a >>> 0;
                var atomicPhysical, prior, replacement;
                var validAmo = amoFunct5 === 0 || amoFunct5 === 1 ||
                    amoFunct5 === 2 || amoFunct5 === 3 || amoFunct5 === 4 ||
                    amoFunct5 === 8 || amoFunct5 === 12 || amoFunct5 === 16 ||
                    amoFunct5 === 20 || amoFunct5 === 24 || amoFunct5 === 28;
                try {
                    if (f3 !== 2 || !validAmo || (amoFunct5 === 2 && rs2 !== 0)) {
                        this._takeTrap(2, ins, false);
                        this.steps++;
                        this.csrs.cycle++;
                        this.csrs.time++;
                        if (this.platform) this.platform.tick(1);
                        return true;
                    } else if (atomicAddress & 3) {
                        this._takeTrap(6, atomicAddress, false);
                        this.steps++;
                        this.csrs.cycle++;
                        this.csrs.time++;
                        if (this.platform) this.platform.tick(1);
                        return true;
                    } else {
                        var atomicAccess = amoFunct5 === 2 ? "load" :
                            (amoFunct5 === 3 ? "store" : "amo");
                        atomicPhysical = this.translateAddress ?
                            this.translateAddress(atomicAddress, atomicAccess) : atomicAddress;
                        if (amoFunct5 === 2) { // LR.W
                            prior = this.load32(atomicAddress);
                            this.reservation = atomicPhysical;
                            this._write(rd, prior);
                        } else if (amoFunct5 === 3) { // SC.W
                            atomicPhysical = this.translateAddress ?
                                this.translateAddress(atomicAddress, "store") : atomicAddress;
                            if (this.reservation === atomicPhysical) {
                                this.store32(atomicAddress, b);
                                this._write(rd, 0);
                            } else this._write(rd, 1);
                            this.reservation = -1;
                        } else {
                            prior = this.load32(atomicAddress) | 0;
                            if (amoFunct5 === 0) replacement = (prior + b) | 0;
                            else if (amoFunct5 === 1) replacement = b;
                            else if (amoFunct5 === 4) replacement = prior ^ b;
                            else if (amoFunct5 === 8) replacement = prior | b;
                            else if (amoFunct5 === 12) replacement = prior & b;
                            else if (amoFunct5 === 16) replacement = prior < b ? prior : b;
                            else if (amoFunct5 === 20) replacement = prior > b ? prior : b;
                            else if (amoFunct5 === 24) replacement = (prior >>> 0) < (b >>> 0) ? prior : b;
                            else if (amoFunct5 === 28) replacement = (prior >>> 0) > (b >>> 0) ? prior : b;
                            this.store32(atomicAddress, replacement);
                            this._write(rd, prior);
                            this.reservation = -1;
                        }
                    }
                } catch (atomicError) {
                    if (atomicError && atomicError.rv32PageFault) {
                        this.steps++;
                        this.csrs.cycle++;
                        this.csrs.time++;
                        if (this.platform) this.platform.tick(1);
                        return true;
                    }
                    if (atomicError && atomicError.rv32MisalignedFault !== undefined) {
                        this._takeTrap(atomicError.rv32MisalignedFault, atomicError.rv32FaultAddress, false);
                        this.steps++;
                        this.csrs.cycle++;
                        this.csrs.time++;
                        if (this.platform) this.platform.tick(1);
                        return true;
                    }
                    if (atomicError && atomicError.rv32AccessFault) {
                        this._takeTrap(atomicError.rv32AccessFault, atomicError.rv32FaultAddress, false);
                        this.steps++;
                        this.csrs.cycle++;
                        this.csrs.time++;
                        if (this.platform) this.platform.tick(1);
                        return true;
                    }
                    throw atomicError;
                }
                this.pc = next;
                this.steps++;
                this.csrs.instret++;
                this.csrs.cycle++;
                this.csrs.time++;
                if (this.platform) this.platform.tick(1);
                return true;
            }

            if (opcode === 0x33 && f7 === 1) {
                if (f3 === 0) value = (((a & 65535) * (b & 65535)) +
                    ((((a >>> 16) * (b & 65535) + (b >>> 16) * (a & 65535)) << 16))) | 0;
                else if (f3 === 1) value = mulHighSigned(a, b, false, false);
                else if (f3 === 2) value = mulHighSigned(a, b, false, true);
                else if (f3 === 3) value = mulHighSigned(a, b, true, true);
                else if (f3 === 4) value = sdiv(a, b);
                else if (f3 === 5) value = udiv(a, b);
                else if (f3 === 6) value = srem(a, b);
                else if (f3 === 7) value = urem(a, b);
                this._write(rd, value);
                this.pc = next;
                this.steps++;
                this.csrs.instret++;
                this.csrs.cycle++;
                this.csrs.time++;
                if (this.platform) this.platform.tick(1);
                return true;
            }

            if (opcode === 0x73) {
                var systemTrap = false;
                if (ins === 0x30200073) { // MRET
                    if (this.privilege !== 3) {
                        this._takeTrap(2, ins, false);
                        next = this.pc;
                        systemTrap = true;
                    } else {
                        var mp = (this.csrs.mstatus >>> 11) & 3;
                        var ms = this.csrs.mstatus;
                        this.csrs.mstatus = ms & ~(3 << 11);
                        this.csrs.mstatus = (this.csrs.mstatus & ~(1 << 3)) | (((ms >>> 7) & 1) << 3);
                        this.csrs.mstatus |= 1 << 7;
                        if (mp !== 3) this.csrs.mstatus &= ~(1 << 17);
                        this.privilege = mp;
                        next = this.csrs.mepc >>> 0;
                    }
                } else if (ins === 0x10200073) { // SRET
                    if (this.privilege < 1 ||
                        (this.privilege === 1 && (this.csrs.mstatus & (1 << 22)))) {
                        this._takeTrap(2, ins, false);
                        next = this.pc;
                        systemTrap = true;
                    } else {
                        var ss = this.csrs.mstatus;
                        var spp = (ss >>> 8) & 1;
                        this.csrs.mstatus = ss & ~(1 << 8);
                        this.csrs.mstatus = (this.csrs.mstatus & ~(1 << 1)) | (((ss >>> 5) & 1) << 1);
                        this.csrs.mstatus |= 1 << 5;
                        this.privilege = spp;
                        next = this.csrs.sepc >>> 0;
                    }
                } else if (ins === 0x10500073) { // WFI
                    if (this.privilege === 0 ||
                        (this.privilege === 1 && (this.csrs.mstatus & (1 << 21)))) {
                        this._takeTrap(2, ins, false);
                        next = this.pc;
                        systemTrap = true;
                    }
                } else if (ins === 0x00100073) { // EBREAK
                    this._takeTrap(3, this.pc, false);
                    next = this.pc;
                    systemTrap = true;
                } else if ((ins & 0xfe007fff) === 0x12000073) { // SFENCE.VMA
                    if (this.privilege < 1 ||
                        (this.privilege === 1 && (this.csrs.mstatus & (1 << 20)))) {
                        this._takeTrap(2, ins, false);
                        next = this.pc;
                        systemTrap = true;
                    } else this.tlb = {};
                } else if (f3 !== 0) { // Zicsr
                    csr = ins >>> 20;
                    source = (f3 & 4) ? rs1 : a;
                    operation = f3 & 3;
                    var validCsrOp = operation >= 1 && operation <= 3 &&
                        (f3 === 1 || f3 === 2 || f3 === 3 ||
                         f3 === 5 || f3 === 6 || f3 === 7);
                    var writeRequested = f3 === 1 || f3 === 5 || source !== 0;
                    var counterCsr = (csr >= 0xc00 && csr <= 0xc02) ||
                        (csr >= 0xc80 && csr <= 0xc82);
                    var counterBit = csr === 0xc00 || csr === 0xc80 ? 0 :
                        (csr === 0xc01 || csr === 0xc81 ? 1 : 2);
                    var counterDenied = counterCsr && this.privilege < 3 &&
                        !(this.csrs.mcounteren & (1 << counterBit));
                    if (this.privilege === 0 && counterCsr &&
                        !(this.csrs.scounteren & (1 << counterBit))) counterDenied = true;
                    if (!validCsrOp || !this._isCSRImplemented(csr) ||
                        ((csr >>> 8) & 3) > this.privilege ||
                        counterDenied ||
                        (this.privilege === 1 && csr === 0x180 &&
                            (this.csrs.mstatus & (1 << 20))) ||
                        (writeRequested && ((csr >>> 10) & 3) === 3)) {
                        this._takeTrap(2, ins, false);
                        next = this.pc;
                        systemTrap = true;
                    } else {
                        old = this._readCSR(csr);
                        if (operation === 1) value = source;
                        else if (operation === 2) value = old | source;
                        else value = old & ~source;
                        if (writeRequested) this._writeCSR(csr, value);
                        this._write(rd, old);
                    }
                } else if (ins === 0x00000073) { // ECALL
                    if (this.privilege === 1 && this.sbi) {
                        this._takeTrap(9, 0, false);
                        this.csrs.mepc = next;
                        this.sbi.handleEcall();
                        systemTrap = true;
                        if (!this.halted) {
                            var returnStatus = this.csrs.mstatus;
                            var returnPrivilege = (returnStatus >>> 11) & 3;
                            this.csrs.mstatus = returnStatus & ~(3 << 11);
                            this.csrs.mstatus = (this.csrs.mstatus & ~(1 << 3)) |
                                (((returnStatus >>> 7) & 1) << 3);
                            this.csrs.mstatus |= 1 << 7;
                            this.privilege = returnPrivilege;
                            next = this.csrs.mepc >>> 0;
                        } else next = this.pc;
                    } else {
                        this._takeTrap(this.privilege === 0 ? 8 :
                            (this.privilege === 1 ? 9 : 11), 0, false);
                        next = this.pc;
                        systemTrap = true;
                    }
                } else {
                    this._takeTrap(2, ins, false);
                    next = this.pc;
                    systemTrap = true;
                }
                this.pc = next;
                this.steps++;
                if (!systemTrap) this.csrs.instret++;
                this.csrs.cycle++;
                this.csrs.time++;
                if (this.platform) this.platform.tick(1);
                return !this.halted;
            }

            var result;
            this._prefetchedInstruction = ins;
            this._prefetchedInstructionLength = instructionLength;
            try {
                result = oldStep.call(this);
            } catch (executionError) {
                this._prefetchedInstruction = undefined;
                this._prefetchedInstructionLength = undefined;
                if (executionError && executionError.rv32PageFault) {
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                if (executionError && executionError.rv32MisalignedFault !== undefined) {
                    this._takeTrap(executionError.rv32MisalignedFault, executionError.rv32FaultAddress, false);
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                if (executionError && executionError.rv32AccessFault) {
                    this._takeTrap(executionError.rv32AccessFault, executionError.rv32FaultAddress, false);
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                if (executionError && /^(Illegal|Unsupported opcode)/.test(executionError.message || "")) {
                    this._takeTrap(2, this._currentInstructionLength === 2 ? this._currentRawInstruction : ins, false);
                    this.steps++;
                    this.csrs.cycle++;
                    this.csrs.time++;
                    if (this.platform) this.platform.tick(1);
                    return true;
                }
                throw executionError;
            }
            if (result) this.csrs.instret++;
            this.csrs.cycle++;
            this.csrs.time++;
            if (this.platform) this.platform.tick(1);
            return result;
        };

        vm.run = function (maxSteps) {
            var limit = maxSteps || 100000;
            var count = 0;
            while (!this.halted && count < limit) {
                this.step();
                count++;
            }
            return { halted: this.halted, steps: count, pc: this.pc >>> 0,
                output: this.output, privilege: this.privilege };
        };
        vm._baseRun = oldRun;
        return vm;
    }

    root.RV32Privileged = { install: install };
}(this));
