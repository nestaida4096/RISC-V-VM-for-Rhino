/*
 * RISC-V Linux flat Image loader and boot-image preparation.
 *
 * Accepts the uncompressed 64-bit little-endian Linux Image format documented
 * by Documentation/arch/riscv/boot-image-header.rst. It prepares the Image,
 * optional initrd, and DTB for the existing OpenSBI FW_JUMP path.
 *
 * Load after rv64-word.js, rv64-fdt.js, and rv64-linux-machine.js.
 */
(function (root) {
    "use strict";

    function prepare(machine, kernelBytes, initrdBytes, bootOptions) {
        var W = root.RV64Word;
        if (!W || !root.RV64FDT || !machine || !machine.vm ||
            !machine.platform || !machine.ramBase || !machine.ramEnd) {
            throw new Error("RV64LinuxImage requires RV64Word, RV64FDT, and a prepared Linux machine");
        }
        if (!kernelBytes || kernelBytes.length < 64) {
            throw new Error("RISC-V Linux Image must contain the 64-byte boot header");
        }
        bootOptions = bootOptions || {};
        initrdBytes = initrdBytes || [];
        if (bootOptions.hartId !== undefined &&
            bootOptions.hartId !== machine.platform.hartId) {
            throw new Error("Boot DTB hartId must match the VM hartId");
        }

        function u32(offset) {
            return (kernelBytes[offset] |
                (kernelBytes[offset + 1] << 8) |
                (kernelBytes[offset + 2] << 16) |
                (kernelBytes[offset + 3] << 24)) >>> 0;
        }
        function u64(offset) {
            return W.create(u32(offset + 4), u32(offset));
        }
        function fromSafeNumber(value) {
            if (typeof value !== "number" || value < 0 ||
                value > 9007199254740991 || Math.floor(value) !== value) {
                throw new Error("Expected a non-negative safe integer");
            }
            return W.create(Math.floor(value / 4294967296), value >>> 0);
        }
        function addChecked(a, b, label) {
            var result = W.add(a, b);
            if (W.compareUnsigned(result, a) < 0) {
                throw new Error(label + " overflows");
            }
            return result;
        }
        function inRam(start, end, label) {
            if (W.compareUnsigned(start, machine.ramBase) < 0 ||
                W.compareUnsigned(end, start) < 0 ||
                W.compareUnsigned(end, machine.ramEnd) > 0) {
                throw new Error(label + " is outside guest RAM");
            }
        }
        function overlaps(aStart, aEnd, bStart, bEnd) {
            return W.compareUnsigned(aStart, bEnd) < 0 &&
                W.compareUnsigned(bStart, aEnd) < 0;
        }
        function asAddress(value, fallback, label) {
            var v = value === undefined ? fallback : value;
            if (v && typeof v.hi === "number" && typeof v.lo === "number") {
                return W.create(v.hi, v.lo);
            }
            if (typeof v === "number" && v >= 0 &&
                v <= 4294967295 && Math.floor(v) === v) {
                return W.fromUnsigned32(v);
            }
            throw new Error("Invalid " + label);
        }
        function writeBytes(address, bytes) {
            var i;
            for (i = 0; i < bytes.length; i++) {
                machine.vm.store8(W.add(address, fromSafeNumber(i)), bytes[i] & 255);
            }
        }
        function zeroBytes(address, length) {
            var i;
            for (i = 0; i < length; i++) {
                machine.vm.store8(W.add(address, fromSafeNumber(i)), 0);
            }
        }
        function toSafeNumber(value, label) {
            var number = value.hi * 4294967296 + (value.lo >>> 0);
            if (number < 0 || number > 9007199254740991 ||
                Math.floor(number) !== number) {
                throw new Error(label + " exceeds the safe integer range");
            }
            return number;
        }

        /* Linux RISC-V Image header: magic2 is the current 0.2 signature. */
        if (u32(0x38) !== 0x05435352) {
            throw new Error("Invalid RISC-V Linux Image magic2");
        }
        var version = u32(0x20);
        var major = version >>> 16;
        var minor = version & 0xffff;
        if (major !== 0 || minor < 2) {
            throw new Error("Unsupported RISC-V Linux Image header version");
        }
        var flags = u64(0x18);
        if (!W.isZero(W.create(flags.hi, flags.lo & 0xfffffffe))) {
            throw new Error("Unsupported RISC-V Linux Image flags");
        }
        if ((flags.lo & 1) !== 0) {
            throw new Error("Big-endian RISC-V Linux Images are not supported");
        }

        var textOffset = u64(0x08);
        var imageSize = u64(0x10);
        if (W.isZero(imageSize)) {
            throw new Error("RISC-V Linux Image image_size must be non-zero");
        }
        if (W.compareUnsigned(imageSize, fromSafeNumber(kernelBytes.length)) < 0) {
            throw new Error("RISC-V Linux Image image_size is smaller than the file");
        }

        var kernelAddress = addChecked(machine.ramBase, textOffset,
            "Linux kernel load address");
        if ((kernelAddress.lo & 0x001fffff) !== 0) {
            throw new Error("RISC-V Linux kernel load address must be 2 MiB aligned");
        }
        var kernelEnd = addChecked(kernelAddress, imageSize,
            "Linux kernel reserved range");
        inRam(kernelAddress, kernelEnd, "Linux kernel image");

        var dtbReserve = 0x10000;
        var dtbAddress = asAddress(bootOptions.dtbAddress,
            W.subtract(machine.ramEnd, fromSafeNumber(dtbReserve)), "DTB address");
        if ((dtbAddress.lo & 7) !== 0) {
            throw new Error("DTB address must be 8-byte aligned");
        }
        var dtbEnd = addChecked(dtbAddress, fromSafeNumber(dtbReserve),
            "DTB reserved range");
        inRam(dtbAddress, dtbEnd, "DTB reserved range");
        if (overlaps(kernelAddress, kernelEnd, dtbAddress, dtbEnd)) {
            throw new Error("Linux kernel image overlaps the DTB reserved area");
        }

        var initrdAddress = null;
        var initrdEnd = null;
        if (initrdBytes.length) {
            if (bootOptions.initrdAddress !== undefined) {
                initrdAddress = asAddress(bootOptions.initrdAddress, null,
                    "initrd address");
            } else {
                var initrdGap = 0x01000000;
                var initrdOffset = initrdBytes.length + initrdGap;
                if (initrdOffset > machine.ramSize) {
                    throw new Error("Initrd and reserved gap exceed guest RAM");
                }
                initrdAddress = W.subtract(machine.ramEnd,
                    fromSafeNumber(initrdOffset));
                initrdAddress.lo = initrdAddress.lo & 0xfffff000;
            }
            if ((initrdAddress.lo & 4095) !== 0) {
                throw new Error("Initrd address must be 4 KiB aligned");
            }
            initrdEnd = addChecked(initrdAddress,
                fromSafeNumber(initrdBytes.length), "initrd range");
            inRam(initrdAddress, initrdEnd, "Initrd");
            if (overlaps(initrdAddress, initrdEnd, kernelAddress, kernelEnd)) {
                throw new Error("Initrd overlaps the Linux kernel image");
            }
            if (overlaps(initrdAddress, initrdEnd, dtbAddress, dtbEnd)) {
                throw new Error("Initrd overlaps the DTB reserved area");
            }
        }

        var platform = machine.platform;
        var dtbOptions = {
            memoryBase: machine.ramBase,
            memorySize: fromSafeNumber(machine.ramSize),
            includeSoc: true,
            uartBase: platform.addresses.uart,
            uartSize: platform.sizes.uart,
            clintBase: platform.addresses.clint,
            clintSize: platform.sizes.clint,
            plicBase: platform.addresses.plic,
            plicSize: platform.sizes.plic,
            clockHz: platform.timebaseFrequency,
            bootargs: bootOptions.bootargs || "console=ttyS0 earlycon=sbi",
            hartId: platform.hartId,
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
                    key !== "memoryBase" && key !== "memorySize" &&
                    key !== "includeSoc" && key !== "uartBase" &&
                    key !== "uartSize" && key !== "clintBase" &&
                    key !== "clintSize" && key !== "plicBase" &&
                    key !== "plicSize" && key !== "clockHz" &&
                    key !== "hartId" && key !== "initrdStart" &&
                    key !== "initrdEnd") {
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

        /* No guest RAM is changed until every image and overlap check succeeds. */
        writeBytes(kernelAddress, kernelBytes);
        /*
         * The Linux Image header's image_size describes the in-memory image,
         * not just the bytes present in the file. The tail contains BSS and
         * must be zeroed before the kernel's early page tables/data are used.
         */
        var kernelFileEnd = addChecked(kernelAddress,
            fromSafeNumber(kernelBytes.length), "Linux kernel file end");
        var kernelBssSize = toSafeNumber(
            W.subtract(kernelEnd, kernelFileEnd), "Linux kernel BSS size");
        if (kernelBssSize > 0) zeroBytes(kernelFileEnd, kernelBssSize);
        if (initrdBytes.length) writeBytes(initrdAddress, initrdBytes);
        writeBytes(dtbAddress, dtbBytes);

        var segment = {
            address: kernelAddress,
            virtualAddress: kernelAddress,
            end: kernelEnd,
            fileSize: kernelBytes.length,
            memorySize: imageSize,
            flags: 5
        };
        return {
            kernelFormat: "riscv-linux-image",
            kernelEntry: W.create(kernelAddress.hi, kernelAddress.lo),
            kernelImageSize: W.create(imageSize.hi, imageSize.lo),
            segments: [segment],
            initrdStart: initrdAddress,
            initrdEnd: initrdEnd,
            dtbAddress: dtbAddress,
            dtbSize: dtbBytes.length,
            hartId: platform.hartId,
            privilegeAtReturn: machine.vm.privilege,
            firmwareHandoffRequired: true
        };
    }

    root.RV64LinuxImage = { prepare: prepare };
}(this));
