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
    var maxSteps = args.length > 2 ? parseInt(args[2], 10) : 100000;
    var diagnostics = args.length > 3 && String(args[3]) === "--diagnostics";
    if (!isFinite(maxSteps) || maxSteps < 1 || Math.floor(maxSteps) !== maxSteps) {
        throw new Error("Instruction budget must be a positive integer");
    }
    print("INFO: received " + args.length + " script arguments");
    print("INFO: instruction budget=" + maxSteps);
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
            // Forward guest UART output immediately instead of waiting until
            // machine.run() returns. Flush so long instruction slices remain
            // observable while the guest is running.
            java.lang.System.out.print(character);
            java.lang.System.out.flush();
        }
    });

    // Distinguish SBI console writes from guest UART MMIO writes.
    var serialWriteDiagnostics = {
        sbiWrites: 0,
        uartMmioWrites: 0,
        registerCounts: {},
        writes: []
    };
    var insideSbiEcall = false;

    if (diagnostics) {
        var originalPlatformUartWrite = machine.platform._uartWrite;
        machine.platform._uartWrite = function (register, value) {
            var source = insideSbiEcall ? "SBI" : "UART-MMIO";
            var key = source + ":reg" + register;
            var vm = machine.vm;

            serialWriteDiagnostics.registerCounts[key] =
                (serialWriteDiagnostics.registerCounts[key] || 0) + 1;

            if (register === 0) {
                if (insideSbiEcall) serialWriteDiagnostics.sbiWrites++;
                else serialWriteDiagnostics.uartMmioWrites++;
            }

            if (serialWriteDiagnostics.writes.length < 128) {
                serialWriteDiagnostics.writes.push({
                    source: source,
                    register: register,
                    value: value & 255,
                    pc: vm.pc >>> 0,
                    instruction: vm._currentRawInstruction >>> 0,
                    ra: vm.regs[1] >>> 0,
                    sp: vm.regs[2] >>> 0,
                    s0: vm.regs[8] >>> 0,
                    a0: vm.regs[10] >>> 0,
                    a1: vm.regs[11] >>> 0,
                    a2: vm.regs[12] >>> 0,
                    dlab: !!(this.uart[3] & 0x80),
                    lcr: this.uart[3] & 255,
                    ier: this.uart[1] & 255,
                    fcr: this.uartFCR & 255,
                    dll: this.uartDLL & 255,
                    dlm: this.uartDLM & 255
                });
            }

            return originalPlatformUartWrite.call(this, register, value);
        };

        var originalDiagnosticSbiEcall = machine.sbi.handleEcall;
        machine.sbi.handleEcall = function () {
            insideSbiEcall = true;
            try {
                return originalDiagnosticSbiEcall.call(this);
            } finally {
                insideSbiEcall = false;
            }
        };
    }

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
    print("INFO: executing up to " + maxSteps + " guest instructions");

    if (diagnostics) {
    // Preserve the first traps: the live CSRs are overwritten by later traps.
    var trapHistory = [];
    var trapCounts = {};
    var lastTrap = null;
    var originalTakeTrap = machine.vm._takeTrap;
    if (typeof originalTakeTrap === "function") {
        machine.vm._takeTrap = function (cause, value, interrupt) {
            var beforePc = this.pc >>> 0;
            var beforePrivilege = this.privilege;
            originalTakeTrap.call(this, cause, value, interrupt);
            var trapKey = (interrupt ? "interrupt-" : "exception-") + cause;
            trapCounts[trapKey] = (trapCounts[trapKey] || 0) + 1;
            var trapRecord = {
                cause: cause,
                value: value >>> 0,
                interrupt: !!interrupt,
                pc: beforePc,
                privilege: beforePrivilege,
                target: this.pc >>> 0,
                targetPrivilege: this.privilege,
                scause: this.csrs.scause >>> 0,
                sepc: this.csrs.sepc >>> 0,
                stval: this.csrs.stval >>> 0,
                stvec: this.csrs.stvec >>> 0,
                mcause: this.csrs.mcause >>> 0,
                mepc: this.csrs.mepc >>> 0,
                mtval: this.csrs.mtval >>> 0,
                mtvec: this.csrs.mtvec >>> 0,
                mstatus: this.csrs.mstatus >>> 0,
                sscratch: this.csrs.sscratch >>> 0,
                registers: this.regs.slice(0)
            };
            lastTrap = trapRecord;
            if (trapHistory.length < 32) trapHistory.push(trapRecord);
        };
    }

    // Capture the exact virtual address and instruction PC at the point
    // Sv32 translation fails, before pageFault() redirects the PC to stvec.
    var pageFaultHistory = [];
    var pageFaultCounts = {};
    var originalTranslateAddress = machine.vm.translateAddress;
    if (typeof originalTranslateAddress === "function") {
        machine.vm.translateAddress = function (address, access) {
            var beforePc = this.pc >>> 0;
            var beforePrivilege = this.privilege;
            var beforeRegisters = this.regs.slice(0);
            var beforeRawInstruction = this._currentRawInstruction;
            var beforeInstructionLength = this._currentInstructionLength;
            try {
                return originalTranslateAddress.call(this, address, access);
            } catch (translationError) {
                if (translationError && translationError.rv32PageFault) {
                    var key = access + "-" + (address >>> 0).toString(16);
                    pageFaultCounts[key] = (pageFaultCounts[key] || 0) + 1;
                    if (pageFaultHistory.length < 64) {
                        pageFaultHistory.push({
                            access: access,
                            address: address >>> 0,
                            pc: beforePc,
                            privilege: beforePrivilege,
                            rawInstruction: beforeRawInstruction >>> 0,
                            instructionLength: beforeInstructionLength,
                            sscratch: this.csrs.sscratch >>> 0,
                            registers: beforeRegisters
                        });
                    }
                }
                throw translationError;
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

    // Guest execution and its timing must run regardless of diagnostics.
    // In diagnostic mode, report bounded progress while the synchronous VM
    // run loop is still executing (rather than only after machine.run returns).
    var progressInterval = 10000000;
    var nextProgressStep = progressInterval;
    var progressStartNanos = nanoTime();
    var originalVmStep = machine.vm.step;
    var consoleWriteEntry = 0xc04d7854;
    var consoleWriteCaptureCount = 0;
    if (diagnostics) {
        machine.vm.step = function () {
            // Capture the printk buffer arguments before executing the first
            // instruction of serial8250_console_write().
            if ((this.pc >>> 0) === consoleWriteEntry &&
                consoleWriteCaptureCount < 8) {
                consoleWriteCaptureCount++;

                var stringAddress = this.regs[11] >>> 0;
                var stringLength = this.regs[12] >>> 0;
                var captureLength = Math.min(stringLength, 64);
                var hexBytes = [];
                var ascii = "";
                var captureIndex;

                for (captureIndex = 0;
                     captureIndex < captureLength;
                     captureIndex++) {
                    try {
                        var byteValue = this.load8(
                            (stringAddress + captureIndex) >>> 0
                        ) & 255;
                        hexBytes.push(
                            ("0" + byteValue.toString(16)).slice(-2)
                        );
                        ascii += byteValue >= 32 && byteValue <= 126
                            ? String.fromCharCode(byteValue)
                            : ".";
                    } catch (captureError) {
                        hexBytes.push("??");
                        ascii += "?";
                        break;
                    }
                }

                print("===== serial8250_console_write input #" +
                    consoleWriteCaptureCount + " =====");
                print("PC=0x" + (this.pc >>> 0).toString(16));
                print("A1=0x" + stringAddress.toString(16));
                print("A2=" + stringLength);
                print("captured=" + captureLength);
                print("hex=" + hexBytes.join(" "));
                print("ascii=[" + ascii + "]");
            }

            var stepResult = originalVmStep.call(this);
            if (this.steps >= nextProgressStep) {
                var now = nanoTime();
                var elapsed = (now - progressStartNanos) / 1000000000.0;
                print("\n===== Linux execution progress =====");
                print("steps=" + this.steps + "/" + maxSteps +
                    " pc=0x" + (this.pc >>> 0).toString(16) +
                    " privilege=" + this.privilege +
                    " mtime=" + machine.platform.mtime);
                print("elapsed=" + elapsed.toFixed(1) + " sec" +
                    " serialChars=" + serialOutput.length +
                    " SBIwrites=" + serialWriteDiagnostics.sbiWrites +
                    " UARTwrites=" + serialWriteDiagnostics.uartMmioWrites);
                nextProgressStep += progressInterval;
            }
            return stepResult;
        };
    }
    var runStartNanos = nanoTime();
    var result = machine.run(maxSteps);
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
    print("===== Serial write diagnostics =====");
    print("SBI UART register-0 writes=" +
        serialWriteDiagnostics.sbiWrites);
    print("16550 UART MMIO register-0 writes=" +
        serialWriteDiagnostics.uartMmioWrites);

    print("===== UART register write counts =====");
    var serialRegisterKeys =
        Object.keys(serialWriteDiagnostics.registerCounts).sort();

    for (var countIndex = 0;
         countIndex < serialRegisterKeys.length;
         countIndex++) {
        var countKey = serialRegisterKeys[countIndex];
        print(countKey + "=" +
            serialWriteDiagnostics.registerCounts[countKey]);
    }

    print("===== First UART register writes =====");

    for (var serialIndex = 0;
         serialIndex < serialWriteDiagnostics.writes.length;
         serialIndex++) {
        var serialWrite = serialWriteDiagnostics.writes[serialIndex];

        print("#" + serialIndex +
            " source=" + serialWrite.source +
            " reg=" + serialWrite.register +
            " value=0x" +
            ("0" + serialWrite.value.toString(16)).slice(-2) +
            " PC=0x" + serialWrite.pc.toString(16) +
            " ins=0x" + serialWrite.instruction.toString(16) +
            " RA=0x" + serialWrite.ra.toString(16) +
            " SP=0x" + serialWrite.sp.toString(16) +
            " S0=0x" + serialWrite.s0.toString(16) +
            " A0=0x" + serialWrite.a0.toString(16) +
            " A1=0x" + serialWrite.a1.toString(16) +
            " A2=0x" + serialWrite.a2.toString(16) +
            " DLAB=" + serialWrite.dlab +
            " LCR=0x" + serialWrite.lcr.toString(16) +
            " IER=0x" + serialWrite.ier.toString(16) +
            " FCR=0x" + serialWrite.fcr.toString(16) +
            " DLL=0x" + serialWrite.dll.toString(16) +
            " DLM=0x" + serialWrite.dlm.toString(16));
    }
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

    // If the instruction budget ends inside the kernel's memset routine,
    // preserve its live argument/work registers and return address. At this
    // point a2 may already have been adjusted for alignment, so t0/a3 are
    // included to show the active write range.
    var stoppedPc = result.pc >>> 0;
    if (stoppedPc >= 0xc087c280 && stoppedPc < 0xc087c376) {
        print("===== __memset live registers =====");
        printRegister("a0 (x10) destination", 10);
        printRegister("a1 (x11) fill value", 11);
        printRegister("a2 (x12) remaining length", 12);
        printRegister("a3 (x13) end pointer", 13);
        printRegister("t0 (x5) current write pointer", 5);
        printRegister("ra (x1) return address", 1);
        printRegister("sp (x2)", 2);
        printRegister("s0 (x8)", 8);
        printRegister("s1 (x9) initcall function pointer", 9);
        print("return instruction address=0x" +
            ((machine.vm.regs[1] - 4) >>> 0).toString(16));
    }

    // The RV32 register file is indexed by architectural register number.
    // These saved registers are useful when execution stops inside
    // memmap_init_range(), where they hold the current PFN and loop bounds.
    print("===== Memory initialization registers =====");
    function printRegister(name, index) {
        print(name + "=0x" + (machine.vm.regs[index] >>> 0).toString(16));
    }

    // If execution stops inside inflate_fast(), unwind its caller frames.
    // inflate_fast()'s s0 is the caller's stack pointer (zlib_inflate's sp).
    // zlib_inflate() stores its saved ra at s0+76 and its caller's s0 at s0+72.
    // That caller frame is gunzip() for the initramfs gzip path.
    var inflateFastPc = result.pc >>> 0;
    if (inflateFastPc >= 0xc03a7422 && inflateFastPc < 0xc03a795e) {
        print("===== inflate_fast live registers =====");
        printRegister("ra (x1)", 1);
        printRegister("sp (x2)", 2);
        printRegister("s0 (x8) inflate_fast frame pointer", 8);
        printRegister("s1 (x9)", 9);
        printRegister("s2 (x18)", 18);
        printRegister("s3 (x19)", 19);
        printRegister("s4 (x20)", 20);
        printRegister("s5 (x21)", 21);
        printRegister("s6 (x22)", 22);
        printRegister("s7 (x23)", 23);
        printRegister("s8 (x24)", 24);
        printRegister("s9 (x25)", 25);
        printRegister("s10 (x26)", 26);
        printRegister("s11 (x27)", 27);

        try {
            function readVirtual32(address) {
                var physical = machine.vm.translateAddress(address >>> 0, "load");
                return rawPhysicalRead32(physical) >>> 0;
            }

            var inflateFastFramePointer = machine.vm.regs[8] >>> 0;
            var zlibSavedRaAddress = (inflateFastFramePointer + 76) >>> 0;
            var zlibSavedS0Address = (inflateFastFramePointer + 72) >>> 0;
            var zlibCallerReturnAddress = readVirtual32(zlibSavedRaAddress);
            var gunzipFramePointer = readVirtual32(zlibSavedS0Address);
            var gunzipSavedRaAddress = (gunzipFramePointer - 4) >>> 0;
            var gunzipCallerReturnAddress = readVirtual32(gunzipSavedRaAddress);

            print("zlib_inflate saved ra slot=0x" +
                zlibSavedRaAddress.toString(16));
            print("zlib_inflate caller return address=0x" +
                zlibCallerReturnAddress.toString(16));
            print("gunzip frame pointer=0x" +
                gunzipFramePointer.toString(16));
            print("gunzip saved ra slot=0x" +
                gunzipSavedRaAddress.toString(16));
            print("gunzip caller return address=0x" +
                gunzipCallerReturnAddress.toString(16));
        } catch (inflateStackError) {
            print("inflate_fast stack read failed: " + inflateStackError);
        }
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

    print("===== Trap counts =====");
    var trapCountKeys = Object.keys(trapCounts).sort();
    if (!trapCountKeys.length) print("(no traps recorded)");
    for (var trapCountIndex = 0; trapCountIndex < trapCountKeys.length; trapCountIndex++) {
        var trapCountKey = trapCountKeys[trapCountIndex];
        print(trapCountKey + "=" + trapCounts[trapCountKey]);
    }
    print("===== Trap history (first 32) =====");
    for (var trapIndex = 0; trapIndex < trapHistory.length; trapIndex++) {
        var trap = trapHistory[trapIndex];
        print("#" + trapIndex +
            " cause=" + trap.cause +
            " value=0x" + trap.value.toString(16) +
            " interrupt=" + trap.interrupt +
            " pc=0x" + trap.pc.toString(16) +
            " privilege=" + trap.privilege +
            " target=0x" + trap.target.toString(16) +
            " targetPrivilege=" + trap.targetPrivilege +
            " scause=0x" + trap.scause.toString(16) +
            " sepc=0x" + trap.sepc.toString(16) +
            " stval=0x" + trap.stval.toString(16) +
            " mcause=0x" + trap.mcause.toString(16) +
            " mepc=0x" + trap.mepc.toString(16) +
            " mtval=0x" + trap.mtval.toString(16));
    }
    print("===== Last trap =====");
    if (!lastTrap) {
        print("(no traps recorded)");
    } else {
        print("cause=" + lastTrap.cause +
            " value=0x" + lastTrap.value.toString(16) +
            " interrupt=" + lastTrap.interrupt +
            " pc=0x" + lastTrap.pc.toString(16) +
            " privilege=" + lastTrap.privilege +
            " target=0x" + lastTrap.target.toString(16) +
            " targetPrivilege=" + lastTrap.targetPrivilege);
        print("scause=0x" + lastTrap.scause.toString(16) +
            " sepc=0x" + lastTrap.sepc.toString(16) +
            " stval=0x" + lastTrap.stval.toString(16) +
            " stvec=0x" + lastTrap.stvec.toString(16));
        print("mcause=0x" + lastTrap.mcause.toString(16) +
            " mepc=0x" + lastTrap.mepc.toString(16) +
            " mtval=0x" + lastTrap.mtval.toString(16) +
            " mtvec=0x" + lastTrap.mtvec.toString(16) +
            " mstatus=0x" + lastTrap.mstatus.toString(16) +
            " sscratch=0x" + lastTrap.sscratch.toString(16));
        print("===== Registers at last trap =====");
        var trapRegisterNames = [
            "zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2",
            "s0", "s1", "a0", "a1", "a2", "a3", "a4", "a5",
            "a6", "a7", "s2", "s3", "s4", "s5", "s6", "s7",
            "s8", "s9", "s10", "s11", "t3", "t4", "t5", "t6"
        ];
        for (var trapRegIndex = 1; trapRegIndex < lastTrap.registers.length; trapRegIndex++) {
            print(trapRegisterNames[trapRegIndex] + " (x" + trapRegIndex +
                ")=0x" + (lastTrap.registers[trapRegIndex] >>> 0).toString(16));
        }
    }
    print("===== Sv32 page fault diagnostics =====");
    var pageFaultKeys = Object.keys(pageFaultCounts);
    for (var pageFaultKeyIndex = 0; pageFaultKeyIndex < pageFaultKeys.length; pageFaultKeyIndex++) {
        var pageFaultKey = pageFaultKeys[pageFaultKeyIndex];
        print(pageFaultKey + "=" + pageFaultCounts[pageFaultKey]);
    }
    var pageFaultRegisterNames = [
        "zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2",
        "s0", "s1", "a0", "a1", "a2", "a3", "a4", "a5",
        "a6", "a7", "s2", "s3", "s4", "s5", "s6", "s7",
        "s8", "s9", "s10", "s11", "t3", "t4", "t5", "t6"
    ];
    for (var pageFaultIndex = 0; pageFaultIndex < pageFaultHistory.length; pageFaultIndex++) {
        var pageFaultRecord = pageFaultHistory[pageFaultIndex];
        print("#" + pageFaultIndex + " access=" + pageFaultRecord.access +
            " address=0x" + pageFaultRecord.address.toString(16) +
            " pc=0x" + pageFaultRecord.pc.toString(16) +
            " privilege=" + pageFaultRecord.privilege +
            " instruction=0x" + pageFaultRecord.rawInstruction.toString(16) +
            " length=" + pageFaultRecord.instructionLength +
            " sscratch=0x" + pageFaultRecord.sscratch.toString(16));
        for (var pageFaultRegIndex = 1; pageFaultRegIndex < pageFaultRecord.registers.length; pageFaultRegIndex++) {
            print("  " + pageFaultRegisterNames[pageFaultRegIndex] +
                " (x" + pageFaultRegIndex + ")=0x" +
                (pageFaultRecord.registers[pageFaultRegIndex] >>> 0).toString(16));
        }
    }

    print("===== Last load instruction calculation =====");
    var lastLoadTrace = machine.vm._lastLoadTrace;
    if (lastLoadTrace) {
        print("pc=0x" + lastLoadTrace.pc.toString(16));
        print("instruction=0x" + lastLoadTrace.instruction.toString(16));
        print("rs1=x" + lastLoadTrace.rs1);
        print("base=0x" + lastLoadTrace.base.toString(16));
        print("immediate=" + lastLoadTrace.immediate);
        print("calculated address=0x" +
            lastLoadTrace.address.toString(16));
    } else {
        print("(no matching load instruction)");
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
