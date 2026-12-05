/*
 * Minimal SBI firmware service layer for the Rhino RV32 machine.
 *
 * ES5 / Rhino only. The privileged CPU core should call handleEcall() when
 * an ECALL is trapped from S-mode into M-mode. Return true when handled.
 */
(function (root) {
    "use strict";

    var SBI_EXT_BASE = 0x10;
    var SBI_EXT_TIME = 0x54494d45;
    var SBI_EXT_SRST = 0x53525354;
    var SBI_EXT_IPI = 0x735049;
    var SBI_EXT_RFENCE = 0x52464e43;
    var SBI_SUCCESS = 0;
    var SBI_ERR_NOT_SUPPORTED = -2;
    var SBI_ERR_INVALID_PARAM = -3;

    function SBIFirmware(vm, platform, options) {
        this.vm = vm;
        this.platform = platform;
        this.options = options || {};
        this.shutdown = false;
        this.shutdownReason = 0;
        this.resetType = 0;
        this.consoleInput = [];
        vm.sbi = this;
    }
    SBIFirmware.prototype._ret = function (error, value) {
        this.vm.regs[10] = error | 0;
        this.vm.regs[11] = value | 0;
    };
    SBIFirmware.prototype.handleEcall = function () {
        var vm = this.vm;
        var ext = vm.regs[17] >>> 0;
        var fid = vm.regs[16] >>> 0;
        var arg0 = vm.regs[10] >>> 0;
        var arg1 = vm.regs[11] >>> 0;
        var arg2 = vm.regs[12] >>> 0;

        if (ext === 0x00) { // Legacy SBI set_timer
            if (this.platform) {
                this.platform.setSupervisorTimer(arg0, arg1);
                this._ret(0, 0);
            } else this._ret(SBI_ERR_NOT_SUPPORTED, 0);
            return true;
        }
        if (ext === 0x01) { // Legacy SBI console putchar
            if (this.platform) this.platform._uartWrite(0, arg0 & 255);
            this._ret(0, 0);
            return true;
        }
        if (ext === 0x02) { // Legacy console getchar
            this._ret(this.consoleInput.length ? this.consoleInput.shift() : -1, 0);
            return true;
        }
        if (ext === 0x03) { // Legacy SBI clear_ipi
            vm.csrs.mip &= ~(1 << 1);
            this._ret(0, 0);
            return true;
        }
        if (ext === 0x08) { // Legacy SBI shutdown
            this.shutdown = true;
            this.shutdownReason = 0;
            this.resetType = 0;
            vm.halted = true;
            this._ret(0, 0);
            return true;
        }
        if (ext === SBI_EXT_BASE) {
            if (fid === 0) this._ret(SBI_SUCCESS, 2); // SBI spec version 0.2
            else if (fid === 1) this._ret(SBI_SUCCESS, 0x52564953); // "RVIS"
            else if (fid === 2) this._ret(SBI_SUCCESS, 1);
            else if (fid === 3) {
                var probed = arg0 === SBI_EXT_BASE || arg0 === SBI_EXT_TIME ||
                    arg0 === SBI_EXT_SRST || arg0 === SBI_EXT_IPI ||
                    arg0 === SBI_EXT_RFENCE;
                this._ret(SBI_SUCCESS, probed ? 1 : 0);
            }
            else if (fid === 4 || fid === 5 || fid === 6) this._ret(SBI_SUCCESS, 0);
            else this._ret(SBI_ERR_NOT_SUPPORTED, 0);
            return true;
        }
        if (ext === SBI_EXT_TIME && fid === 0) {
            if (!this.platform) this._ret(SBI_ERR_NOT_SUPPORTED, 0);
            else {
                this.platform.setSupervisorTimer(arg0, arg1);
                this._ret(SBI_SUCCESS, 0);
            }
            return true;
        }
        if (ext === SBI_EXT_IPI && fid === 0) {
            if (arg1 === 0 && (arg0 & 1)) {
                vm.csrs.mip |= (1 << 1);
            }
            this._ret(SBI_SUCCESS, 0);
            return true;
        }
        if (ext === SBI_EXT_RFENCE && fid >= 0 && fid <= 2) {
            if (arg1 === 0 && (arg0 & 1) && (fid === 1 || fid === 2)) {
                if (vm.flushTLB) vm.flushTLB();
                else vm.tlb = {};
            }
            this._ret(SBI_SUCCESS, 0);
            return true;
        }
        if (ext === SBI_EXT_SRST && fid === 0) {
            if (arg0 > 2 || arg1 > 1) this._ret(SBI_ERR_INVALID_PARAM, 0);
            else {
                this.shutdown = true;
                this.resetType = arg0;
                this.shutdownReason = arg1;
                vm.halted = true;
                this._ret(SBI_SUCCESS, 0);
            }
            return true;
        }
        this._ret(SBI_ERR_NOT_SUPPORTED, 0);
        return true;
    };
    SBIFirmware.prototype.pushConsoleInput = function (text) {
        var i;
        for (i = 0; i < text.length; i++) this.consoleInput.push(text.charCodeAt(i) & 255);
    };

    root.RVBISBI = {
        Firmware: SBIFirmware,
        EXT_BASE: SBI_EXT_BASE,
        EXT_TIME: SBI_EXT_TIME,
        EXT_SRST: SBI_EXT_SRST,
        EXT_IPI: SBI_EXT_IPI,
        EXT_RFENCE: SBI_EXT_RFENCE
    };
}(this));
