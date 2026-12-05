/*
 * Load a locally built RV32 Linux Image and initramfs, prepare the guest,
 * transfer the CPU state to the kernel entry point, and run a bounded slice.
 *
 * This script runs on both the Rhino reference launcher and the GraalJS host.
 * The emulator modules themselves remain pure ES5 JavaScript.
 *
 * Capture the shell-provided arguments before entering this IIFE. The host
 * launchers expose the same arguments array for runtime parity.
 */
var scriptArguments = (typeof arguments !== "undefined") ? arguments : [];

(function () {
    "use strict";

    var hostBridge = (typeof host !== "undefined") ? host : null;

    function nanoTime() {
        return hostBridge ? hostBridge.nanoTime() : java.lang.System.nanoTime();
    }

    // Timings inside this script start after the JVM and runtime have launched.
    // The outer command timer is required to include JVM startup.
    var scriptStartNanos = nanoTime();
    var phaseStartNanos = scriptStartNanos;
    var timing = {};

    function finishPhase(name) {
        var now = nanoTime();
        timing[name] = (now - phaseStartNanos) / 1000000000.0;
        phaseStartNanos = now;
    }

    function readBinary(path, label) {
        var bytes;
        var absolutePath;
        if (hostBridge) {
            bytes = hostBridge.readBinary(path);
            absolutePath = hostBridge.absolutePath(path);
        } else {
            var file = new java.io.File(path);
            if (!file.isFile()) {
                throw new Error(label + " not found: " + file.getAbsolutePath());
            }
            bytes = java.nio.file.Files.readAllBytes(file.toPath());
            absolutePath = file.getAbsolutePath();
        }
        if (!bytes || bytes.length === 0) {
            throw new Error(label + " is empty: " + absolutePath);
        }
        print("INFO: " + label + ": " + absolutePath +
            " (" + bytes.length + " bytes)");
        return bytes;
    }

    var args = scriptArguments;
    var kernelPath = args.length > 0 ? String(args[0]) : "dist/rv32-linux/Image";
    var initrdPath = args.length > 1 ? String(args[1]) : "dist/rv32-linux/initramfs.cpio.gz";
    var interactive = args.length > 2 && String(args[2]) === "--interactive";
    var maxSteps = args.length > 2 && !interactive ? parseInt(args[2], 10) : 100000;
    var diagnostics = args.length > 3 && String(args[3]) === "--diagnostics";
    if (!interactive && (!isFinite(maxSteps) || maxSteps < 1 || Math.floor(maxSteps) !== maxSteps)) {
        throw new Error("Instruction budget must be a positive integer");
    }
    print("INFO: received " + args.length + " script arguments");
    print("INFO: execution mode=" + (interactive ? "interactive (unlimited)" : "bounded"));
    if (!interactive) print("INFO: instruction budget=" + maxSteps);
    print("INFO: diagnostics=" + (diagnostics ? "enabled" : "disabled"));

    load("src/rv32.js");
    load("src/rv32-privileged.js");
    load("src/platform.js");
    load("src/sv32.js");
    load("src/fdt.js");
    load("src/sbi.js");
    load("src/linux-machine.js");
    finishPhase("moduleLoad");

    var kernelBytes = readBinary(kernelPath, "Linux kernel Image");
    var initrdBytes = readBinary(initrdPath, "Linux initramfs");
    finishPhase("imageRead");

    var serialOutput = "";
    var machine = RV32LinuxMachine.create({
        ramBase: 0x80000000,
        ramSize: 128 * 1024 * 1024,
        clockHz: 10000000,
        onOutput: function (character) {
            serialOutput += character;
            if (hostBridge && typeof hostBridge.writeSerial === "function") {
                hostBridge.writeSerial(character);
            }
        }
    });

    finishPhase("machineCreate");

    var boot = machine.prepare(kernelBytes, initrdBytes, {
        bootargs: "console=ttyS0 earlycon=sbi rdinit=/init"
    });
    finishPhase("linuxPrepare");

    print("PASS: kernel and initramfs loaded into guest RAM");
    print("INFO: kernel entry=0x" + boot.entry.toString(16));
    print("INFO: DTB=0x" + boot.dtbAddress.toString(16) +
        " (" + boot.dtbSize + " bytes)");
    print("INFO: initrd=0x" + boot.initrdStart.toString(16) +
        "-0x" + boot.initrdEnd.toString(16));
    print("INFO: CPU handoff: privilege=S, a0=" + boot.hartId +
        ", a1=0x" + machine.vm.regs[11].toString(16));
    print("INFO: executing " + (interactive ?
        "without an instruction limit" : "up to " + maxSteps + " guest instructions"));

    if (diagnostics) {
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

    }

    // Run in bounded slices so host input is polled while the guest is active.
    // Interactive mode repeats slices until the guest halts or requests shutdown.
    var runStartNanos = nanoTime();
    var result = null;
    var executedSteps = 0;
    var batchSize = 100000;
    var continueRunning = true;
    while (continueRunning) {
        if (hostBridge && typeof hostBridge.readInput === "function") {
            var pendingInput = hostBridge.readInput();
            if (pendingInput) machine.pushConsoleInput(String(pendingInput));
        }

        var sliceSize = interactive ? batchSize :
            Math.min(batchSize, maxSteps - executedSteps);
        if (sliceSize <= 0) break;
        result = machine.run(sliceSize);
        executedSteps += result.steps;

        if (result.shutdown && result.resetType !== 0) {
            print("INFO: guest requested reboot (reset_type=" +
                result.resetType + ", reason=" + result.shutdownReason + ")");
            boot = machine.prepare(kernelBytes, initrdBytes, {
                bootargs: "console=ttyS0 earlycon=sbi rdinit=/init"
            });
        } else if (result.halted || result.shutdown) {
            if (result.shutdown) {
                print("INFO: guest requested poweroff (reason=" +
                    result.shutdownReason + ")");
            }
            continueRunning = false;
        } else if (!interactive && executedSteps >= maxSteps) {
            continueRunning = false;
        }
    }
    if (!result) result = machine.getStatus();
    result.steps = executedSteps;
    var runElapsed = (nanoTime() - runStartNanos) / 1000000000.0;
    timing.instructionExecution = runElapsed;

    var scriptElapsed =
        (nanoTime() - scriptStartNanos) / 1000000000.0;
    print("===== Wall-clock breakdown (JVM startup excluded) =====");
    print("moduleLoad=" + timing.moduleLoad.toFixed(3) + " sec");
    print("imageRead=" + timing.imageRead.toFixed(3) + " sec");
    print("machineCreate=" + timing.machineCreate.toFixed(3) + " sec");
    print("linuxPrepare=" + timing.linuxPrepare.toFixed(3) + " sec");
    print("instructionExecution=" + timing.instructionExecution.toFixed(3) + " sec");
    print("scriptTotal=" + scriptElapsed.toFixed(3) + " sec");

    // Serial output is part of the normal boot result, not optional diagnostics.
    // Always expose both its byte-independent JS character count and captured text.
    print("===== Linux serial output =====");
    print("characters=" + serialOutput.length);
    if (serialOutput.length && (!hostBridge ||
        typeof hostBridge.writeSerial !== "function")) {
        print(serialOutput);
    } else if (!serialOutput.length) {
        print("(no serial output captured)");
    }

    if (diagnostics) {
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
        // Early instruction budgets may stop before Linux enables Sv32.
        // In that state satp=0 and VPN-derived offsets are not physical page-table addresses.
        if ((satp >>> 31) !== 1) {
            print("===== Sv32 page-walk diagnostic =====");
            print("skipped: Sv32 is not enabled (satp=0x" + satp.toString(16) + ")");
            return;
        }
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

    // Capture sort_r() stack frame to identify its caller.
    print("===== sort_r stack diagnostics =====");

    var stackPointer = machine.vm.regs[2] >>> 0;
    var returnAddress = machine.vm.regs[1] >>> 0;
    var framePointer = machine.vm.regs[8] >>> 0;
    var savedRaVirtual = (stackPointer + 92) >>> 0;

    print("sp (x2)=0x" + stackPointer.toString(16));
    print("ra (x1)=0x" + returnAddress.toString(16));
    print("s0 (x8)=0x" + framePointer.toString(16));
    print("saved ra virtual=0x" + savedRaVirtual.toString(16));
    print("expected s0=0x" + ((stackPointer + 96) >>> 0).toString(16));

    try {
        var savedRaPhysical =
            machine.vm.translateAddress(savedRaVirtual, "load");

        var savedRa =
            rawPhysicalRead32(savedRaPhysical) >>> 0;

        print("saved ra physical=0x" +
            savedRaPhysical.toString(16));
        print("saved ra value=0x" +
            savedRa.toString(16));

        // sort() saves its caller's return address at s0 - 4.
        // Here sort()'s frame pointer is the current sort_r() s0.
        var sortSavedRaVirtual = (framePointer + 28) >>> 0;
        var sortSavedRaPhysical =
            machine.vm.translateAddress(sortSavedRaVirtual, "load");
        var sortSavedRa =
            rawPhysicalRead32(sortSavedRaPhysical) >>> 0;

        print("sort saved ra virtual=0x" +
            sortSavedRaVirtual.toString(16));
        print("sort saved ra physical=0x" +
            sortSavedRaPhysical.toString(16));
        print("sort caller return address=0x" +
            sortSavedRa.toString(16));
    } catch (stackError) {
        print("stack read failed: " + stackError);
    }
    // Inspect the active create_pgd_mapping() frame and unwind its caller.
    // This is useful when the instruction budget stops inside __memset(),
    // which preserves s0 while clearing a page-table page.
    print("===== create_pgd_mapping stack diagnostics =====");
    try {
        var pgdFramePointer = machine.vm.regs[8] >>> 0;
        var pgdSavedRaVirtual = (pgdFramePointer - 4) >>> 0;
        var pgdSavedRaPhysical =
            machine.vm.translateAddress(pgdSavedRaVirtual, "load");
        var pgdSavedRa =
            rawPhysicalRead32(pgdSavedRaPhysical) >>> 0;

        print("current s0=0x" + pgdFramePointer.toString(16));
        print("create_pgd_mapping saved ra virtual=0x" +
            pgdSavedRaVirtual.toString(16));
        print("create_pgd_mapping saved ra physical=0x" +
            pgdSavedRaPhysical.toString(16));
        print("create_pgd_mapping caller return address=0x" +
            pgdSavedRa.toString(16));

        // create_pgd_mapping() saves its caller's s0 at s0 - 8.
        // create_linear_mapping_range() saves its return address at s0 - 4.
        print("===== mapping caller stack diagnostics =====");
        var linearFramePointerVirtual =
            (pgdFramePointer - 8) >>> 0;
        var linearFramePointerPhysical =
            machine.vm.translateAddress(
                linearFramePointerVirtual, "load");
        var linearFramePointer =
            rawPhysicalRead32(linearFramePointerPhysical) >>> 0;

        print("create_linear_mapping_range s0 slot virtual=0x" +
            linearFramePointerVirtual.toString(16));
        print("create_linear_mapping_range s0=0x" +
            linearFramePointer.toString(16));

        var linearSavedRaVirtual =
            (linearFramePointer - 4) >>> 0;
        var linearSavedRaPhysical =
            machine.vm.translateAddress(
                linearSavedRaVirtual, "load");
        var linearSavedRa =
            rawPhysicalRead32(linearSavedRaPhysical) >>> 0;

        print("create_linear_mapping_range saved ra virtual=0x" +
            linearSavedRaVirtual.toString(16));
        print("create_linear_mapping_range saved ra physical=0x" +
            linearSavedRaPhysical.toString(16));
        print("create_linear_mapping_range saved ra=0x" +
            linearSavedRa.toString(16));
    } catch (mappingStackError) {
        print("mapping stack read failed: " + mappingStackError);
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
    }

}());
