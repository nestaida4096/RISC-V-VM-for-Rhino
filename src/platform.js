/*
 * Linux-oriented machine platform for RV32VM.
 *
 * Rhino ES5 only. Load after rv32.js.
 * Provides CLINT, PLIC, 16550 UART, byte-image loading and boot handoff helpers.
 * The CPU core must implement privilege/trap/CSR handling before Linux can boot.
 */
(function (root) {
    "use strict";

    function u32(v) { return v >>> 0; }
    function Platform(vm, options) {
        options = options || {};
        this.vm = vm;
        this.clintBase = u32(options.clintBase === undefined ? 0x02000000 : options.clintBase);
        this.plicBase = u32(options.plicBase === undefined ? 0x0c000000 : options.plicBase);
        this.uartBase = u32(options.uartBase === undefined ? 0x10000000 : options.uartBase);
        this.clockHz = options.clockHz || 10000000;
        this.instructionsPerTick = options.instructionsPerTick || 1;
        this.mtime = 0;
        this.mtimecmp = 0xffffffff;
        this.mtimecmpHi = 0xffffffff;
        this.supervisorTimerPending = false;
        this.msip = 0;
        this.plicPriority = {};
        this.plicPending = 0;
        this.plicInService = 0;
        this.plicEnable = [0, 0];
        this.plicThreshold = [0, 0];
        this.plicClaimed = [0, 0];
        this.plicExternalM = false;
        this.plicExternalS = false;
        this.uart = [0, 0, 0, 0, 0, 0, 0, 0];
        this.uartInput = [];
        this.uartHostInput = [];
        this.uartFCR = 0;
        this.uartLineStatusErrors = 0;
        this.uartTxInterruptPending = false;
        this.uartTxBusyTicks = 0;
        this.uartDLL = 1;
        this.uartDLM = 0;
        this.uart[5] = 0x60;
        this.uartOutput = "";
        this._installBus();
        vm.platform = this;
        vm.pendingInterrupts = vm.pendingInterrupts || 0;
    }

    Platform.prototype._installBus = function () {
        var vm = this.vm;
        var oldLoad8 = vm.load8;
        var oldLoad16 = vm.load16;
        var oldLoad32 = vm.load32;
        var oldStore8 = vm.store8;
        var oldStore16 = vm.store16;
        var oldStore32 = vm.store32;
        var p = this;

        function deviceRead(address) {
            var a = u32(address);
            if (a >= p.clintBase && a < p.clintBase + 0x10000) return p._clintRead(a - p.clintBase);
            if (a >= p.plicBase && a < p.plicBase + 0x400000) return p._plicRead(a - p.plicBase);
            if (a >= p.uartBase && a < p.uartBase + 8) return p._uartRead(a - p.uartBase);
            return null;
        }
        function deviceWrite(address, value) {
            var a = u32(address);
            if (a >= p.clintBase && a < p.clintBase + 0x10000) { p._clintWrite(a - p.clintBase, value); return true; }
            if (a >= p.plicBase && a < p.plicBase + 0x400000) { p._plicWrite(a - p.plicBase, value); return true; }
            if (a >= p.uartBase && a < p.uartBase + 8) { p._uartWrite(a - p.uartBase, value); return true; }
            return false;
        }

        vm.load8 = function (a) {
            var d = deviceRead(a);
            if (d !== null) return d & 255;
            return oldLoad8.call(vm, a);
        };
        vm.load16 = function (a) {
            var d = deviceRead(a);
            if (d !== null) return d & 65535;
            return oldLoad16.call(vm, a);
        };
        vm.load32 = function (a) {
            var d = deviceRead(a);
            if (d !== null) return d | 0;
            return oldLoad32.call(vm, a);
        };
        vm.store8 = function (a, v) {
            if (deviceWrite(a, v & 255)) return;
            oldStore8.call(vm, a, v);
        };
        vm.store16 = function (a, v) {
            if (deviceWrite(a, v & 65535)) return;
            oldStore16.call(vm, a, v);
        };
        vm.store32 = function (a, v) {
            if (deviceWrite(a, v >>> 0)) return;
            oldStore32.call(vm, a, v);
        };
    };

    Platform.prototype._clintRead = function (o) {
        if (o === 0) return this.msip;
        if (o === 0x4000) return this.mtimecmp >>> 0;
        if (o === 0x4004) return this.mtimecmpHi >>> 0;
        if (o === 0xbff8) return this.mtime >>> 0;
        if (o === 0xbffc) return Math.floor(this.mtime / 4294967296) >>> 0;
        return 0;
    };
    Platform.prototype._clintWrite = function (o, v) {
        v = u32(v);
        if (o === 0) this.msip = v & 1;
        else if (o === 0x4000) this.mtimecmp = v;
        else if (o === 0x4004) this.mtimecmpHi = v;
        else if (o === 0xbff8) this.mtime = (this.mtime - (this.mtime >>> 0)) + v;
        else if (o === 0xbffc) this.mtime = (v * 4294967296) + (this.mtime >>> 0);
        this._refreshInterrupts();
    };
    Platform.prototype._plicRead = function (o) {
        if (o === 0x1000) return this.plicPending;
        if (o >= 4 && o < 0x1000 && (o & 3) === 0) return this.plicPriority[o >>> 2] || 0;
        if (o >= 0x2000 && o < 0x2100) {
            var enableContext = Math.floor((o - 0x2000) / 0x80);
            if (enableContext < 2 && ((o - 0x2000) % 0x80) === 0) return this.plicEnable[enableContext];
        }
        if (o >= 0x200000 && o < 0x202000) {
            var context = Math.floor((o - 0x200000) / 0x1000);
            var register = (o - 0x200000) & 0xfff;
            if (context < 2 && register === 0) return this.plicThreshold[context];
            if (context < 2 && register === 4) {
                var id = this._nextPlicInterrupt(context);
                this.plicClaimed[context] = id;
                this.plicPending &= ~(1 << id);
                if (id) this.plicInService |= (1 << id);
                this._refreshInterrupts(true);
                return id;
            }
        }
        return 0;
    };
    Platform.prototype._plicWrite = function (o, v) {
        v = u32(v);
        if (o >= 4 && o < 0x1000 && (o & 3) === 0) this.plicPriority[o >>> 2] = v & 7;
        else if (o >= 0x2000 && o < 0x2100) {
            var enableContext = Math.floor((o - 0x2000) / 0x80);
            if (enableContext < 2 && ((o - 0x2000) % 0x80) === 0) this.plicEnable[enableContext] = v;
        } else if (o >= 0x200000 && o < 0x202000) {
            var context = Math.floor((o - 0x200000) / 0x1000);
            var register = (o - 0x200000) & 0xfff;
            if (context < 2 && register === 0) this.plicThreshold[context] = v;
            else if (context < 2 && register === 4 && v === this.plicClaimed[context]) {
                this.plicInService &= ~(1 << v);
                this.plicClaimed[context] = 0;
            }
        }
        this._refreshInterrupts(true);
    };
    Platform.prototype._nextPlicInterrupt = function (context) {
        var id, best = 0, priority = this.plicThreshold[context] || 0;
        for (id = 1; id < 32; id++) {
            if ((this.plicPending & this.plicEnable[context] & ~this.plicInService & (1 << id)) !== 0) {
                var p = this.plicPriority[id] || 0;
                if (p > priority) { best = id; priority = p; }
            }
        }
        return best;
    };
    Platform.prototype.raisePlicInterrupt = function (id) {
        if (id > 0 && id < 32) this.plicPending |= (1 << id);
        this._refreshInterrupts(true);
    };
    Platform.prototype._uartRead = function (r) {
        if (r === 0 && (this.uart[3] & 0x80)) return this.uartDLL;
        if (r === 1 && (this.uart[3] & 0x80)) return this.uartDLM;
        if (r === 0) {
            var received = this.uartInput.length ? this.uartInput.shift() : 0;
            this._refreshInterrupts(true);
            return received;
        }
        if (r === 2) {
            var fifoStatus = (this.uartFCR & 1) ? 0xc0 : 0;
            if (this.uartLineStatusErrors && (this.uart[1] & 4)) return fifoStatus | 0x06;
            if (this.uartInput.length && (this.uart[1] & 1)) return fifoStatus | 0x04;
            if (this.uartTxInterruptPending && (this.uart[1] & 2)) {
                this.uartTxInterruptPending = false;
                this._refreshInterrupts(true);
                return fifoStatus | 0x02;
            }
            return fifoStatus | 0x01;
        }
        if (r === 5) {
            var lineStatus = 0x60 | (this.uartInput.length ? 1 : 0) | this.uartLineStatusErrors;
            this.uartLineStatusErrors = 0;
            this._refreshInterrupts(true);
            return lineStatus;
        }
        return this.uart[r] || 0;
    };
    Platform.prototype._uartWrite = function (r, v) {
        v &= 255;
        if (r === 0 && (this.uart[3] & 0x80)) this.uartDLL = v;
        else if (r === 1 && (this.uart[3] & 0x80)) this.uartDLM = v;
        else if (r === 0) {
            var ch = String.fromCharCode(v);
            this.uartOutput += ch;
            this.vm.output += ch;
            if (this.vm.onOutput) this.vm.onOutput(ch);
            this.uartTxBusyTicks = 1;
            this.uartTxInterruptPending = false;
        } else if (r < 8) {
            this.uart[r] = v;
            if (r === 1) this.uartTxInterruptPending = !!((v & 2) && !this.uartTxBusyTicks);
            if (r === 2) {
                this.uartFCR = v & 0xc9;
                if (v & 2) this.uartInput = [];
                if (v & 4) this.uartTxInterruptPending = false;
            }
        }
        this._refreshInterrupts(true);
    };
    Platform.prototype._refreshInterrupts = function (refreshPlic) {
        if (refreshPlic) {
            if (((this.uartLineStatusErrors && (this.uart[1] & 4)) ||
                (this.uartInput.length && (this.uart[1] & 1)) ||
                (this.uartTxInterruptPending && (this.uart[1] & 2))) &&
                !(this.plicInService & (1 << 10))) this.plicPending |= (1 << 10);
            else this.plicPending &= ~(1 << 10);
            this.plicExternalM = !!this._nextPlicInterrupt(0);
            this.plicExternalS = !!this._nextPlicInterrupt(1);
        }
        var bits = this.vm.pendingInterrupts | 0;
        if (this.msip) bits |= (1 << 3); else bits &= ~(1 << 3);
        if (this.mtime >= this.mtimecmp + this.mtimecmpHi * 4294967296) bits |= (1 << 7);
        else bits &= ~(1 << 7);
        if (this.plicExternalM) bits |= (1 << 11); else bits &= ~(1 << 11);
        if (this.plicExternalS) bits |= (1 << 9); else bits &= ~(1 << 9);
        this.vm.pendingInterrupts = bits;
        if (this.vm.csrs) {
            if (this.supervisorTimerPending) this.vm.csrs.mip |= (1 << 5);
            else this.vm.csrs.mip &= ~(1 << 5);
        }
    };
    Platform.prototype.setSupervisorTimer = function (low, high) {
        this.mtimecmp = u32(low);
        this.mtimecmpHi = u32(high);
        this.supervisorTimerPending = false;
        this._refreshInterrupts(false);
    };
    Platform.prototype.handleMachineTimerInterrupt = function () {
        this.mtimecmp = 0xffffffff;
        this.mtimecmpHi = 0xffffffff;
        this.supervisorTimerPending = true;
        this._refreshInterrupts(false);
    };
    Platform.prototype.injectUartLineStatusError = function (mask) {
        this.uartLineStatusErrors |= mask & 0x1e;
        this._refreshInterrupts(true);
    };
    Platform.prototype.pushUartInput = function (text) {
        var i;
        for (i = 0; i < text.length; i++) {
            this.uartHostInput.push(text.charCodeAt(i) & 255);
        }
    };
    Platform.prototype.tick = function (instructions) {
        var refreshPlic = false;
        this.mtime += (instructions === undefined ? this.instructionsPerTick : instructions);
        if (this.uartHostInput.length) {
            var receiveCapacity = (this.uartFCR & 1) ? 16 : 1;
            if (this.uartInput.length < receiveCapacity) {
                this.uartInput.push(this.uartHostInput.shift());
                refreshPlic = true;
            }
        }
        if (this.uartTxBusyTicks > 0) {
            this.uartTxBusyTicks--;
            if (this.uartTxBusyTicks === 0 && (this.uart[1] & 2)) {
                this.uartTxInterruptPending = true;
                refreshPlic = true;
            }
        }
        this._refreshInterrupts(refreshPlic);
    };
    Platform.prototype.loadBytes = function (address, bytes) {
        if (this.vm.loadBytes) return this.vm.loadBytes(address, bytes);
        var i;
        for (i = 0; i < bytes.length; i++) this.vm.store8(u32(address + i), bytes[i]);
        return u32(address + bytes.length);
    };
    Platform.prototype.loadELF32 = function (bytes, loadBias) {
        function u16(o) { return (bytes[o] | (bytes[o + 1] << 8)) >>> 0; }
        function u32le(o) {
            return (bytes[o] | (bytes[o + 1] << 8) |
                (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
        }
        if (!bytes || bytes.length < 52 || bytes[0] !== 0x7f ||
            bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46 ||
            bytes[4] !== 1 || bytes[5] !== 1) {
            throw new Error("Expected a little-endian ELF32 image");
        }
        if (u16(18) !== 243) throw new Error("ELF machine is not RISC-V");
        if (u16(16) !== 2) throw new Error("Only fixed-address ELF32 executables are supported");
        var entry = (u32le(24) + (loadBias || 0)) >>> 0;
        var phoff = u32le(28);
        var phentsize = u16(42);
        var phnum = u16(44);
        var loaded = [];
        var i, p, type, offset, vaddr, paddr, filesz, memsz, target, j;
        if (phentsize < 32 || phoff + phentsize * phnum > bytes.length) {
            throw new Error("ELF program header table is invalid");
        }
        for (i = 0; i < phnum; i++) {
            p = phoff + i * phentsize;
            type = u32le(p);
            if (type !== 1) continue;
            offset = u32le(p + 4);
            vaddr = u32le(p + 8);
            paddr = u32le(p + 12);
            filesz = u32le(p + 16);
            memsz = u32le(p + 20);
            target = ((paddr || vaddr) + (loadBias || 0)) >>> 0;
            if (filesz > memsz || offset + filesz > bytes.length ||
                target < this.vm.ramBase || target + memsz > this.vm.ramBase + this.vm.ramSize) {
                throw new Error("ELF PT_LOAD segment is outside the input or guest RAM");
            }
            for (j = 0; j < filesz; j++) this.vm.store8((target + j) >>> 0, bytes[offset + j]);
            for (j = filesz; j < memsz; j++) this.vm.store8((target + j) >>> 0, 0);
            loaded.push({ address: target, fileSize: filesz, memorySize: memsz });
        }
        if (!loaded.length) throw new Error("ELF contains no PT_LOAD segments");
        return { entry: entry, segments: loaded };
    };

    Platform.prototype.loadWords = function (address, words) {
        var i;
        for (i = 0; i < words.length; i++) this.vm.store32(u32(address + i * 4), words[i]);
        return u32(address + words.length * 4);
    };
    Platform.prototype.bootLinux = function (kernelAddress, dtbAddress, initrdStart, initrdEnd) {
        var vm = this.vm;
        var registerIndex;
        vm.pc = u32(kernelAddress);
        for (registerIndex = 0; registerIndex < 32; registerIndex++) vm.regs[registerIndex] = 0;
        vm.regs[10] = 0;
        vm.regs[11] = u32(dtbAddress);
        vm.regs[12] = 0;
        vm.regs[0] = 0;
        vm.halted = false;
        vm.steps = 0;
        vm.output = "";
        vm.pendingInterrupts = 0;
        this.mtime = 0;
        this.mtimecmp = 0xffffffff;
        this.mtimecmpHi = 0xffffffff;
        this.supervisorTimerPending = false;
        this.msip = 0;
        this.plicPriority = {};
        this.plicPending = 0;
        this.plicInService = 0;
        this.plicEnable = [0, 0];
        this.plicThreshold = [0, 0];
        this.plicClaimed = [0, 0];
        this.plicExternalM = false;
        this.plicExternalS = false;
        this.uart = [0, 0, 0, 0, 0, 0, 0, 0];
        this.uart[5] = 0x60;
        this.uartInput = [];
        this.uartHostInput = [];
        this.uartFCR = 0;
        this.uartLineStatusErrors = 0;
        this.uartTxInterruptPending = false;
        this.uartTxBusyTicks = 0;
        this.uartDLL = 1;
        this.uartDLM = 0;
        this.uartOutput = "";
        if (vm.csrs) {
            vm.privilege = 1;
            vm.csrs.mstatus = (1 << 7);
            vm.csrs.medeleg = 0x0000b1ff;
            vm.csrs.mideleg = (1 << 1) | (1 << 5) | (1 << 9);
            vm.csrs.mie = (1 << 7);
            vm.csrs.mip = 0;
            vm.csrs.satp = 0;
            vm.csrs.mcounteren = 7;
            vm.csrs.scounteren = 7;
            vm.csrs.mcountinhibit = 0;
            vm.csrs.menvcfg = 0;
            vm.csrs.senvcfg = 0;
            vm.csrs.cycle = 0;
            vm.csrs.time = 0;
            vm.csrs.instret = 0;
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
            vm.reservation = -1;
            vm.tlb = {};
            this._refreshInterrupts(true);
        }
        vm.bootInfo = {
            hartId: 0,
            dtbAddress: u32(dtbAddress),
            initrdStart: initrdStart === undefined ? 0 : u32(initrdStart),
            initrdEnd: initrdEnd === undefined ? 0 : u32(initrdEnd),
            entry: u32(kernelAddress),
            requiredPrivilege: "S"
        };
        return vm.bootInfo;
    };

    root.RV32Platform = Platform;
}(this));
