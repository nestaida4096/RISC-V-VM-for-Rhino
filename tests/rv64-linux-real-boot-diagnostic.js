/*
 * Real Linux Image + upstream OpenSBI boot diagnostic.
 *
 * Requires generated files:
 *   dist/opensbi/fw_jump-base64.js
 *   dist/rv64-linux/images-base64.js
 *
 * Prints the Sv39 page-table walk that caused the first S-mode page fault.
 * This is a diagnostic runner, not a pass/fail Linux boot test.
 */
load("src/rv64-word.js");
load("src/rv64-trace.js");
load("src/rv64.js");
load("src/sv39.js");
load("src/rv64-fdt.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-elf.js");
load("src/rv64-linux-machine.js");
load("src/rv64-linux-image.js");
load("src/rv64-opensbi.js");
load("dist/opensbi/fw_jump-base64.js");
load("dist/rv64-linux/images-base64.js");

var W = RV64Word;
/* Stream every executed instruction and architectural trap as append-only JSONL. */
var traceRecorder = new RV64TraceRecorder({
    batchSize: 128,
    sink: function (lines) {
        for (var traceLineIndex = 0; traceLineIndex < lines.length; traceLineIndex++) {
            print("RV64TRACE " + lines[traceLineIndex]);
        }
    }
});
function decodeBase64(input) {
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var output = [], i, a, b, c, d, n;
    if (typeof input !== "string" || (input.length & 3) !== 0) {
        throw new Error("Invalid Base64 image wrapper");
    }
    for (i = 0; i < input.length; i += 4) {
        a = alphabet.indexOf(input.charAt(i));
        b = alphabet.indexOf(input.charAt(i + 1));
        c = input.charAt(i + 2) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 2));
        d = input.charAt(i + 3) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 3));
        if (a < 0 || b < 0 || c < 0 || d < 0) {
            throw new Error("Invalid Base64 data at offset " + i);
        }
        n = (a << 18) | (b << 12) | (c << 6) | d;
        output.push((n >>> 16) & 255);
        if (input.charAt(i + 2) !== "=") output.push((n >>> 8) & 255);
        if (input.charAt(i + 3) !== "=") output.push(n & 255);
    }
    return output;
}
function wordHex(value) {
    return value ? W.toHex(value) : "n/a";
}
function printWalk(trace) {
    if (!trace) {
        print("Sv39 walk trace: unavailable");
        return;
    }
    print("Sv39 walk: outcome=" + trace.outcome +
        " access=" + trace.access +
        " VA=" + wordHex(trace.virtualAddress) +
        " SATP=" + wordHex(trace.satp) +
        " mode=" + trace.mode +
        " ASID=" + trace.asid +
        " privilege=" + trace.privilege +
        " effectivePrivilege=" + trace.effectivePrivilege +
        " TLB=" + trace.tlb);
    if (trace.rootPpn) print("Sv39 root PPN=" + wordHex(trace.rootPpn));
    for (var i = 0; i < trace.steps.length; i++) {
        var item = trace.steps[i];
        print("  level=" + item.level +
            " tablePPN=" + wordHex(item.tablePpn) +
            " PTE_PA=" + wordHex(item.pteAddress) +
            " PTE=" + wordHex(item.pte) +
            " flags=0x" + item.flags.toString(16));
    }
    if (trace.failedLevel !== undefined) print("  failedLevel=" + trace.failedLevel);
    if (trace.leafLevel !== undefined) print("  leafLevel=" + trace.leafLevel);
    if (trace.leafPpn) print("  leafPPN=" + wordHex(trace.leafPpn));
    if (trace.pteAddress) print("  leafPTE_PA=" + wordHex(trace.pteAddress));
    if (trace.pte) print("  leafPTE=" + wordHex(trace.pte));
    if (trace.flags !== undefined) print("  leafFlags=0x" + trace.flags.toString(16));
    if (trace.physicalAddress) print("  translatedPA=" + wordHex(trace.physicalAddress));
    if (trace.error) print("  walkError=" + trace.error);
}
if (typeof RV64OpenSBIBase64 !== "string" ||
    typeof RV64LinuxKernelBase64 !== "string" ||
    typeof RV64LinuxInitrdBase64 !== "string") {
    throw new Error("Missing generated firmware/kernel/initramfs Base64 wrappers");
}
var firmwareBytes = decodeBase64(RV64OpenSBIBase64);
var kernelBytes = decodeBase64(RV64LinuxKernelBase64);
var initrdBytes = decodeBase64(RV64LinuxInitrdBase64);
print("OpenSBI bytes=" + firmwareBytes.length +
    " kernel Image bytes=" + kernelBytes.length +
    " initramfs bytes=" + initrdBytes.length);

var machine = RV64LinuxMachine.create({
    ramBase: W.fromUnsigned32(0x80000000),
    ramSize: 128 * 1024 * 1024,
    hartId: 0
});
/* Record firmware/Linux writes to CLINT mtimecmp before executing OpenSBI. */
var clintTimerWrites = [];
var originalClintWrite = machine.platform.clint.write;
machine.platform.clint.write = function (offset, width, value) {
    if (offset === 0x4000 || offset === 0x4004) {
        clintTimerWrites.push({
            offset: offset,
            width: width,
            value: width === 8 ? W.create(value.hi, value.lo) : (value | 0),
            mtime: machine.platform.clint.getTime(),
            compareBefore: machine.platform.clint.getCompare()
        });
    }
    return originalClintWrite.call(machine.platform.clint, offset, width, value);
};
var bootInfo = RV64LinuxImage.prepare(machine, kernelBytes, initrdBytes, {
    bootargs: "console=ttyS0 earlycon=sbi rdinit=/init",
    isa: "rv64imac_zicsr_zifencei"
});
var boot = RV64OpenSBI.launchLinux(machine, firmwareBytes, bootInfo);
var vm = machine.vm;
/*
 * Find the early kernel zero-fill loop by its instruction sequence instead
 * of relying on a build-specific PC. The loop stores zero through x13,
 * advances x13 by eight, then compares it with x14.
 */
var zeroFillLoopAddress = null;
for (var zeroScanOffset = 0; zeroScanOffset < 0x20000; zeroScanOffset += 2) {
    var zeroScanAddress = W.fromUnsigned32(0x80200000 + zeroScanOffset);
    if ((vm.load32(zeroScanAddress) >>> 0) === 0x0006b023 &&
        (vm.load32(W.add(zeroScanAddress, W.fromUnsigned32(4))) >>> 0) === 0xcde306a1 &&
        (vm.load32(W.add(zeroScanAddress, W.fromUnsigned32(6))) >>> 0) === 0xfee6cde3) {
        zeroFillLoopAddress = zeroScanAddress;
        break;
    }
}
print("Zero-fill loop candidate=" + wordHex(zeroFillLoopAddress));
/*
 * Capture the architectural transition into Sv39 and the exact root PTE
 * involved in the first Linux fetch fault. Keep these events independently
 * of the bounded general memory-write log below.
 */
var satpEvents = [];
var sfenceEvents = [];
var rootPteEvents = [];
var pcTransitionEvents = [];
var watchedRootPteAddress = W.fromUnsigned32(0x81725010);
var satpSnapshots = [];
var kernelSetupTrace = [];
function readRegister(index) {
    var value = vm.regs[index] || W.create(0, 0);
    return W.create(value.hi, value.lo);
}
function readRootEntry(rootPpn, index) {
    var rootAddress = W.shiftLeft(rootPpn, 12);
    return vm.load64(W.add(rootAddress, W.fromUnsigned32(index * 8)));
}
var originalSetCSR = vm._setCSR;
vm._setCSR = function (number, value) {
    var before = vm.csrs[number] || W.create(0, 0);
    var result = originalSetCSR.call(vm, number, value);
    var after = vm.csrs[number] || W.create(0, 0);
    /* mcycle/minstret advance mechanically on every step and are represented
     * by the instruction sequence number; avoid duplicating those counters. */
    if (number !== 0xb00 && number !== 0xb02) {
        traceRecorder.emit("csr-state-change", {
            step: vm.steps || 0,
            pc: wordHex(vm.pc),
            privilege: vm.privilege,
            csr: "0x" + number.toString(16),
            before: wordHex(before),
            requested: wordHex(value),
            after: wordHex(after)
        });
    }
    return result;
};
var originalReadCSR = vm.readCSR;
vm.readCSR = function (number) {
    var value = originalReadCSR.call(vm, number);
    traceRecorder.emit("csr-read", {
        step: vm.steps || 0,
        pc: wordHex(vm.pc),
        privilege: vm.privilege,
        csr: "0x" + number.toString(16),
        value: wordHex(value)
    });
    return value;
};
var originalWriteCSR = vm.writeCSR;
vm.writeCSR = function (number, value) {
    if (number === 0x180) {
        var satpMode = (value.hi >>> 28) & 15;
        var rootPte2 = null;
        var rootPteReadError = null;
        /*
         * Bare-mode SATP writes have no page-table root. Never inspect PPN=0:
         * it is outside this machine's RAM and a diagnostic read must not
         * turn a successful CSR instruction into a guest access-fault trap.
         */
        if (satpMode === 8) {
            try {
                rootPte2 = readRootEntry(
                    W.create(value.hi & 0x00000fff, value.lo), 2);
            } catch (rootReadError) {
                rootPteReadError = String(rootReadError && rootReadError.message ||
                    rootReadError);
            }
        }
        satpEvents.push({
            pc: W.create(vm.pc.hi, vm.pc.lo),
            privilege: vm.privilege,
            oldValue: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
                (vm.csrs[0x180] || W.create(0, 0)).lo),
            newValue: W.create(value.hi, value.lo),
            tlbEntriesBefore: vm.getTLBEntryCount ? vm.getTLBEntryCount() : -1,
            a0: readRegister(10),
            a1: readRegister(11),
            a2: readRegister(12),
            rootPte2: rootPte2,
            rootPteReadError: rootPteReadError
        });
        satpSnapshots.push(satpEvents[satpEvents.length - 1]);
    }
    var csrBefore = vm.csrs[number] || W.create(0, 0);
    var csrResult = originalWriteCSR.call(vm, number, value);
    var csrAfter = vm.csrs[number] || W.create(0, 0);
    traceRecorder.emit("csr-write", {
        step: vm.steps || 0,
        pc: wordHex(vm.pc),
        privilege: vm.privilege,
        csr: "0x" + number.toString(16),
        before: wordHex(csrBefore),
        requested: wordHex(value),
        after: wordHex(csrAfter)
    });
    return csrResult;
};
if (typeof vm.sfenceVMA === "function") {
    var originalSfenceVMA = vm.sfenceVMA;
    vm.sfenceVMA = function (va, asid) {
        sfenceEvents.push({
            pc: W.create(vm.pc.hi, vm.pc.lo),
            privilege: vm.privilege,
            va: va ? W.create(va.hi, va.lo) : null,
            asid: asid === undefined ? null : asid,
            entriesBefore: vm.getTLBEntryCount ? vm.getTLBEntryCount() : -1
        });
        var result = originalSfenceVMA.call(vm, va, asid);
        sfenceEvents[sfenceEvents.length - 1].entriesAfter =
            vm.getTLBEntryCount ? vm.getTLBEntryCount() : -1;
        return result;
    };
}
var virtualFetchEvents = [];
var kernelFetchEvents = [];
var kernelPendingInterruptEvents = [];
var kernelTrapEntryEvents = [];
var trapEntryEvents = [];
var originalPendingInterrupt = vm._pendingInterrupt;
vm._pendingInterrupt = function () {
    var pc = this.pc;
    var watched = pc && pc.hi === 0 &&
        (pc.lo >>> 0) >= 0x80201030 && (pc.lo >>> 0) <= 0x80201070;
    var selected = originalPendingInterrupt.call(this);
    if (watched && kernelPendingInterruptEvents.length < 96) {
        kernelPendingInterruptEvents.push({
            pc: W.create(pc.hi, pc.lo),
            privilege: this.privilege,
            mstatus: W.create((this.csrs[0x300] || W.create(0, 0)).hi,
                (this.csrs[0x300] || W.create(0, 0)).lo),
            mie: W.create((this.csrs[0x304] || W.create(0, 0)).hi,
                (this.csrs[0x304] || W.create(0, 0)).lo),
            mip: W.create((this.csrs[0x344] || W.create(0, 0)).hi,
                (this.csrs[0x344] || W.create(0, 0)).lo),
            mideleg: W.create((this.csrs[0x303] || W.create(0, 0)).hi,
                (this.csrs[0x303] || W.create(0, 0)).lo),
            selectedCause: selected
        });
    }
    return selected;
};
var originalTranslateAddress = vm._translateAddress;
vm._translateAddress = function (address, access) {
    var isHigh = address && (address.hi >>> 0) >= 0x80000000;
    var pc = this.pc;
    var isKernelSetupFetch = access === "fetch" && pc && pc.hi === 0 &&
        (pc.lo >>> 0) >= 0x80201030 && (pc.lo >>> 0) <= 0x80201070;
    if (isKernelSetupFetch && kernelFetchEvents.length < 96) {
        var kernelEvent = {
            pc: W.create(pc.hi, pc.lo),
            address: W.create(address.hi, address.lo),
            privilege: this.privilege,
            satp: W.create((this.csrs[0x180] || W.create(0, 0)).hi,
                (this.csrs[0x180] || W.create(0, 0)).lo)
        };
        kernelFetchEvents.push(kernelEvent);
        try {
            var kernelTranslated = originalTranslateAddress.call(vm, address, access);
            kernelEvent.translated = W.create(kernelTranslated.hi, kernelTranslated.lo);
            kernelEvent.walk = vm.lastSv39Walk;
            return kernelTranslated;
        } catch (kernelError) {
            kernelEvent.error = String(kernelError && kernelError.message || kernelError);
            kernelEvent.walk = vm.lastSv39Walk;
            throw kernelError;
        }
    }
    if (isHigh && access === "fetch" && virtualFetchEvents.length < 32) {
        var event = {
            pc: W.create(vm.pc.hi, vm.pc.lo),
            address: W.create(address.hi, address.lo),
            access: access
        };
        virtualFetchEvents.push(event);
        try {
            var translated = originalTranslateAddress.call(vm, address, access);
            event.translated = W.create(translated.hi, translated.lo);
            event.walk = vm.lastSv39Walk;
            return translated;
        } catch (error) {
            event.error = String(error && error.message || error);
            event.walk = vm.lastSv39Walk;
            throw error;
        }
    }
    return originalTranslateAddress.call(vm, address, access);
};
var originalEnterTrap = vm._enterTrap;
vm._enterTrap = function (cause, value, faultPC, isInterrupt) {
    var watchedKernelTrap = faultPC && faultPC.hi === 0 &&
        (faultPC.lo >>> 0) >= 0x80201030 && (faultPC.lo >>> 0) <= 0x80201070;
    if (watchedKernelTrap && kernelTrapEntryEvents.length < 32) {
        var kernelTrap = {
            cause: cause,
            interruptArgument: !!isInterrupt,
            value: value && value.hi !== undefined ?
                W.create(value.hi, value.lo) : value,
            faultPC: W.create(faultPC.hi, faultPC.lo),
            currentPC: W.create(vm.pc.hi, vm.pc.lo),
            privilegeBefore: vm.privilege,
            satpBefore: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
                (vm.csrs[0x180] || W.create(0, 0)).lo),
            mstatusBefore: W.create((vm.csrs[0x300] || W.create(0, 0)).hi,
                (vm.csrs[0x300] || W.create(0, 0)).lo),
            mipBefore: W.create((vm.csrs[0x344] || W.create(0, 0)).hi,
                (vm.csrs[0x344] || W.create(0, 0)).lo)
        };
        var kernelTrapResult = originalEnterTrap.call(vm, cause, value, faultPC, isInterrupt);
        kernelTrap.privilegeAfter = vm.privilege;
        kernelTrap.trapPC = W.create(vm.pc.hi, vm.pc.lo);
        kernelTrap.lastTrap = vm.lastTrap ? {
            cause: vm.lastTrap.cause,
            interrupt: vm.lastTrap.interrupt,
            delegated: vm.lastTrap.delegated,
            from: vm.lastTrap.from,
            to: vm.lastTrap.to
        } : null;
        kernelTrap.mepc = W.create((vm.csrs[0x341] || W.create(0, 0)).hi,
            (vm.csrs[0x341] || W.create(0, 0)).lo);
        kernelTrap.mcause = W.create((vm.csrs[0x342] || W.create(0, 0)).hi,
            (vm.csrs[0x342] || W.create(0, 0)).lo);
        kernelTrap.mtval = W.create((vm.csrs[0x343] || W.create(0, 0)).hi,
            (vm.csrs[0x343] || W.create(0, 0)).lo);
        kernelTrapEntryEvents.push(kernelTrap);
        return kernelTrapResult;
    }
    if (trapEntryEvents.length < 32 && faultPC &&
        (faultPC.hi >>> 0) >= 0x80000000) {
        trapEntryEvents.push({
            cause: cause,
            value: value && value.hi !== undefined ?
                W.create(value.hi, value.lo) : value,
            faultPC: W.create(faultPC.hi, faultPC.lo),
            currentPC: W.create(vm.pc.hi, vm.pc.lo),
            satp: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
                (vm.csrs[0x180] || W.create(0, 0)).lo)
        });
    }
    return originalEnterTrap.call(vm, cause, value, faultPC, isInterrupt);
};
/*
 * Capture the instruction bytes through the VM's existing virtual-fetch path.
 * The wrapper does not perform an additional guest memory read and therefore
 * does not perturb Sv39 translation or fault behavior.
 */
var traceFetchActive = false;
var traceFetchHalves = [];
var originalLoadVirtual16 = vm._loadVirtual16;
vm._loadVirtual16 = function (address, access) {
    var value = originalLoadVirtual16.call(vm, address, access);
    if (traceFetchActive && access === "fetch") traceFetchHalves.push(value & 0xffff);
    return value;
};
var originalVmStep = vm.step;
vm.step = function () {
    var tracePC = W.create(vm.pc.hi, vm.pc.lo);
    var tracePrivilege = vm.privilege;
    var traceTrapCount = vm.trapCount || 0;
    var traceStep = vm.steps || 0;
    traceFetchHalves = [];
    traceFetchActive = true;
    var result, stepError = null, stepException = null;
    try {
        result = originalVmStep.call(vm);
    } catch (error) {
        stepException = error;
        stepError = String(error && error.message || error);
    }
    traceFetchActive = false;
    var raw = traceFetchHalves.length ?
        (traceFetchHalves[0] & 0xffff) : null;
    var length = 0;
    if (raw !== null) {
        length = (raw & 3) === 3 ? 4 : 2;
        if (length === 4 && traceFetchHalves.length > 1) {
            raw = (raw | (traceFetchHalves[1] << 16)) >>> 0;
        }
    }
    var instructionRecord = {
        step: traceStep,
        pc: wordHex(tracePC),
        instruction: raw === null ? null : "0x" + (raw >>> 0).toString(16),
        instructionLength: length,
        fetchHalfwords: traceFetchHalves.slice(0),
        privilegeBefore: tracePrivilege,
        privilegeAfter: vm.privilege,
        pcAfter: wordHex(vm.pc),
        trapCountBefore: traceTrapCount,
        trapCountAfter: vm.trapCount || 0,
        trap: (vm.trapCount || 0) > traceTrapCount && vm.lastTrap ? {
            cause: vm.lastTrap.cause,
            interrupt: !!vm.lastTrap.interrupt,
            delegated: !!vm.lastTrap.delegated,
            from: vm.lastTrap.from,
            to: vm.lastTrap.to,
            value: wordHex(vm.lastTrap.value)
        } : null,
        error: stepError
    };
    traceRecorder.emit("instruction", instructionRecord);
    if (stepError !== null) {
        traceRecorder.emit("host-error", {
            step: traceStep, pc: wordHex(tracePC), message: stepError
        });
        traceRecorder.flush();
        throw stepException;
    }
    return result;
};
/*
 * Record every guest virtual data access. Instruction fetches are represented
 * by the instruction event above and are not duplicated here.
 */
function traceMemoryValue(value) {
    if (value && typeof value.hi === "number" && typeof value.lo === "number") {
        return wordHex(value);
    }
    if (typeof value === "number") return "0x" + (value >>> 0).toString(16);
    return String(value);
}
function traceMemoryEvent(kind, width, address, value, access) {
    if (access === "fetch") return;
    traceRecorder.emit(kind, {
        step: vm.steps || 0,
        pc: wordHex(vm.pc),
        privilege: vm.privilege,
        virtualAddress: wordHex(address),
        width: width,
        value: traceMemoryValue(value),
        access: access || (kind === "memory-read" ? "load" : "store")
    });
}
var originalVirtualLoad8 = vm._loadVirtual8;
vm._loadVirtual8 = function (address) {
    var value = originalVirtualLoad8.call(vm, address);
    traceMemoryEvent("memory-read", 1, address, value, "load");
    return value;
};
var originalVirtualLoad16 = vm._loadVirtual16;
vm._loadVirtual16 = function (address, access) {
    var value = originalVirtualLoad16.call(vm, address, access);
    traceMemoryEvent("memory-read", 2, address, value, access);
    return value;
};
var originalVirtualLoad32 = vm._loadVirtual32;
vm._loadVirtual32 = function (address, access) {
    var value = originalVirtualLoad32.call(vm, address, access);
    traceMemoryEvent("memory-read", 4, address, value, access);
    return value;
};
var originalVirtualLoad64 = vm._loadVirtual64;
vm._loadVirtual64 = function (address) {
    var value = originalVirtualLoad64.call(vm, address);
    traceMemoryEvent("memory-read", 8, address, value, "load");
    return value;
};
var originalVirtualStore8 = vm._storeVirtual8;
vm._storeVirtual8 = function (address, value) {
    var result = originalVirtualStore8.call(vm, address, value);
    traceMemoryEvent("memory-write", 1, address, value, "store");
    return result;
};
var originalVirtualStore16 = vm._storeVirtual16;
vm._storeVirtual16 = function (address, value) {
    var result = originalVirtualStore16.call(vm, address, value);
    traceMemoryEvent("memory-write", 2, address, value, "store");
    return result;
};
var originalVirtualStore32 = vm._storeVirtual32;
vm._storeVirtual32 = function (address, value) {
    var result = originalVirtualStore32.call(vm, address, value);
    traceMemoryEvent("memory-write", 4, address, value, "store");
    return result;
};
var originalVirtualStore64 = vm._storeVirtual64;
vm._storeVirtual64 = function (address, value) {
    var result = originalVirtualStore64.call(vm, address, value);
    traceMemoryEvent("memory-write", 8, address, value, "store");
    return result;
};
var originalRegisterWrite = vm._write;
vm._write = function (index, value) {
    var before = index === 0 ? W.create(0, 0) : readRegister(index);
    var result = originalRegisterWrite.call(vm, index, value);
    var after = index === 0 ? W.create(0, 0) : readRegister(index);
    if (index !== 0) {
        traceRecorder.emit("register-write", {
            step: vm.steps || 0,
            pc: wordHex(vm.pc),
            privilege: vm.privilege,
            register: "x" + index,
            before: wordHex(before),
            requested: wordHex(value),
            after: wordHex(after)
        });
    }
    return result;
};
/*
 * Physical memory tracing also covers page-table walks and MMIO accesses,
 * which occur below the guest virtual accessors.
 */
function installPhysicalMemoryTrace(name, width, kind) {
    var original = vm[name];
    vm[name] = function (address, value) {
        var result;
        if (kind === "write") {
            result = original.call(vm, address, value);
            traceRecorder.emit("physical-memory-write", {
                step: vm.steps || 0,
                pc: wordHex(vm.pc),
                privilege: vm.privilege,
                physicalAddress: wordHex(address),
                width: width,
                value: traceMemoryValue(value)
            });
            return result;
        }
        result = original.call(vm, address);
        traceRecorder.emit("physical-memory-read", {
            step: vm.steps || 0,
            pc: wordHex(vm.pc),
            privilege: vm.privilege,
            physicalAddress: wordHex(address),
            width: width,
            value: traceMemoryValue(result)
        });
        return result;
    };
}
installPhysicalMemoryTrace("load8", 1, "read");
installPhysicalMemoryTrace("load16", 2, "read");
installPhysicalMemoryTrace("load32", 4, "read");
installPhysicalMemoryTrace("load64", 8, "read");
installPhysicalMemoryTrace("store8", 1, "write");
installPhysicalMemoryTrace("store16", 2, "write");
installPhysicalMemoryTrace("store32", 4, "write");
installPhysicalMemoryTrace("store64", 8, "write");
var originalLoad64 = vm.load64;
["store8", "store16", "store32", "store64"].forEach(function (name) {
    var original = vm[name];
    var width = name === "store8" ? 1 : (name === "store16" ? 2 :
        (name === "store32" ? 4 : 8));
    vm[name] = function (address, value) {
        var writeEnd = W.add(address, W.fromUnsigned32(width));
        var watchedEnd = W.add(watchedRootPteAddress, W.fromUnsigned32(8));
        if (W.compareUnsigned(address, watchedEnd) < 0 &&
            W.compareUnsigned(watchedRootPteAddress, writeEnd) < 0) {
            var event = {
                pc: W.create(vm.pc.hi, vm.pc.lo),
                privilege: vm.privilege,
                kind: name,
                address: W.create(address.hi, address.lo),
                width: width,
                value: value,
                pteBefore: originalLoad64.call(vm, watchedRootPteAddress)
            };
            rootPteEvents.push(event);
            var result = original.call(vm, address, value);
            event.pteAfter = originalLoad64.call(vm, watchedRootPteAddress);
            return result;
        }
        return original.call(vm, address, value);
    };
});
/*
 * Track writes in the kernel's upper image/BSS window. The first failing
 * SATP root observed in the current boot is 0x81725000; this window lets the
 * diagnostic distinguish an absent page-table write from a bad read path.
 */
var pageTableWriteLog = [];
var watchedWriteStart = W.fromUnsigned32(0x81700000);
var watchedWriteEnd = W.fromUnsigned32(0x81740000);
function watchWrite(kind, address, value) {
    if (W.compareUnsigned(address, watchedWriteStart) >= 0 &&
        W.compareUnsigned(address, watchedWriteEnd) < 0) {
        var isZero = value && typeof value.hi === "number" ?
            W.isZero(value) : ((value >>> 0) === 0);
        if (!isZero) {
            pageTableWriteLog.push({
                kind: kind,
                address: W.create(address.hi, address.lo),
                value: value && typeof value.hi === "number" ?
                    W.create(value.hi, value.lo) : value
            });
            if (pageTableWriteLog.length > 128) pageTableWriteLog.shift();
        }
    }
}
["store8", "store16", "store32", "store64"].forEach(function (name) {
    var original = vm[name];
    vm[name] = function (address, value) {
        watchWrite(name, address, value);
        return original.call(vm, address, value);
    };
});
print("Kernel instructions near SATP switch:");
for (var codeAddress = 0x80201030; codeAddress <= 0x80201060; codeAddress += 4) {
    print("  PA=0x" + codeAddress.toString(16) +
        " raw32=0x" + (vm.load32(W.fromUnsigned32(codeAddress)) >>> 0).toString(16));
}
print("OpenSBI entry=" + wordHex(boot.handoff.pc) +
    " Linux entry=" + wordHex(bootInfo.kernelEntry) +
    " DTB=" + wordHex(bootInfo.dtbAddress) +
    " initrd=" + wordHex(bootInfo.initrdStart) + ".." + wordHex(bootInfo.initrdEnd));

function traceKernelSetup() {
    var pc = vm.pc;
    if (pc.hi !== 0 || (pc.lo >>> 0) < 0x80201030 ||
        (pc.lo >>> 0) > 0x802010c0 || kernelSetupTrace.length >= 64) return;
    var address = W.create(0, pc.lo);
    kernelSetupTrace.push({
        pc: W.create(pc.hi, pc.lo),
        instruction: vm.load32(address) >>> 0,
        privilege: vm.privilege,
        satp: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
            (vm.csrs[0x180] || W.create(0, 0)).lo),
        a0: readRegister(10),
        a1: readRegister(11),
        a2: readRegister(12),
        mstatus: W.create((vm.csrs[0x300] || W.create(0, 0)).hi,
            (vm.csrs[0x300] || W.create(0, 0)).lo),
        mtvec: W.create((vm.csrs[0x305] || W.create(0, 0)).hi,
            (vm.csrs[0x305] || W.create(0, 0)).lo),
        mepc: W.create((vm.csrs[0x341] || W.create(0, 0)).hi,
            (vm.csrs[0x341] || W.create(0, 0)).lo),
        mcause: W.create((vm.csrs[0x342] || W.create(0, 0)).hi,
            (vm.csrs[0x342] || W.create(0, 0)).lo),
        mtval: W.create((vm.csrs[0x343] || W.create(0, 0)).hi,
            (vm.csrs[0x343] || W.create(0, 0)).lo),
        mie: W.create((vm.csrs[0x304] || W.create(0, 0)).hi,
            (vm.csrs[0x304] || W.create(0, 0)).lo),
        mip: W.create((vm.csrs[0x344] || W.create(0, 0)).hi,
            (vm.csrs[0x344] || W.create(0, 0)).lo),
        mideleg: W.create((vm.csrs[0x303] || W.create(0, 0)).hi,
            (vm.csrs[0x303] || W.create(0, 0)).lo),
        root2: vm.load64(W.fromUnsigned32(0x81725010)),
        root510: vm.load64(W.fromUnsigned32(0x81725ff0))
    });
}
/* The diagnostic stops at the interactive initramfs prompt. Keep the
 * instruction budget bounded while minimizing host-side tracing overhead. */
var maxSteps = 160000000;
var steps = 0;
var postFaultSteps = 0;
var handedOff = false;
var fault = null;
var synchronousTrapCounts = {};
var interruptTrapCounts = {};
var synchronousMemoryEvents = [];
var timerInterruptEvents = [];
var timerStateSamples = [];
var nextTimerSampleStep = 1000000;
var openSbiTrapEvents = [];
var beforeTrapCount, trap;
/*
 * Record the complete SBI ecall ABI at the S->M boundary and the state
 * immediately after OpenSBI executes MRET back to the caller.
 */
var sbiCallEvents = [];
function snapshotSbiRegisters() {
    return {
        a0: readRegister(10), a1: readRegister(11),
        a2: readRegister(12), a3: readRegister(13),
        a4: readRegister(14), a5: readRegister(15),
        a6: readRegister(16), a7: readRegister(17)
    };
}
var uartLengthAtLastCheck = vm.output.length;
/* Decode only sampled PCs. Wrapping every guest instruction fetch adds a
 * host call to every halfword fetch and materially slows this long boot. */
var pcSampleCounts = {};
var pcSampleInstructions = {};
var recentExecution = new Array(96);
var recentExecutionNext = 0;
var recentExecutionCount = 0;
var zeroFillLoop = {
    iterations: 0,
    first: null,
    last: null,
    samples: []
};
/*
 * The latest bounded boot spends most sampled instructions in Linux
 * __memset. At the identified RV64 unrolled-loop branch, capture its
 * destination cursor and end pointer to distinguish slow progress from
 * a non-advancing loop. This is diagnostic-only and bounded.
 */
var memsetLoopTrace = { hits: 0, first: null, last: null, samples: [] };
var linuxInitReached = false;
var inputWaitReached = false;
var inputWaitPrompt = "RV64-INITRAMFS# ";
for (steps = 0; steps < maxSteps; steps++) {
    /*
     * Keep running after the first S-mode fault. Linux may use the faulting
     * low address to enter its high-half mapping; stopping here falsely
     * reports a normal transition as a boot failure.
     */
    if (fault) postFaultSteps++;
    if (vm.privilege === 1 && W.equal(vm.pc, bootInfo.kernelEntry)) handedOff = true;
    beforeTrapCount = vm.trapCount || 0;
    var pcBeforeStep = W.create(vm.pc.hi, vm.pc.lo);
    traceKernelSetup();
    var privilegeBeforeStep = vm.privilege;
    var instructionBeforeStep = 0;
    var sampledPcKey = null;
    if ((steps & 255) === 0) {
        sampledPcKey = wordHex(pcBeforeStep);
        pcSampleCounts[sampledPcKey] = (pcSampleCounts[sampledPcKey] || 0) + 1;
        try {
            var sampledPhysicalAddress = originalTranslateAddress.call(vm,
                pcBeforeStep, "fetch");
            instructionBeforeStep = vm.load32(sampledPhysicalAddress) >>> 0;
        } catch (ignoredSampleFetch) {}
        pcSampleInstructions[sampledPcKey] = instructionBeforeStep;
    }
    /*
     * The current Linux trace shows a possible early BSS/memory-clear loop.
     * Capture its loop bound registers without retaining an unbounded trace.
     * PC 0x802010b8 is the observed bne x13,x14,-6 instruction.
     */
    if ((pcBeforeStep.hi >>> 0) === 0xffffffff &&
        (pcBeforeStep.lo >>> 0) === 0x8097cde8) {
        memsetLoopTrace.hits++;
        var memsetState = {
            hit: memsetLoopTrace.hits,
            step: steps,
            cause: vm.lastTrap.cause,
            delegated: !!vm.lastTrap.delegated,
            pc: W.create(pcBeforeStep.hi, pcBeforeStep.lo),
            destinationCursor: readRegister(5),  // t0
            endAddress: readRegister(13),        // a3
            requestedLength: readRegister(12),   // a2
            fillValue: readRegister(11)          // a1
        };
        if (!memsetLoopTrace.first) memsetLoopTrace.first = memsetState;
        memsetLoopTrace.last = memsetState;
        if (memsetLoopTrace.samples.length < 8 ||
            (memsetLoopTrace.hits % 4096) === 0) {
            if (memsetLoopTrace.samples.length < 24) {
                memsetLoopTrace.samples.push(memsetState);
            }
        }
    }
    if (zeroFillLoopAddress && W.equal(pcBeforeStep, zeroFillLoopAddress)) {
        var zeroFillState = {
            step: steps,
            x13: readRegister(13),
            x14: readRegister(14)
        };
        zeroFillLoop.iterations++;
        if (!zeroFillLoop.first) zeroFillLoop.first = zeroFillState;
        zeroFillLoop.last = zeroFillState;
        if (zeroFillLoop.samples.length < 4 ||
            (zeroFillLoop.iterations & 0xfffff) === 0) {
            zeroFillState.iteration = zeroFillLoop.iterations;
            zeroFillLoop.samples.push(zeroFillState);
        }
    }
    vm.step();
    recentExecution[recentExecutionNext] = {
        pc: pcBeforeStep, instruction: instructionBeforeStep, privilege: privilegeBeforeStep
    };
    recentExecutionNext = (recentExecutionNext + 1) % 96;
    if (recentExecutionCount < 96) recentExecutionCount++;
    if ((vm.trapCount || 0) > beforeTrapCount && vm.lastTrap &&
        vm.lastTrap.interrupt && (vm.lastTrap.cause === 7 || vm.lastTrap.cause === 5) &&
        timerInterruptEvents.length < 128) {
        timerInterruptEvents.push({
            step: steps,
            cause: vm.lastTrap.cause,
            delegated: !!vm.lastTrap.delegated,
            interrupt: !!vm.lastTrap.interrupt,
            pc: W.create(pcBeforeStep.hi, pcBeforeStep.lo),
            privilegeBefore: privilegeBeforeStep,
            privilegeAfter: vm.privilege,
            mtime: machine.platform.clint.getTime(),
            mtimecmp: machine.platform.clint.getCompare(),
            mip: W.create((vm.csrs[0x344] || W.create(0, 0)).hi,
                (vm.csrs[0x344] || W.create(0, 0)).lo),
            mie: W.create((vm.csrs[0x304] || W.create(0, 0)).hi,
                (vm.csrs[0x304] || W.create(0, 0)).lo)
        });
    }
    if (steps >= nextTimerSampleStep) {
        timerStateSamples.push({
            step: steps,
            mtime: machine.platform.clint.getTime(),
            mtimecmp: machine.platform.clint.getCompare(),
            mip: W.create((vm.csrs[0x344] || W.create(0, 0)).hi,
                (vm.csrs[0x344] || W.create(0, 0)).lo),
            mie: W.create((vm.csrs[0x304] || W.create(0, 0)).hi,
                (vm.csrs[0x304] || W.create(0, 0)).lo),
            privilege: vm.privilege,
            pc: W.create(vm.pc.hi, vm.pc.lo)
        });
        nextTimerSampleStep += 1000000;
    }
    if ((vm.trapCount || 0) > beforeTrapCount && vm.lastTrap &&
        !vm.lastTrap.interrupt && vm.lastTrap.cause === 9 &&
        privilegeBeforeStep === 1) {
        sbiCallEvents.push({
            pc: pcBeforeStep,
            step: steps,
            privilege: privilegeBeforeStep,
            registers: snapshotSbiRegisters(),
            trap: {cause: 9, delegated: !!vm.lastTrap.delegated,
                from: vm.lastTrap.from, to: vm.lastTrap.to,
                trapPC: W.create(vm.pc.hi, vm.pc.lo)},
            returned: {
                pcAfter: W.create(vm.pc.hi, vm.pc.lo),
                registersAfter: snapshotSbiRegisters()
            }
        });
    }
    if (pcTransitionEvents.length < 64 &&
        ((pcBeforeStep.hi >>> 16) !== (vm.pc.hi >>> 16) ||
         ((pcBeforeStep.hi & 0x80000000) === 0 && (vm.pc.hi & 0x80000000) !== 0))) {
        pcTransitionEvents.push({
            from: pcBeforeStep, to: W.create(vm.pc.hi, vm.pc.lo),
            privilegeBefore: privilegeBeforeStep, privilegeAfter: vm.privilege,
            satp: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
                (vm.csrs[0x180] || W.create(0, 0)).lo)
        });
    }
    if ((vm.trapCount || 0) > beforeTrapCount && vm.lastTrap) {
        trap = vm.lastTrap;
        var trapCountsForKind = trap.interrupt ? interruptTrapCounts : synchronousTrapCounts;
        trapCountsForKind[trap.cause] = (trapCountsForKind[trap.cause] || 0) + 1;
        if (!trap.interrupt && synchronousMemoryEvents.length < 64 &&
            [1, 4, 5, 6, 7, 12, 13, 15].indexOf(trap.cause) >= 0) {
            var trapValue = trap.value && trap.value.hi !== undefined ?
                W.create(trap.value.hi, trap.value.lo) : W.create(0, 0);
            var trapCsrBase = trap.delegated ? 0x140 : 0x340;
            var lastWalk = vm.lastSv39Walk;
            synchronousMemoryEvents.push({
                step: steps,
                cause: trap.cause,
                delegated: !!trap.delegated,
                interrupt: false,
                pc: W.create(pcBeforeStep.hi, pcBeforeStep.lo),
                value: trapValue,
                instruction: instructionBeforeStep >>> 0,
                privilege: privilegeBeforeStep,
                satp: W.create((vm.csrs[0x180] || W.create(0, 0)).hi,
                    (vm.csrs[0x180] || W.create(0, 0)).lo),
                epc: W.create((vm.csrs[trapCsrBase + 1] || W.create(0, 0)).hi,
                    (vm.csrs[trapCsrBase + 1] || W.create(0, 0)).lo),
                causeCsr: W.create((vm.csrs[trapCsrBase + 2] || W.create(0, 0)).hi,
                    (vm.csrs[trapCsrBase + 2] || W.create(0, 0)).lo),
                tval: W.create((vm.csrs[trapCsrBase + 3] || W.create(0, 0)).hi,
                    (vm.csrs[trapCsrBase + 3] || W.create(0, 0)).lo),
                walkMatchesFaultAddress: !!(lastWalk && lastWalk.virtualAddress &&
                    W.equal(lastWalk.virtualAddress, trapValue)),
                walkAccess: lastWalk ? lastWalk.access : null,
                walkOutcome: lastWalk ? lastWalk.outcome : null
            });
        }
        if (openSbiTrapEvents.length < 64) {
            /* Reuse the instruction decoded through the guest translation path above.
             * vm.load32(virtualPC) would incorrectly treat a high-half VA as a PA. */
            var instructionAtTrap = trap.cause === 9 ? 0x00000073 :
                (instructionBeforeStep >>> 0);
            openSbiTrapEvents.push({
                cause: trap.cause,
                interrupt: !!trap.interrupt,
                delegated: !!trap.delegated,
                from: trap.from,
                to: trap.to,
                value: trap.value,
                pcBefore: pcBeforeStep,
                pcAfter: W.create(vm.pc.hi, vm.pc.lo),
                privilegeBefore: privilegeBeforeStep,
                privilegeAfter: vm.privilege,
                instruction: instructionAtTrap,
                mepc: W.create((vm.csrs[0x341] || W.create(0, 0)).hi,
                    (vm.csrs[0x341] || W.create(0, 0)).lo),
                mcause: W.create((vm.csrs[0x342] || W.create(0, 0)).hi,
                    (vm.csrs[0x342] || W.create(0, 0)).lo),
                mtval: W.create((vm.csrs[0x343] || W.create(0, 0)).hi,
                    (vm.csrs[0x343] || W.create(0, 0)).lo),
                mtvec: W.create((vm.csrs[0x305] || W.create(0, 0)).hi,
                    (vm.csrs[0x305] || W.create(0, 0)).lo)
            });
        }
        if (handedOff && !fault && !trap.interrupt &&
            (trap.cause === 12 || trap.cause === 13 || trap.cause === 15 ||
             trap.cause === 1 || trap.cause === 5 || trap.cause === 7)) {
            fault = {
                cause: trap.cause,
                delegated: trap.delegated,
                from: trap.from,
                to: trap.to,
                value: trap.value,
                pc: W.create(pcBeforeStep.hi, pcBeforeStep.lo),
                trapVector: W.create(vm.pc.hi, vm.pc.lo),
                trace: vm.lastSv39Walk
            };
            /* Do not stop at the first page fault: stvec may redirect to the
             * high-half alias and allow Linux to continue its MMU transition. */
        }
    }
    /*
     * UART output is append-only. Check only when it changes, avoiding a
     * full-buffer scan on every emulated instruction. The kernel message
     * Stop once the initramfs shell has printed its explicit prompt. This
     * marks the guest's input-wait state, rather than merely reaching /init.
     * The prompt is configured by build-rv64-linux.sh to avoid ambiguity.
     */
    if (vm.output.length !== uartLengthAtLastCheck) {
        uartLengthAtLastCheck = vm.output.length;
        if (vm.output.indexOf("Run /init as init process") >= 0) {
            linuxInitReached = true;
        }
        if (linuxInitReached &&
            vm.output.substring(Math.max(0, vm.output.length - inputWaitPrompt.length)) === inputWaitPrompt) {
            inputWaitReached = true;
            break;
        }
    }
}
traceRecorder.flush();
var traceSummary = traceRecorder.summary();
print("RV64TRACE SUMMARY " + JSON.stringify(traceSummary));
print("linuxInitReached=" + linuxInitReached +
    " inputWaitReached=" + inputWaitReached +
    " stopReason=" + (inputWaitReached ? "input-wait" :
        (steps >= maxSteps ? "instruction-limit" : "unknown")));
print("steps=" + steps +
    " postFaultSteps=" + postFaultSteps +
    " handedOff=" + handedOff +
    " privilege=" + vm.privilege +
    " pc=" + wordHex(vm.pc) +
    " trapCount=" + (vm.trapCount || 0));
print("synchronousTrapCauses=" + JSON.stringify(synchronousTrapCounts));
print("interruptTrapCauses=" + JSON.stringify(interruptTrapCounts));
print("synchronousMemoryExceptionsCaptured=" + synchronousMemoryEvents.length);
for (var memoryEventIndex = 0; memoryEventIndex < synchronousMemoryEvents.length; memoryEventIndex++) {
    var memoryEvent = synchronousMemoryEvents[memoryEventIndex];
    print("  memory#" + memoryEventIndex +
        " step=" + memoryEvent.step +
        " cause=" + memoryEvent.cause +
        " delegated=" + memoryEvent.delegated +
        " interrupt=" + memoryEvent.interrupt +
        " PC=" + wordHex(memoryEvent.pc) +
        " tval=" + wordHex(memoryEvent.tval) +
        " instruction=0x" + memoryEvent.instruction.toString(16) +
        " privilege=" + memoryEvent.privilege +
        " SATP=" + wordHex(memoryEvent.satp) +
        " EPC=" + wordHex(memoryEvent.epc) +
        " causeCSR=" + wordHex(memoryEvent.causeCsr) +
        " walkMatches=" + memoryEvent.walkMatchesFaultAddress +
        " walkAccess=" + memoryEvent.walkAccess +
        " walkOutcome=" + memoryEvent.walkOutcome);
}
print("UART tail=" + vm.output.substring(Math.max(0, vm.output.length - 1000)));
print("CLINT timer final: mtime=" + wordHex(machine.platform.clint.getTime()) +
    " mtimecmp=" + wordHex(machine.platform.clint.getCompare()) +
    " mip=" + wordHex(vm.csrs[0x344] || W.create(0, 0)) +
    " mie=" + wordHex(vm.csrs[0x304] || W.create(0, 0)));
print("CLINT mtimecmp writes=" + clintTimerWrites.length);
for (var timerWriteIndex = 0; timerWriteIndex < clintTimerWrites.length; timerWriteIndex++) {
    var timerWrite = clintTimerWrites[timerWriteIndex];
    print("  mtimecmp write offset=0x" + timerWrite.offset.toString(16) +
        " width=" + timerWrite.width +
        " value=" + (timerWrite.value && typeof timerWrite.value.hi === "number" ?
            wordHex(timerWrite.value) : "0x" + (timerWrite.value >>> 0).toString(16)) +
        " mtimeBefore=" + wordHex(timerWrite.mtime) +
        " compareBefore=" + wordHex(timerWrite.compareBefore));
}
print("Timer interrupt events=" + timerInterruptEvents.length);
for (var timerEventIndex = 0; timerEventIndex < timerInterruptEvents.length; timerEventIndex++) {
    var timerEvent = timerInterruptEvents[timerEventIndex];
    print("  timer#" + timerEventIndex + " step=" + timerEvent.step +
        " cause=" + timerEvent.cause + " delegated=" + timerEvent.delegated +
        " interrupt=" + timerEvent.interrupt +
        " PC=" + wordHex(timerEvent.pc) +
        " privilege=" + timerEvent.privilegeBefore + "->" + timerEvent.privilegeAfter +
        " mtime=" + wordHex(timerEvent.mtime) +
        " mtimecmp=" + wordHex(timerEvent.mtimecmp) +
        " mip=" + wordHex(timerEvent.mip) + " mie=" + wordHex(timerEvent.mie));
}
print("Timer state samples=" + timerStateSamples.length);
for (var timerSampleIndex = 0; timerSampleIndex < timerStateSamples.length; timerSampleIndex++) {
    var timerSample = timerStateSamples[timerSampleIndex];
    print("  step=" + timerSample.step +
        " PC=" + wordHex(timerSample.pc) +
        " privilege=" + timerSample.privilege +
        " mtime=" + wordHex(timerSample.mtime) +
        " mtimecmp=" + wordHex(timerSample.mtimecmp) +
        " mip=" + wordHex(timerSample.mip) +
        " mie=" + wordHex(timerSample.mie));
}
print("SBI S-mode ECALLs captured=" + sbiCallEvents.length);
for (var sbiIndex = 0; sbiIndex < sbiCallEvents.length; sbiIndex++) {
    var sbiEvent = sbiCallEvents[sbiIndex];
    var sbiRegs = sbiEvent.registers;
    var sbiReturned = sbiEvent.returned;
    print("  SBI#" + sbiIndex +
        " step=" + sbiCallEvents[sbiIndex].step +
        " PC=" + wordHex(sbiEvent.pc) +
        " ext(a7)=" + wordHex(sbiRegs.a7) +
        " fid(a6)=" + wordHex(sbiRegs.a6) +
        " args=[" + [sbiRegs.a0,sbiRegs.a1,sbiRegs.a2,sbiRegs.a3,
            sbiRegs.a4,sbiRegs.a5].map(wordHex).join(",") + "]" +
        " trapCause=" + (sbiEvent.trap ? sbiEvent.trap.cause : "none") +
        " trapPC=" + (sbiEvent.trap ? wordHex(sbiEvent.trap.trapPC) : "n/a") +
        " returned=" + (!!sbiReturned) +
        (sbiReturned ? " returnPC=" + wordHex(sbiReturned.pcAfter) +
            " error(a0)=" + wordHex(sbiReturned.registersAfter.a0) +
            " value(a1)=" + wordHex(sbiReturned.registersAfter.a1) : ""));
}
var pcHotspots = Object.keys(pcSampleCounts).map(function (key) { return {pc:key,count:pcSampleCounts[key],instruction:pcSampleInstructions[key]}; });
pcHotspots.sort(function (a,b) { return b.count-a.count; });
print("Sampled PC hotspots (1 sample / 256 instructions):");
for (var hotIndex=0; hotIndex<Math.min(16,pcHotspots.length); hotIndex++) { var hot=pcHotspots[hotIndex]; print("  PC="+hot.pc+" samples="+hot.count+" insn=0x"+(hot.instruction>>>0).toString(16)); }
print("Last executed instructions:");
var recentStart = recentExecutionCount === 96 ? recentExecutionNext : 0;
for (var recentIndex = 0; recentIndex < recentExecutionCount; recentIndex++) {
    var recent = recentExecution[(recentStart + recentIndex) % 96];
    print("  PC=" + wordHex(recent.pc) + " privilege=" + recent.privilege +
        " insn=0x" + (recent.instruction >>> 0).toString(16));
}
print("Zero-fill loop at " + wordHex(zeroFillLoopAddress) +
    " iterations=" + zeroFillLoop.iterations);
if (zeroFillLoop.first) {
    print("  first: step=" + zeroFillLoop.first.step +
        " x13=" + wordHex(zeroFillLoop.first.x13) +
        " x14=" + wordHex(zeroFillLoop.first.x14));
    print("  last: step=" + zeroFillLoop.last.step +
        " x13=" + wordHex(zeroFillLoop.last.x13) +
        " x14=" + wordHex(zeroFillLoop.last.x14));
    for (var zeroFillIndex = 0; zeroFillIndex < zeroFillLoop.samples.length; zeroFillIndex++) {
        var zeroFillSample = zeroFillLoop.samples[zeroFillIndex];
        print("  sample: iteration=" + zeroFillSample.iteration +
            " step=" + zeroFillSample.step +
            " x13=" + wordHex(zeroFillSample.x13) +
            " x14=" + wordHex(zeroFillSample.x14));
    }
}
print("Linux __memset loop branch hits=" + memsetLoopTrace.hits);
if (memsetLoopTrace.first) {
    var memsetFirst = memsetLoopTrace.first;
    var memsetLast = memsetLoopTrace.last;
    print("  first: step=" + memsetFirst.step +
        " t0=" + wordHex(memsetFirst.destinationCursor) +
        " end=" + wordHex(memsetFirst.endAddress) +
        " length=" + wordHex(memsetFirst.requestedLength));
    print("  last: step=" + memsetLast.step +
        " t0=" + wordHex(memsetLast.destinationCursor) +
        " end=" + wordHex(memsetLast.endAddress) +
        " length=" + wordHex(memsetLast.requestedLength));
    for (var memsetIndex = 0; memsetIndex < memsetLoopTrace.samples.length; memsetIndex++) {
        var memsetSample = memsetLoopTrace.samples[memsetIndex];
        print("  sample: hit=" + memsetSample.hit +
            " step=" + memsetSample.step +
            " t0=" + wordHex(memsetSample.destinationCursor) +
            " end=" + wordHex(memsetSample.endAddress) +
            " length=" + wordHex(memsetSample.requestedLength));
    }
} else {
    print("  branch PC/instruction signature not observed");
}
print("OpenSBI/CPU trap trace=" + openSbiTrapEvents.length);
for (var openTrapIndex = 0; openTrapIndex < openSbiTrapEvents.length; openTrapIndex++) {
    var openTrap = openSbiTrapEvents[openTrapIndex];
    print("  cause=" + openTrap.cause +
        " value=" + wordHex(openTrap.value) +
        " PC=" + wordHex(openTrap.pcBefore) +
        " -> " + wordHex(openTrap.pcAfter) +
        " privilege=" + openTrap.privilegeBefore + "->" + openTrap.privilegeAfter +
        " insn=0x" + openTrap.instruction.toString(16) +
        " mepc=" + wordHex(openTrap.mepc) +
        " mcause=" + wordHex(openTrap.mcause) +
        " mtval=" + wordHex(openTrap.mtval) +
        " mtvec=" + wordHex(openTrap.mtvec));
}
print("Kernel setup trace captured=" + kernelSetupTrace.length);
for (var earlySetupIndex = 0; earlySetupIndex < kernelSetupTrace.length; earlySetupIndex++) {
    var earlySetup = kernelSetupTrace[earlySetupIndex];
    print("  PC=" + wordHex(earlySetup.pc) +
        " insn=0x" + earlySetup.instruction.toString(16) +
        " privilege=" + earlySetup.privilege +
        " SATP=" + wordHex(earlySetup.satp) +
        " a0=" + wordHex(earlySetup.a0) +
        " a1=" + wordHex(earlySetup.a1) +
        " a2=" + wordHex(earlySetup.a2) +
        " mstatus=" + wordHex(earlySetup.mstatus) +
        " mtvec=" + wordHex(earlySetup.mtvec) +
        " mepc=" + wordHex(earlySetup.mepc) +
        " mcause=" + wordHex(earlySetup.mcause) +
        " mtval=" + wordHex(earlySetup.mtval) +
        " mie=" + wordHex(earlySetup.mie) +
        " mip=" + wordHex(earlySetup.mip) +
        " mideleg=" + wordHex(earlySetup.mideleg) +
        " root[2]=" + wordHex(earlySetup.root2) +
        " root[510]=" + wordHex(earlySetup.root510));
}
print("SATP writes captured=" + satpEvents.length);
for (var earlySatpIndex = 0; earlySatpIndex < satpEvents.length; earlySatpIndex++) {
    var earlySatp = satpEvents[earlySatpIndex];
    print("  SATP PC=" + wordHex(earlySatp.pc) +
        " privilege=" + earlySatp.privilege +
        " old=" + wordHex(earlySatp.oldValue) +
        " new=" + wordHex(earlySatp.newValue) +
        " a0=" + wordHex(earlySatp.a0) +
        " a1=" + wordHex(earlySatp.a1) +
        " a2=" + wordHex(earlySatp.a2) +
        " rootPTE[2]=" + wordHex(earlySatp.rootPte2));
}
if (fault) {
    print("FIRST S-MODE SYNCHRONOUS EXCEPTION: cause=" + fault.cause +
        " interrupt=false delegated=" + fault.delegated +
        " from=" + fault.from +
        " to=" + fault.to +
        " faultPC=" + wordHex(fault.pc) +
        " trapVector=" + wordHex(fault.trapVector) +
        " tval=" + wordHex(fault.value));
    print("sepc=" + wordHex(vm.csrs[fault.delegated ? 0x141 : 0x341]) +
        " stvec=" + wordHex(vm.csrs[0x105]) +
        " satp=" + wordHex(vm.csrs[0x180]));
    printWalk(fault.trace);

print("Kernel switch fetch translations=" + kernelFetchEvents.length);
for (var kernelFetchIndex = 0; kernelFetchIndex < kernelFetchEvents.length; kernelFetchIndex++) {
    var kernelFetch = kernelFetchEvents[kernelFetchIndex];
    print("  fetch PC=" + wordHex(kernelFetch.pc) +
        " VA=" + wordHex(kernelFetch.address) +
        " privilege=" + kernelFetch.privilege +
        " SATP=" + wordHex(kernelFetch.satp) +
        (kernelFetch.translated ? " PA=" + wordHex(kernelFetch.translated) : "") +
        (kernelFetch.error ? " error=" + kernelFetch.error : ""));
    printWalk(kernelFetch.walk);
}
print("Kernel switch pending-interrupt checks=" + kernelPendingInterruptEvents.length);
for (var kernelPendingIndex = 0; kernelPendingIndex < kernelPendingInterruptEvents.length; kernelPendingIndex++) {
    var kernelPending = kernelPendingInterruptEvents[kernelPendingIndex];
    print("  PC=" + wordHex(kernelPending.pc) +
        " privilege=" + kernelPending.privilege +
        " mstatus=" + wordHex(kernelPending.mstatus) +
        " mie=" + wordHex(kernelPending.mie) +
        " mip=" + wordHex(kernelPending.mip) +
        " mideleg=" + wordHex(kernelPending.mideleg) +
        " selectedCause=" + kernelPending.selectedCause);
}
print("Kernel switch trap entries=" + kernelTrapEntryEvents.length);
for (var kernelTrapIndex = 0; kernelTrapIndex < kernelTrapEntryEvents.length; kernelTrapIndex++) {
    var kernelTrapEvent = kernelTrapEntryEvents[kernelTrapIndex];
    print("  cause=" + kernelTrapEvent.cause +
        " interruptArgument=" + kernelTrapEvent.interruptArgument +
        " value=" + wordHex(kernelTrapEvent.value) +
        " faultPC=" + wordHex(kernelTrapEvent.faultPC) +
        " privilege=" + kernelTrapEvent.privilegeBefore + "->" + kernelTrapEvent.privilegeAfter +
        " trapPC=" + wordHex(kernelTrapEvent.trapPC) +
        " SATP=" + wordHex(kernelTrapEvent.satpBefore) +
        " mepc=" + wordHex(kernelTrapEvent.mepc) +
        " mcause=" + wordHex(kernelTrapEvent.mcause) +
        " mtval=" + wordHex(kernelTrapEvent.mtval) +
        " lastTrap=" + JSON.stringify(kernelTrapEvent.lastTrap));
}
print("High virtual fetches=" + virtualFetchEvents.length);
for (var fetchIndex = 0; fetchIndex < virtualFetchEvents.length; fetchIndex++) {
    var fetchEvent = virtualFetchEvents[fetchIndex];
    print("  fetch pc=" + wordHex(fetchEvent.pc) +
        " address=" + wordHex(fetchEvent.address) +
        " access=" + fetchEvent.access +
        (fetchEvent.translated ? " PA=" + wordHex(fetchEvent.translated) : "") +
        (fetchEvent.error ? " error=" + fetchEvent.error : ""));
    if (fetchEvent.walk) {
        print("    walkVA=" + wordHex(fetchEvent.walk.virtualAddress) +
            " outcome=" + fetchEvent.walk.outcome +
            " failedLevel=" + fetchEvent.walk.failedLevel);
    }
}
print("High-PC trap entries=" + trapEntryEvents.length);
for (var trapEntryIndex = 0; trapEntryIndex < trapEntryEvents.length; trapEntryIndex++) {
    var trapEntry = trapEntryEvents[trapEntryIndex];
    print("  trap cause=" + trapEntry.cause +
        " value=" + wordHex(trapEntry.value) +
        " faultPC=" + wordHex(trapEntry.faultPC) +
        " currentPC=" + wordHex(trapEntry.currentPC) +
        " satp=" + wordHex(trapEntry.satp));
}
print("Kernel page-table setup trace=" + kernelSetupTrace.length);
for (var setupIndex = 0; setupIndex < kernelSetupTrace.length; setupIndex++) {
    var setupEvent = kernelSetupTrace[setupIndex];
    print("  PC=" + wordHex(setupEvent.pc) +
        " insn=0x" + setupEvent.instruction.toString(16) +
        " privilege=" + setupEvent.privilege +
        " SATP=" + wordHex(setupEvent.satp) +
        " a0=" + wordHex(setupEvent.a0) +
        " a1=" + wordHex(setupEvent.a1) +
        " a2=" + wordHex(setupEvent.a2) +
        " mstatus=" + wordHex(setupEvent.mstatus) +
        " mtvec=" + wordHex(setupEvent.mtvec) +
        " mepc=" + wordHex(setupEvent.mepc) +
        " mcause=" + wordHex(setupEvent.mcause) +
        " mtval=" + wordHex(setupEvent.mtval) +
        " mie=" + wordHex(setupEvent.mie) +
        " mip=" + wordHex(setupEvent.mip) +
        " mideleg=" + wordHex(setupEvent.mideleg) +
        " root[2]=" + wordHex(setupEvent.root2) +
        " root[510]=" + wordHex(setupEvent.root510));
}
print("SATP snapshots=" + satpSnapshots.length);
print("SATP writes=" + satpEvents.length);
for (var satpIndex = 0; satpIndex < satpEvents.length; satpIndex++) {
    var satpEvent = satpEvents[satpIndex];
    print("  SATP pc=" + wordHex(satpEvent.pc) +
        " privilege=" + satpEvent.privilege +
        " old=" + wordHex(satpEvent.oldValue) +
        " new=" + wordHex(satpEvent.newValue) +
        " tlbBefore=" + satpEvent.tlbEntriesBefore);
}
print("SFENCE.VMA executions=" + sfenceEvents.length);
for (var sfenceIndex = 0; sfenceIndex < sfenceEvents.length; sfenceIndex++) {
    var sfenceEvent = sfenceEvents[sfenceIndex];
    print("  SFENCE pc=" + wordHex(sfenceEvent.pc) +
        " privilege=" + sfenceEvent.privilege +
        " va=" + (sfenceEvent.va ? wordHex(sfenceEvent.va) : "all") +
        " asid=" + (sfenceEvent.asid === null ? "all" : sfenceEvent.asid) +
        " tlb=" + sfenceEvent.entriesBefore + "->" + sfenceEvent.entriesAfter);
}
print("Root PTE[2] writes=" + rootPteEvents.length);
for (var rootEventIndex = 0; rootEventIndex < rootPteEvents.length; rootEventIndex++) {
    var rootEvent = rootPteEvents[rootEventIndex];
    print("  " + rootEvent.kind + " pc=" + wordHex(rootEvent.pc) +
        " privilege=" + rootEvent.privilege +
        " address=" + wordHex(rootEvent.address) +
        " width=" + rootEvent.width +
        " value=" + (rootEvent.value && typeof rootEvent.value.hi === "number" ?
            wordHex(rootEvent.value) : "0x" + (rootEvent.value >>> 0).toString(16)) +
        " PTE=" + wordHex(rootEvent.pteBefore) + "->" + wordHex(rootEvent.pteAfter));
}
print("PC transitions=" + pcTransitionEvents.length);
for (var pcEventIndex = 0; pcEventIndex < pcTransitionEvents.length; pcEventIndex++) {
    var pcEvent = pcTransitionEvents[pcEventIndex];
    print("  PC " + wordHex(pcEvent.from) + " -> " + wordHex(pcEvent.to) +
        " privilege=" + pcEvent.privilegeBefore + "->" + pcEvent.privilegeAfter +
        " satp=" + wordHex(pcEvent.satp));
}
    var rootTable = W.fromUnsigned32(0x81725000);
    var nonzeroRootEntries = [];
    for (var pteIndex = 0; pteIndex < 512; pteIndex++) {
        var rootPteAddress = W.add(rootTable, W.fromUnsigned32(pteIndex * 8));
        var rootPte = vm.load64(rootPteAddress);
        if (!W.isZero(rootPte)) {
            nonzeroRootEntries.push(pteIndex + ":0x" + W.toHex(rootPte));
        }
    }
    print("Root table nonzero PTEs=" +
        (nonzeroRootEntries.length ? nonzeroRootEntries.join(",") : "(none)"));
    print("Watched kernel-window writes=" + pageTableWriteLog.length);
    for (var writeIndex = 0; writeIndex < pageTableWriteLog.length; writeIndex++) {
        var write = pageTableWriteLog[writeIndex];
        print("  " + write.kind + " address=" + wordHex(write.address) +
            " value=" + (write.value && typeof write.value.hi === "number" ?
                wordHex(write.value) : "0x" + (write.value >>> 0).toString(16)));
    }
} else {
    print("No S-mode memory fault observed within the diagnostic step limit.");
    printWalk(vm.lastSv39Walk);
}
