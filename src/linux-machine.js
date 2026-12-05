/*
 * High-level Linux machine assembly for Rhino.
 *
 * Required load order:
 *   rv32.js
 *   rv32-privileged.js
 *   platform.js
 *   sv32.js
 *   fdt.js
 *   sbi.js
 *   linux-machine.js
 *
 * This file only wires the modules together; it does not load files from disk.
 * Supply kernel/initrd byte arrays from the host runtime.
 */
(function (root) {
    "use strict";

    function createLinuxMachine(options) {
        options = options || {};
        if (!root.RV32VM || !root.RV32Privileged || !root.RV32Platform ||
            !root.RV32Sv32 || !root.RV32FDT || !root.RVBISBI) {
            throw new Error("Load all RV32 Linux machine modules before linux-machine.js");
        }

        var vm = new root.RV32VM(options);
        root.RV32Privileged.install(vm);
        var platform = new root.RV32Platform(vm, options);
        root.RV32Sv32.install(vm);
        var sbi = new root.RVBISBI.Firmware(vm, platform, options.sbi || {});
        var machine = {
            vm: vm,
            platform: platform,
            sbi: sbi,
            kernelAddress: options.kernelAddress === undefined ? 0x80400000 : options.kernelAddress >>> 0,
            initrdAddress: options.initrdAddress === undefined ? 0x84000000 : options.initrdAddress >>> 0,
            dtbAddress: options.dtbAddress === undefined ?
                ((vm.ramBase + vm.ramSize - 0x20000) >>> 0) : options.dtbAddress >>> 0
        };

        machine.loadKernel = function (bytes, address) {
            return platform.loadBytes(address === undefined ? machine.kernelAddress : address, bytes);
        };
        machine.loadInitrd = function (bytes, address) {
            var start = address === undefined ? machine.initrdAddress : address;
            return platform.loadBytes(start, bytes);
        };
        machine.loadELF = function (bytes, loadBias) {
            return platform.loadELF32(bytes, loadBias);
        };
        machine.prepare = function (kernelBytes, initrdBytes, bootOptions) {
            bootOptions = bootOptions || {};
            var kernelAddress = bootOptions.kernelAddress === undefined ?
                machine.kernelAddress : bootOptions.kernelAddress >>> 0;
            var initrdAddress = bootOptions.initrdAddress === undefined ?
                machine.initrdAddress : bootOptions.initrdAddress >>> 0;
            var dtbAddress = bootOptions.dtbAddress === undefined ?
                machine.dtbAddress : bootOptions.dtbAddress >>> 0;
            var kernelLength = kernelBytes ? kernelBytes.length : 0;
            var initrdLength = initrdBytes ? initrdBytes.length : 0;
            var ramStart = vm.ramBase;
            var ramEnd = vm.ramBase + vm.ramSize;
            var kernelEnd = kernelAddress + kernelLength;
            var initrdEnd = initrdLength ? initrdAddress + initrdLength : 0;
            var initrdStart = initrdLength ? initrdAddress : 0;

            if (!kernelLength) throw new Error("Linux kernel image is empty");
            if ((kernelAddress & 0x3fffff) !== 0 || kernelAddress < ramStart + 0x400000) {
                throw new Error("RV32 Linux Image must be placed at a 4 MiB-aligned address after the first 4 MiB of RAM");
            }
            if ((dtbAddress & 7) !== 0) throw new Error("DTB address must be 8-byte aligned");
            if (initrdLength && (initrdAddress & 4095) !== 0) {
                throw new Error("Initrd address must be 4 KiB aligned");
            }
            if (kernelAddress < ramStart || kernelEnd > ramEnd || kernelEnd < kernelAddress) {
                throw new Error("Kernel image is outside guest RAM");
            }
            if (initrdLength && (initrdAddress < ramStart || initrdEnd > ramEnd || initrdEnd < initrdAddress)) {
                throw new Error("Initrd image is outside guest RAM");
            }
            if (initrdLength && kernelAddress < initrdEnd && initrdStart < kernelEnd) {
                throw new Error("Kernel and initrd memory ranges overlap");
            }
            if (dtbAddress < ramStart || dtbAddress + 0x10000 > ramEnd ||
                dtbAddress + 0x10000 < dtbAddress) {
                throw new Error("DTB address does not leave a valid in-RAM area");
            }
            if ((initrdLength && initrdEnd > dtbAddress) || kernelEnd > dtbAddress) {
                throw new Error("Kernel or initrd overlaps the DTB area");
            }

            kernelEnd = platform.loadBytes(kernelAddress, kernelBytes);
            if (initrdLength) initrdEnd = platform.loadBytes(initrdAddress, initrdBytes);

            var dtbOptions = {
                memoryBase: vm.ramBase,
                memorySize: vm.ramSize,
                uartBase: platform.uartBase,
                clintBase: platform.clintBase,
                plicBase: platform.plicBase,
                clockHz: platform.clockHz,
                bootargs: bootOptions.bootargs ||
                    (initrdLength ? "console=ttyS0 earlycon=sbi rdinit=/init" :
                        "console=ttyS0 earlycon=sbi"),
                initrdStart: initrdStart || undefined,
                initrdEnd: initrdEnd || undefined,
                isa: bootOptions.isa || "rv32imac_zicntr_zicsr_zifencei"
            };
            var dtbBytes = root.RV32FDT.createLinuxDTB(dtbOptions);
            if (dtbBytes.length > 0x10000) {
                throw new Error("Generated DTB exceeds the reserved 64 KiB area");
            }
            platform.loadBytes(dtbAddress, dtbBytes);
            var dtb = { address: dtbAddress, size: dtbBytes.length };
            sbi.shutdown = false;
            sbi.shutdownReason = 0;
            sbi.resetType = 0;
            sbi.consoleInput = [];
            platform.bootLinux(kernelAddress, dtbAddress, initrdStart, initrdEnd);
            return {
                kernelAddress: kernelAddress,
                kernelEnd: kernelEnd,
                initrdStart: initrdStart,
                initrdEnd: initrdEnd,
                dtbAddress: dtbAddress,
                dtbSize: dtb.size,
                entry: vm.pc,
                hartId: vm.regs[10],
                privilege: vm.privilege
            };
        };
        machine.step = function () {
            return vm.step();
        };
        machine.run = function (maxSteps) {
            var result = vm.run(maxSteps);
            result.privilege = vm.privilege;
            result.mtime = platform.mtime;
            result.shutdown = sbi.shutdown;
            result.shutdownReason = sbi.shutdownReason;
            result.resetType = sbi.resetType;
            return result;
        };
        machine.getStatus = function () {
            return {
                pc: vm.pc >>> 0,
                privilege: vm.privilege,
                halted: vm.halted,
                steps: vm.steps,
                mtime: platform.mtime,
                output: vm.output,
                shutdown: sbi.shutdown,
                shutdownReason: sbi.shutdownReason,
                resetType: sbi.resetType
            };
        };
        machine.pushConsoleInput = function (text) {
            platform.pushUartInput(text);
            sbi.pushConsoleInput(text);
        };
        machine.injectUartLineStatusError = function (mask) {
            platform.injectUartLineStatusError(mask);
        };
        return machine;
    }

    root.RV32LinuxMachine = { create: createLinuxMachine };
}(this));
