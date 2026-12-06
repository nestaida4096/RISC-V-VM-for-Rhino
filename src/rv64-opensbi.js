/*
 * OpenSBI ELF loader and RV64 machine-mode entry setup.
 *
 * This module loads a RISC-V ELF64 firmware image and prepares the architectural
 * reset handoff expected by machine-mode firmware: a0=hartid, a1=DTB address,
 * M-mode, SATP=Bare, and PC at the firmware entry point.
 *
 * It does not emulate OpenSBI. Firmware instructions execute in RV64VM.
 * Load after rv64-word.js, rv64.js, and rv64-elf.js.
 */
(function (root) {
    "use strict";

    function load(vm, bytes, options) {
        options = options || {};
        var W = root.RV64Word;
        if (!W || !root.RV64ELF || !vm || typeof vm.store8 !== "function") {
            throw new Error("OpenSBI loader requires RV64Word, RV64ELF, and RV64VM");
        }
        var validation = root.RV64ELF.load(vm, bytes, {
            loadBias: options.loadBias,
            validateOnly: true
        });
        if (validation.type !== 2) {
            throw new Error("OpenSBI firmware must be an ELF64 ET_EXEC image");
        }
        var physicalEntry = null, i, segment, virtualEnd, physicalOffset;
        for (i = 0; i < validation.segments.length; i++) {
            segment = validation.segments[i];
            virtualEnd = W.add(segment.virtualAddress,
                W.create(Math.floor(segment.memorySize / 4294967296),
                    segment.memorySize >>> 0));
            if ((segment.flags & 1) &&
                W.compareUnsigned(validation.entry, segment.virtualAddress) >= 0 &&
                W.compareUnsigned(validation.entry, virtualEnd) < 0) {
                physicalOffset = W.subtract(validation.entry, segment.virtualAddress);
                physicalEntry = W.add(segment.address, physicalOffset);
                break;
            }
        }
        if (!physicalEntry) {
            throw new Error("OpenSBI entry is not mapped by an executable PT_LOAD segment");
        }
        var ranges = options.reservedRanges || [], r, start, end;
        for (i = 0; i < validation.segments.length; i++) {
            segment = validation.segments[i];
            for (r = 0; r < ranges.length; r++) {
                start = ranges[r].start;
                end = ranges[r].end;
                if (!start || !end ||
                    W.compareUnsigned(segment.address, end) < 0 &&
                    W.compareUnsigned(start, segment.end) < 0) {
                    throw new Error("OpenSBI PT_LOAD segment overlaps a reserved memory range");
                }
            }
        }
        if (!options.validateOnly) {
            root.RV64ELF.load(vm, bytes, { loadBias: options.loadBias });
        }
        return {
            vm: vm,
            entry: validation.entry,
            physicalEntry: physicalEntry,
            segments: validation.segments,
            hartId: vm.readCSR(0xf14),
            loaded: !options.validateOnly
        };
    }

    function start(vm, firmware, dtbAddress) {
        var W = root.RV64Word;
        if (!W || !vm || !firmware || firmware.vm !== vm ||
            firmware.loaded !== true || !firmware.physicalEntry) {
            throw new Error("A loaded OpenSBI firmware image for this VM is required");
        }
        var dtb = dtbAddress;
        if (typeof dtb === "number" && dtb >= 0 && dtb <= 4294967295 &&
            Math.floor(dtb) === dtb) {
            dtb = W.fromUnsigned32(dtb);
        } else if (dtb && typeof dtb.hi === "number" &&
            typeof dtb.lo === "number") {
            dtb = W.create(dtb.hi, dtb.lo);
        } else {
            throw new Error("OpenSBI requires a valid DTB physical address");
        }
        if ((dtb.lo & 7) !== 0) throw new Error("OpenSBI DTB address must be 8-byte aligned");
        vm._address(dtb, 1);
        vm.privilege = 3;
        vm.writeCSR(0x180, W.create(0, 0));
        vm.writeCSR(0x300, W.create(0, 0));
        vm.regs[10] = W.create(firmware.hartId.hi, firmware.hartId.lo);
        vm.regs[11] = W.create(dtb.hi, dtb.lo);
        vm.regs[0] = W.create(0, 0);
        vm.pc = W.create(firmware.physicalEntry.hi, firmware.physicalEntry.lo);
        vm.halted = false;
        return {
            pc: W.create(vm.pc.hi, vm.pc.lo),
            hartId: W.create(vm.regs[10].hi, vm.regs[10].lo),
            dtbAddress: W.create(vm.regs[11].hi, vm.regs[11].lo),
            privilege: vm.privilege
        };
    }

    /*
     * Connect a prepared Linux image to a loaded OpenSBI firmware.
     * SBI calls are deliberately not intercepted here: ECALL traps enter the
     * firmware's mtvec and are serviced by the firmware instructions.
     */
    function launchLinux(machine, firmwareBytes, bootInfo, options) {
        options = options || {};
        if (!machine || !machine.vm || !machine.platform || !bootInfo ||
            !bootInfo.dtbAddress || !bootInfo.kernelEntry) {
            throw new Error("A prepared RV64 Linux machine and boot information are required");
        }
        var W = root.RV64Word, vm = machine.vm, reserved = [], i, segment;
        if (!W) throw new Error("RV64Word is required");
        for (i = 0; i < bootInfo.segments.length; i++) {
            segment = bootInfo.segments[i];
            reserved.push({ start: segment.address, end: segment.end });
        }
        if (bootInfo.initrdStart && bootInfo.initrdEnd) {
            reserved.push({ start: bootInfo.initrdStart, end: bootInfo.initrdEnd });
        }
        var dtbSize = bootInfo.dtbSize || 0;
        var dtbEnd = W.add(bootInfo.dtbAddress,
            W.create(Math.floor(dtbSize / 4294967296), dtbSize >>> 0));
        reserved.push({ start: bootInfo.dtbAddress, end: dtbEnd });
        var validation = load(vm, firmwareBytes, {
            loadBias: options.loadBias,
            reservedRanges: reserved,
            validateOnly: true
        });
        var firmware = load(vm, firmwareBytes, {
            loadBias: options.loadBias,
            reservedRanges: reserved
        });
        var handoff = start(vm, firmware, bootInfo.dtbAddress);
        return {
            vm: vm,
            platform: machine.platform,
            firmware: firmware,
            handoff: handoff,
            kernelEntry: W.create(bootInfo.kernelEntry.hi, bootInfo.kernelEntry.lo),
            dtbAddress: W.create(bootInfo.dtbAddress.hi, bootInfo.dtbAddress.lo),
            validation: validation
        };
    }

    function run(boot, maxSteps) {
        if (!boot || !boot.vm) throw new Error("An active OpenSBI boot is required");
        return boot.vm.run(maxSteps);
    }

    function step(boot) {
        if (!boot || !boot.vm) throw new Error("An active OpenSBI boot is required");
        return boot.vm.step();
    }

    function pushInput(boot, text) {
        if (!boot || !boot.platform || !boot.platform.uart ||
            typeof boot.platform.uart.pushInput !== "function") {
            throw new Error("The active boot has no host-input-capable UART");
        }
        boot.platform.uart.pushInput(text);
    }

    root.RV64OpenSBI = {
        load: load,
        start: start,
        launchLinux: launchLinux,
        run: run,
        step: step,
        pushInput: pushInput
    };
}(this));
