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
            kernelAddress: options.kernelAddress === undefined ? 0x80200000 : options.kernelAddress >>> 0,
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
        machine.prepare = function (kernelBytes, initrdBytes, bootOptions) {
            bootOptions = bootOptions || {};
            var kernelAddress = bootOptions.kernelAddress === undefined ?
                machine.kernelAddress : bootOptions.kernelAddress >>> 0;
            var initrdAddress = bootOptions.initrdAddress === undefined ?
                machine.initrdAddress : bootOptions.initrdAddress >>> 0;
            var dtbAddress = bootOptions.dtbAddress === undefined ?
                machine.dtbAddress : bootOptions.dtbAddress >>> 0;
            var kernelEnd = platform.loadBytes(kernelAddress, kernelBytes);
            var initrdEnd = 0;
            var initrdStart = 0;

            if (initrdBytes && initrdBytes.length) {
                initrdStart = initrdAddress;
                initrdEnd = platform.loadBytes(initrdAddress, initrdBytes);
                if (kernelAddress < initrdEnd && initrdStart < kernelEnd) {
                    throw new Error("Kernel and initrd memory ranges overlap");
                }
            }

            var dtbOptions = {
                memoryBase: vm.ramBase,
                memorySize: vm.ramSize,
                uartBase: platform.uartBase,
                clintBase: platform.clintBase,
                plicBase: platform.plicBase,
                clockHz: platform.clockHz,
                bootargs: bootOptions.bootargs || "console=ttyS0 earlycon=sbi rdinit=/init",
                initrdStart: initrdStart || undefined,
                initrdEnd: initrdEnd || undefined,
                isa: bootOptions.isa || "rv32ima_zicsr_zifencei"
            };
            var dtb = root.RV32FDT.writeLinuxDTB(vm, dtbAddress, dtbOptions);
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
        machine.run = function (maxSteps) {
            return vm.run(maxSteps);
        };
        machine.pushConsoleInput = function (text) {
            platform.pushUartInput(text);
            sbi.pushConsoleInput(text);
        };
        return machine;
    }

    root.RV32LinuxMachine = { create: createLinuxMachine };
}(this));
