/*
 * RV64 Linux image assembly.
 *
 * Loads an ELF64 kernel, optional initrd, and an RV64 DTB into guest RAM.
 * This module deliberately does not emulate firmware or claim to boot Linux:
 * an OpenSBI-compatible firmware handoff is still required.
 *
 * Load order:
 *   rv64-word.js, rv64.js, sv39.js, rv64-elf.js, rv64-fdt.js,
 *   rv64-uart16550.js, rv64-clint.js, rv64-plic.js, rv64-platform.js,
 *   rv64-linux-machine.js
 */
(function (root) {
    "use strict";

    function create(options) {
        options = options || {};
        var W = root.RV64Word;
        if (!W || !root.RV64VM || !root.RV64Sv39 ||
            !root.RV64ELF || !root.RV64FDT || !root.RV64Platform) {
            throw new Error("Load RV64 core, Sv39, ELF64, FDT, and platform modules before rv64-linux-machine.js");
        }
        var platformOptions = {}, vmOptions = {}, optionKey;
        for (optionKey in options) {
            if (Object.prototype.hasOwnProperty.call(options, optionKey)) vmOptions[optionKey] = options[optionKey];
        }
        if (options.platform) {
            for (optionKey in options.platform) {
                if (Object.prototype.hasOwnProperty.call(options.platform, optionKey)) {
                    platformOptions[optionKey] = options.platform[optionKey];
                }
            }
        }
        var hartId = options.hartId !== undefined ? options.hartId :
            (platformOptions.hartId !== undefined ? platformOptions.hartId : 0);
        if (platformOptions.hartId !== undefined && platformOptions.hartId !== hartId) {
            throw new Error("VM and platform hartId must match");
        }
        platformOptions.hartId = hartId;
        vmOptions.hartId = hartId;
        var vm = new root.RV64VM(vmOptions);
        root.RV64Sv39.install(vm, options.sv39 || {});
        var platform = root.RV64Platform.install(vm, platformOptions);
        var ramBase = vm.ramBaseWord;
        var ramSize = W.create(Math.floor(vm.ramSize / 4294967296), vm.ramSize >>> 0);
        var ramEnd = W.add(ramBase, ramSize);
        if (W.compareUnsigned(ramEnd, ramBase) <= 0) {
            throw new Error("RV64 Linux RAM range overflows physical address space");
        }

        function fromSafeNumber(value) {
            if (typeof value !== "number" || value < 0 ||
                value > 9007199254740991 || Math.floor(value) !== value) {
                throw new Error("Expected a non-negative safe integer");
            }
            return W.create(Math.floor(value / 4294967296), value >>> 0);
        }
        function asAddress(value, fallback, label) {
            var v = value === undefined ? fallback : value;
            if (v && typeof v.hi === "number" && typeof v.lo === "number") {
                return W.create(v.hi, v.lo);
            }
            if (typeof v === "number" && v >= 0 && v <= 4294967295 &&
                Math.floor(v) === v) return W.fromUnsigned32(v);
            throw new Error("Invalid " + label);
        }
        function addChecked(a, b, label) {
            var result = W.add(a, b);
            if (W.compareUnsigned(result, a) < 0) throw new Error(label + " overflows");
            return result;
        }
        function inRam(start, end, label) {
            if (W.compareUnsigned(start, ramBase) < 0 ||
                W.compareUnsigned(end, start) < 0 ||
                W.compareUnsigned(end, ramEnd) > 0) {
                throw new Error(label + " is outside guest RAM");
            }
        }
        function overlaps(aStart, aEnd, bStart, bEnd) {
            return W.compareUnsigned(aStart, bEnd) < 0 &&
                W.compareUnsigned(bStart, aEnd) < 0;
        }
        function writeBytes(address, bytes) {
            var i;
            for (i = 0; i < bytes.length; i++) {
                vm.store8(W.add(address, fromSafeNumber(i)), bytes[i] & 255);
            }
            return addChecked(address, fromSafeNumber(bytes.length), "image end");
        }

        var machine = {
            vm: vm,
            ramBase: W.create(ramBase.hi, ramBase.lo),
            ramEnd: W.create(ramEnd.hi, ramEnd.lo),
            ramSize: vm.ramSize,
            firmwareHandoffRequired: true,
            platform: platform
        };

        machine.prepare = function (kernelBytes, initrdBytes, bootOptions) {
            bootOptions = bootOptions || {};
            if (!kernelBytes || !kernelBytes.length) {
                throw new Error("ELF64 Linux kernel image is empty");
            }
            if (bootOptions.hartId !== undefined && bootOptions.hartId !== hartId) {
                throw new Error("Boot DTB hartId must match the VM hartId");
            }
            initrdBytes = initrdBytes || [];
            var dtbReserve = 0x10000;
            var dtbAddress = asAddress(bootOptions.dtbAddress,
                W.subtract(ramEnd, fromSafeNumber(dtbReserve)), "DTB address");
            if ((dtbAddress.lo & 7) !== 0) throw new Error("DTB address must be 8-byte aligned");
            var dtbEnd = addChecked(dtbAddress, fromSafeNumber(dtbReserve), "DTB reserved range");
            inRam(dtbAddress, dtbEnd, "DTB reserved range");

            var initrdAddress;
            if (bootOptions.initrdAddress !== undefined) {
                initrdAddress = asAddress(bootOptions.initrdAddress, null, "initrd address");
            } else {
                var initrdGap = 0x01000000;
                var initrdOffset = initrdBytes.length + initrdGap;
                if (initrdOffset > vm.ramSize) throw new Error("Initrd and reserved gap exceed guest RAM");
                initrdAddress = W.subtract(ramEnd, fromSafeNumber(initrdOffset));
                initrdAddress.lo = initrdAddress.lo & 0xfffff000;
            }
            if (initrdBytes.length && (initrdAddress.lo & 4095) !== 0) {
                throw new Error("Initrd address must be 4 KiB aligned");
            }
            var initrdEnd = addChecked(initrdAddress,
                fromSafeNumber(initrdBytes.length), "initrd range");
            if (initrdBytes.length) inRam(initrdAddress, initrdEnd, "Initrd");
            if (initrdBytes.length && overlaps(initrdAddress, initrdEnd, dtbAddress, dtbEnd)) {
                throw new Error("Initrd overlaps the DTB reserved area");
            }

            var loadOptions = {
                loadBias: bootOptions.loadBias,
                validateOnly: true
            };
            var loaded = root.RV64ELF.load(vm, kernelBytes, loadOptions);
            var i, segment;
            for (i = 0; i < loaded.segments.length; i++) {
                segment = loaded.segments[i];
                if (initrdBytes.length && overlaps(segment.address, segment.end,
                    initrdAddress, initrdEnd)) {
                    throw new Error("Kernel PT_LOAD segment overlaps initrd");
                }
                if (overlaps(segment.address, segment.end, dtbAddress, dtbEnd)) {
                    throw new Error("Kernel PT_LOAD segment overlaps DTB reserved area");
                }
            }
            var dtbOptions = {
                memoryBase: ramBase,
                memorySize: fromSafeNumber(vm.ramSize),
                includeSoc: true,
                uartBase: platform.addresses.uart,
                uartSize: platform.sizes.uart,
                clintBase: platform.addresses.clint,
                clintSize: platform.sizes.clint,
                plicBase: platform.addresses.plic,
                plicSize: platform.sizes.plic,
                clockHz: platform.timebaseFrequency,
                bootargs: bootOptions.bootargs || "console=ttyS0",
                hartId: hartId,
                isa: bootOptions.isa || "rv64imac_zicsr_zifencei"
            };
            if (initrdBytes.length) {
                dtbOptions.initrdStart = initrdAddress;
                dtbOptions.initrdEnd = initrdEnd;
            }
            if (bootOptions.dtbOptions) {
                var key;
                for (key in bootOptions.dtbOptions) {
                    if (Object.prototype.hasOwnProperty.call(bootOptions.dtbOptions, key) &&
                        key !== "memoryBase" && key !== "memorySize" && key !== "includeSoc" &&
                        key !== "uartBase" && key !== "uartSize" &&
                        key !== "clintBase" && key !== "clintSize" &&
                        key !== "plicBase" && key !== "plicSize" &&
                        key !== "clockHz" && key !== "hartId" &&
                        key !== "initrdStart" && key !== "initrdEnd") {
                        dtbOptions[key] = bootOptions.dtbOptions[key];
                    }
                }
            }
            var dtbBytes = root.RV64FDT.createLinuxDTB(dtbOptions);
            var actualDtbEnd = addChecked(dtbAddress,
                fromSafeNumber(dtbBytes.length), "DTB image range");
            if (W.compareUnsigned(actualDtbEnd, dtbEnd) > 0) {
                throw new Error("Generated DTB exceeds the reserved 64 KiB area");
            }

            /* All image ranges and DTB serialization are validated before RAM mutation. */
            loadOptions.validateOnly = false;
            loaded = root.RV64ELF.load(vm, kernelBytes, loadOptions);
            if (initrdBytes.length) writeBytes(initrdAddress, initrdBytes);
            writeBytes(dtbAddress, dtbBytes);

            return {
                kernelEntry: loaded.entry,
                segments: loaded.segments,
                initrdStart: initrdBytes.length ? initrdAddress : null,
                initrdEnd: initrdBytes.length ? initrdEnd : null,
                dtbAddress: dtbAddress,
                dtbSize: dtbBytes.length,
                hartId: hartId,
                privilegeAtReturn: vm.privilege,
                firmwareHandoffRequired: true
            };
        };
        machine.run = function (maxSteps) { return vm.run(maxSteps); };
        machine.step = function () { return vm.step(); };
        return machine;
    }

    root.RV64LinuxMachine = { create: create };
}(this));
