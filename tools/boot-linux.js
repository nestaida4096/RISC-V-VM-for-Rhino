/*
 * Load a locally built RV32 Linux Image and initramfs, prepare the guest,
 * transfer the CPU state to the kernel entry point, and run a bounded slice.
 *
 * Run from the repository root:
 *   tools\\run-rhino.bat tools\\boot-linux.js
 *   tools\\run-rhino.bat tools\\boot-linux.js dist\\rv32-linux\\Image dist\\rv32-linux\\initramfs.cpio.gz 1000000
 *
 * Rhino provides Java interop only at this host boundary for file access.
 * The emulator modules themselves remain pure ES5 JavaScript.
 *
 * Rhino's shell exposes command-line parameters through the top-level
 * 'arguments' variable. Capture it before entering this IIFE so the function's
 * own empty arguments object does not hide the script parameters.
 */
var scriptArguments = (typeof arguments !== "undefined") ? arguments : [];

(function () {
    "use strict";

    function readBinary(path, label) {
        var file = new java.io.File(path);
        if (!file.isFile()) {
            throw new Error(label + " not found: " + file.getAbsolutePath());
        }
        var bytes = java.nio.file.Files.readAllBytes(file.toPath());
        if (!bytes || bytes.length === 0) {
            throw new Error(label + " is empty: " + file.getAbsolutePath());
        }
        print("INFO: " + label + ": " + file.getAbsolutePath() +
            " (" + bytes.length + " bytes)");
        return bytes;
    }

    var args = scriptArguments;
    var kernelPath = args.length > 0 ? String(args[0]) : "dist/rv32-linux/Image";
    var initrdPath = args.length > 1 ? String(args[1]) : "dist/rv32-linux/initramfs.cpio.gz";
    var maxSteps = args.length > 2 ? parseInt(args[2], 10) : 100000;
    if (!isFinite(maxSteps) || maxSteps < 1 || Math.floor(maxSteps) !== maxSteps) {
        throw new Error("Instruction budget must be a positive integer");
    }
    print("INFO: received " + args.length + " script arguments");
    print("INFO: instruction budget=" + maxSteps);

    load("src/rv32.js");
    load("src/rv32-privileged.js");
    load("src/platform.js");
    load("src/sv32.js");
    load("src/fdt.js");
    load("src/sbi.js");
    load("src/linux-machine.js");

    var kernelBytes = readBinary(kernelPath, "Linux kernel Image");
    var initrdBytes = readBinary(initrdPath, "Linux initramfs");

    var serialOutput = "";
    var machine = RV32LinuxMachine.create({
        ramBase: 0x80000000,
        ramSize: 128 * 1024 * 1024,
        clockHz: 10000000,
        onOutput: function (character) {
            serialOutput += character;
        }
    });

    var boot = machine.prepare(kernelBytes, initrdBytes, {
        bootargs: "console=ttyS0 earlycon=sbi rdinit=/init"
    });

    print("PASS: kernel and initramfs loaded into guest RAM");
    print("INFO: kernel entry=0x" + boot.entry.toString(16));
    print("INFO: DTB=0x" + boot.dtbAddress.toString(16) +
        " (" + boot.dtbSize + " bytes)");
    print("INFO: initrd=0x" + boot.initrdStart.toString(16) +
        "-0x" + boot.initrdEnd.toString(16));
    print("INFO: CPU handoff: privilege=S, a0=" + boot.hartId +
        ", a1=0x" + machine.vm.regs[11].toString(16));
    print("INFO: executing up to " + maxSteps + " guest instructions");

    // Preserve the first traps: the live CSRs are overwritten by later traps.
    var trapHistory = [];
    var originalTakeTrap = machine.vm._takeTrap;
    if (typeof originalTakeTrap === "function") {
        machine.vm._takeTrap = function (cause, value, interrupt) {
            var beforePc = this.pc >>> 0;
            var beforePrivilege = this.privilege;
            originalTakeTrap.call(this, cause, value, interrupt);
            if (trapHistory.length < 32) {
                trapHistory.push({
                    cause: cause,
                    value: value >>> 0,
                    interrupt: !!interrupt,
                    pc: beforePc,
                    privilege: beforePrivilege,
                    target: this.pc >>> 0,
                    targetPrivilege: this.privilege
                });
            }
        };
    }

    // Record SBI calls at the firmware boundary. The CPU core invokes
    // machine.sbi.handleEcall() directly for S-mode ECALL instructions.
    var sbiCallHistory = [];
    var originalSbiHandleEcall = machine.sbi.handleEcall;
    machine.sbi.handleEcall = function () {
        var vm = machine.vm;
        var call = {
            pc: vm.pc >>> 0,
            mepc: vm.csrs.mepc >>> 0,
            ext: vm.regs[17] >>> 0,
            fid: vm.regs[16] >>> 0,
            a0: vm.regs[10] >>> 0,
            a1: vm.regs[11] >>> 0,
            a2: vm.regs[12] >>> 0
        };
        var handled = originalSbiHandleEcall.call(this);
        call.returnA0 = vm.regs[10] >>> 0;
        call.returnA1 = vm.regs[11] >>> 0;
        if (sbiCallHistory.length < 32) sbiCallHistory.push(call);
        return handled;
    };

    print("===== Kernel entry words =====");
    var wordIndex;
    for (wordIndex = 0; wordIndex < 8; wordIndex++) {
        print("0x" + ((boot.entry + wordIndex * 4) >>> 0).toString(16) +
            ": 0x" + (machine.vm.load32((boot.entry + wordIndex * 4) >>> 0) >>> 0).toString(16));
    }

    // Temporary call-count profiling. This intentionally counts invocations,
    // not elapsed time; wrapper overhead means do not use this run as a speed benchmark.
    var profileCounters = {};

    function countCalls(object, method, label) {
        var original = object[method];
        if (typeof original !== "function") {
            profileCounters[label] = "unavailable";
            return;
        }
        profileCounters[label] = 0;
        object[method] = function () {
            profileCounters[label]++;
            return original.apply(this, arguments);
        };
    }

    countCalls(machine.vm, "step", "vm.step");
    countCalls(machine.vm, "_checkInterrupt", "interrupt.check");
    countCalls(machine.vm, "_fetchInstruction", "instruction.fetch");

    countCalls(machine.vm, "load8", "memory.load8");
    countCalls(machine.vm, "load16", "memory.load16");
    countCalls(machine.vm, "load32", "memory.load32");
    countCalls(machine.vm, "store8", "memory.store8");
    countCalls(machine.vm, "store16", "memory.store16");
    countCalls(machine.vm, "store32", "memory.store32");

    countCalls(machine.platform, "tick", "platform.tick");
    countCalls(machine.platform, "_refreshInterrupts", "interrupt.refresh");

    var profileStart = java.lang.System.nanoTime();
    var result = machine.run(maxSteps);
    var profileElapsed =
        (java.lang.System.nanoTime() - profileStart) / 1000000000.0;

    print("===== Performance call-count profile =====");
    print("elapsed=" + profileElapsed.toFixed(3) + " sec");
    print("instructions=" + result.steps);
    print("MIPS=" + (result.steps / profileElapsed / 1000000).toFixed(5));
    var profileName;
    for (profileName in profileCounters) {
        if (profileCounters.hasOwnProperty(profileName)) {
            print(profileName + "=" + profileCounters[profileName]);
        }
    }

    // Read page-table entries through the raw RAM backing store. These reads
    // deliberately bypass Sv32 translation so diagnostics remain usable after
    // a page fault redirects execution to stvec=0.
    function rawPhysicalRead32(address) {
        var offset = machine.vm._ramIndex(address >>> 0, 4);
        return (machine.vm._readRamByte(offset) |
            (machine.vm._readRamByte(offset + 1) << 8) |
            (machine.vm._readRamByte(offset + 2) << 16) |
            (machine.vm._readRamByte(offset + 3) << 24)) >>> 0;
    }
    function printPageWalk(virtualAddress) {
        var satp = machine.vm.csrs.satp >>> 0;
        var rootPpn = satp & 0x003fffff;
        var vpn1 = (virtualAddress >>> 22) & 1023;
        var vpn0 = (virtualAddress >>> 12) & 1023;
        var rootAddress = ((rootPpn << 12) + vpn1 * 4) >>> 0;
        var rootPte = rawPhysicalRead32(rootAddress);
        print("===== Sv32 page-walk diagnostic =====");
        print("VA=0x" + (virtualAddress >>> 0).toString(16) +
            " rootPT=0x" + ((rootPpn << 12) >>> 0).toString(16) +
            " VPN1=" + vpn1 + " VPN0=" + vpn0);
        print("rootPTE address=0x" + rootAddress.toString(16) +
            " value=0x" + rootPte.toString(16));
        var nonzeroRootEntries = [];
        var rootIndex;
        for (rootIndex = 0; rootIndex < 1024; rootIndex++) {
            var candidate = rawPhysicalRead32(((rootPpn << 12) + rootIndex * 4) >>> 0);
            if (candidate !== 0) {
                nonzeroRootEntries.push(rootIndex + ":0x" + candidate.toString(16));
            }
        }
        print("nonzero root PTEs (" + nonzeroRootEntries.length + "): " +
            (nonzeroRootEntries.length ? nonzeroRootEntries.join(", ") : "(none)"));
        var rootBase = (rootPpn << 12) >>> 0;
        print("root page first 16 words:");
        for (rootIndex = 0; rootIndex < 16; rootIndex++) {
            print("  +0x" + (rootIndex * 4).toString(16) + "=0x" +
                rawPhysicalRead32((rootBase + rootIndex * 4) >>> 0).toString(16));
        }
        if ((rootPte & 1) && !(rootPte & 0x0e)) {
            var nextPpn = rootPte >>> 10;
            var leafAddress = (((nextPpn << 12) + vpn0 * 4) >>> 0);
            var leafPte = rawPhysicalRead32(leafAddress);
            print("level0PT=0x" + ((nextPpn << 12) >>> 0).toString(16) +
                " leafPTE address=0x" + leafAddress.toString(16) +
                " value=0x" + leafPte.toString(16));
        } else {
            print("root entry is invalid or a level-1 leaf");
        }
    }
    printPageWalk(0x80400088);
    printPageWalk(0x80400000);
    print("===== Linux serial output =====");
    if (serialOutput.length) print(serialOutput);
    else print("(no serial output in this instruction slice)");
    print("===== VM status =====");
    print("steps=" + result.steps);
    print("pc=0x" + result.pc.toString(16));
    print("privilege=" + result.privilege);
    print("halted=" + result.halted);
    print("shutdown=" + result.shutdown);
    print("mtime=" + result.mtime);

    // The RV32 register file is indexed by architectural register number.
    // These saved registers are useful when execution stops inside
    // memmap_init_range(), where they hold the current PFN and loop bounds.
    print("===== Memory initialization registers =====");
    function printRegister(name, index) {
        print(name + "=0x" + (machine.vm.regs[index] >>> 0).toString(16));
    }
    printRegister("s1 (x9)", 9);
    printRegister("s2 (x18)", 18);
    printRegister("s3 (x19)", 19);
    printRegister("s8 (x24)", 24);
    if (result.shutdown) print("shutdownReason=" + result.shutdownReason);

    // Capture the IDR allocator's live arguments and callee-saved state when
    // the instruction budget ends inside idr_get_free(). Register numbers
    // follow the architectural RV32 x-register numbering.
    print("===== IDR search registers =====");
    var idrRegisterIndex;
    for (idrRegisterIndex = 10; idrRegisterIndex <= 17; idrRegisterIndex++) {
        printRegister("x" + idrRegisterIndex + " (a" + (idrRegisterIndex - 10) + ")", idrRegisterIndex);
    }
    printRegister("s2 (x18)", 18);
    printRegister("s6 (x22)", 22);
    printRegister("s8 (x24)", 24);
    printRegister("s10 (x26)", 26);
    printRegister("s11 (x27)", 27);

    // CSR diagnostics help identify traps that redirect execution away from
    // the Linux Image entry point (for example, an exception to stvec=0).
    var csrs = machine.vm.csrs || {};
    function printCsr(name) {
        var value = csrs[name];
        if (typeof value === "number") {
            print(name + "=0x" + (value >>> 0).toString(16));
        } else {
            print(name + "=<unavailable>");
        }
    }
    print("===== SBI calls (first 32) =====");
    if (!sbiCallHistory.length) print("(no SBI calls recorded)");
    for (var sbiIndex = 0; sbiIndex < sbiCallHistory.length; sbiIndex++) {
        var sbiCall = sbiCallHistory[sbiIndex];
        print("#" + sbiIndex +
            " pc=0x" + sbiCall.pc.toString(16) +
            " mepc=0x" + sbiCall.mepc.toString(16) +
            " ext=0x" + sbiCall.ext.toString(16) +
            " fid=0x" + sbiCall.fid.toString(16) +
            " a0=0x" + sbiCall.a0.toString(16) +
            " a1=0x" + sbiCall.a1.toString(16) +
            " a2=0x" + sbiCall.a2.toString(16) +
            " -> a0=0x" + sbiCall.returnA0.toString(16) +
            " a1=0x" + sbiCall.returnA1.toString(16));
    }

    print("===== Trap history (first 32) =====");
    if (!trapHistory.length) print("(no traps recorded)");
    for (var trapIndex = 0; trapIndex < trapHistory.length; trapIndex++) {
        var trap = trapHistory[trapIndex];
        print("#" + trapIndex +
            " cause=" + trap.cause +
            " value=0x" + trap.value.toString(16) +
            " interrupt=" + trap.interrupt +
            " pc=0x" + trap.pc.toString(16) +
            " privilege=" + trap.privilege +
            " target=0x" + trap.target.toString(16) +
            " targetPrivilege=" + trap.targetPrivilege);
    }
    print("===== Trap diagnostics =====");
    printCsr("scause");
    printCsr("sepc");
    printCsr("stval");
    printCsr("stvec");
    printCsr("mcause");
    printCsr("mepc");
    printCsr("mtval");
    printCsr("satp");
    printCsr("mstatus");
    if (!result.halted && result.steps >= maxSteps) {
        print("INFO: instruction budget exhausted; this is not by itself a Linux boot failure or success.");
    }
}());
